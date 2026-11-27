import type { AuditEntry, DriftReport, NoteVersionResponse, VersionSummary } from './api/v1/contract'
import type { DerivedInput } from './indexer/consumer'
import type { IndexedNote } from './indexer/vectors'
import type { JsonValue, MirrorNote, NoteStatus } from './markdown/note'
import type { ReconcilePage, RepairInput, RowPage, SnapshotTable } from './ops/model'
import type { ChunksInput, ChunksResult } from './vault/chunks'
import type { Collection, CollectionFileResult, CollectionFilesInput, CollectionPlan, CollectionPlanInput, CollectionPutInput, CollectionPutResult, CollectionRemoveInput } from './vault/collections'
import type { VaultWriter } from './vault/commit'
import type { Graph } from './vault/graph'
import type { ImportNoteInput, ImportNoteResult } from './vault/import'
import type { AuditInput, ContextInput, EditInput, ForgetInput, GraphInput, ListInput, ReadInput, RestoreInput, SearchInput, UnarchiveInput, UnarchiveManyInput, WriteInput } from './vault/inputs'
import type { Actor, IndexJob, Note } from './vault/model'
import type { ReadNote, ReadResult } from './vault/read'
import type { ContextResult, NoteSummary, VaultSearch } from './vault/recall'
import type { BackupSettings, BackupSettingsPatch, GithubBackupRun, GithubBackupStart, GithubBackupStatus } from './vault/settings'
import type { Duplicate, NoteChange, RejectedOp } from './vault/store'
import { DurableObject } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { z } from 'zod'
import migrations from '../drizzle/migrations.js'
import { noteStatuses, renderNote } from './markdown/note'
import { driftReportSchema, neverChecked, repairInputSchema, snapshotTableSchema } from './ops/model'
import { rowPage } from './ops/rows'
import { firstRunFrom } from './ops/schedule'
import { describeSecretFindings, scanForSecrets } from './secrets/scan'
import { applyChunksInputSchema, chunkRows, replaceChunks, vectorStates, waitingForVectors } from './vault/chunks'
import { collectionFilesInputSchema, collectionNameSchema, collectionNoteMessage, collectionOf, collectionPlanInputSchema, collectionPutInputSchema, collectionRemoveInputSchema, CollectionSync, readOnlyOf } from './vault/collections'
import { changedFields, commitChange } from './vault/commit'
import { applyEditOps } from './vault/edit-ops'
import { buildGraph } from './vault/graph'
import { auditPage, versionSummaries } from './vault/history'
import { importNoteInputSchema } from './vault/import'
import { applyDerivedInputSchema, auditInputSchema, contextInputSchema, editInputSchema, forgetInputSchema, graphInputSchema, listInputSchema, noteIdSchema, readInputSchema, restoreInputSchema, searchInputSchema, unarchiveInputSchema, unarchiveManyInputSchema, versionSchema, writeInputSchema } from './vault/inputs'
import { actorSchema, NOTE_BODY_MAX_BYTES } from './vault/model'
import { GLOB_NOTES_MAX, globMatcher, SKIPPED_PATHS_MAX, sliceBody } from './vault/read'
import { buildContext, listNotes, noteLinks, searchVault } from './vault/recall'
import * as schema from './vault/schema'
import { backupSettingsPatchSchema, BackupState } from './vault/settings'
import { blocksWrite, VaultStore } from './vault/store'
import { byteLength, contentHash } from './vault/text'

export type { ReadNote, ReadResult } from './vault/read'

export interface SecretRejection { status: 'rejected', message: string, rules: string[] }

export type WriteResult
  = | SecretRejection
    | { status: 'created', id: string, version: number, path: string, superseded: string[], duplicates: Duplicate[], meaning_checked: boolean }
    | { status: 'duplicates', duplicates: Duplicate[], meaning_checked: boolean }
    | { status: 'tombstoned', deleted_at: string, reason: string, duplicates: never[] }

// The current note of a version conflict. The vault refuses a change of a read-only note before it compares versions.
export type ConflictNote = Note & { read_only: null }

function conflict(current: Note): { status: 'conflict', current: ConflictNote } {
  return {
    status: 'conflict',
    current: { ...current, read_only: null },
  }
}

export type EditResult
  = | SecretRejection
    | { status: 'updated' | 'unchanged', id: string, version: number, path: string }
    | { status: 'conflict', current: ConflictNote }

export type UnarchiveResult
  = | { status: 'unarchived', id: string, version: number, path: string }
    | { status: 'conflict', current: ConflictNote }

export type UnarchiveOutcome
  = | { id: string, result: 'unarchived', path: string }
    | { id: string, result: 'not_found' | 'refused', message: string }

export type ForgetOutcome
  = | { id: string, result: 'archived' | 'deleted' | 'unchanged' | 'not_found' }
    | { id: string, result: 'refused', message: string }

export interface ForgetResult {
  results: ForgetOutcome[]
  residual_copies: {
    do_point_in_time_recovery_until: string
    // null when the owner keeps snapshots forever.
    r2_snapshots_until: string | null
    // The repository of the GitHub backup, whose Git history keeps each committed version.
    github_backup_repository: string | null
  }
}

export interface VaultStatus {
  notes: Record<NoteStatus, number>
  waiting_for_vectors: number
  collections: { name: string, description: string, files: number }[]
}

export interface VaultHealth {
  fts: boolean
  trigram: boolean
  migrations: number
  last_snapshot_at: string | null
}

export interface ExportFile {
  id: string
  path: string
  version: number
  status: NoteStatus
  updated_at: string
  data: Uint8Array
}

export interface ExportPage {
  files: ExportFile[]
  next: string | null
}

const EXPORT_PAGE_BYTES = 4 * 1024 * 1024
const EXPORT_BATCH = 50
const REINDEX_BATCH = 100
// Cloudflare Queues takes at most 100 messages in one sendBatch.
const SEND_BATCH_MAX = 100
const RECONCILE_BATCH = 200
const LAST_SNAPSHOT_KEY = 'ops:last_snapshot_at'
const DRIFT_KEY = 'ops:drift'
const PITR_DAYS = 30
const DAY_MS = 86_400_000
const encoder = new TextEncoder()
const MEMORY_URL = 'memory://'

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success)
    throw new Error(`invalid input: ${z.prettifyError(result.error)}`)
  return result.data
}

function checkBodySize(body: string): void {
  const bytes = byteLength(body)
  if (bytes > NOTE_BODY_MAX_BYTES)
    throw new Error(`note body is ${bytes} bytes; the limit is ${NOTE_BODY_MAX_BYTES}. Split it into linked notes.`)
}

function sameNote(a: MirrorNote, b: MirrorNote): boolean {
  const canonical = (note: MirrorNote) => JSON.stringify(Object.entries(note).sort(([left], [right]) => left.localeCompare(right)))
  return canonical(a) === canonical(b)
}

function unarchiveSummary(reason: string | undefined): string {
  return reason === undefined
    ? 'status active'
    : `status active: ${reason}`
}

function tombstonedMessage(tombstone: { deleted_at: string, reason: string }): string {
  return `the owner deleted this content on ${tombstone.deleted_at} (reason: ${tombstone.reason})`
}

// Every user-supplied note field, because each one reaches the R2 mirror.
interface ScannedFields {
  title: string
  body: string
  path?: string
  topic_key?: string | null
  tags?: readonly string[]
  source?: JsonValue
  extra_frontmatter?: Record<string, JsonValue>
}

function entryLines(value: JsonValue | Record<string, JsonValue> | undefined): string {
  if (value === undefined)
    return ''
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return JSON.stringify(value)
  return Object.entries(value).map(([key, entry]) => `${key}: ${typeof entry === 'string'
    ? entry
    : JSON.stringify(entry)}`).join('\n')
}

function toMirror(note: Note): MirrorNote {
  const { content_hash: _hash, ...mirror } = note
  return mirror
}

export class VaultDurableObject extends DurableObject<Env> {
  private readonly store: VaultStore
  private readonly writer: VaultWriter
  private readonly collectionSync: CollectionSync
  private readonly backups: BackupState

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const db = drizzle(ctx.storage, { schema })
    this.store = new VaultStore(db, ctx.storage.sql)
    this.backups = new BackupState(ctx.storage)
    this.writer = {
      store: this.store,
      storage: ctx.storage,
      send: jobs => this.send(jobs),
    }
    this.collectionSync = new CollectionSync({
      ...this.writer,
      rejectSecrets: (actor, noteId, fields) => this.rejectSecrets(actor, 'collection', noteId, fields)?.message,
    })
    void ctx.blockConcurrencyWhile(async () => {
      await migrate(db, migrations)
    })
  }

  // After each commit: the index jobs. A failure does not fail the write, because the change is already committed.
  private async send(jobs: IndexJob[]): Promise<void> {
    if (jobs.length === 0)
      return
    try {
      await this.enqueue(jobs)
    }
    catch (error) {
      console.error('index job send failed after commit; the reconcile cron repairs the drift', { jobs, error })
    }
  }

  // A note of a collection changes only through its file and kioku collection sync. Agents and the API get an error that names the file.
  private refuseReadOnly(ids: string[]): void {
    for (const id of ids)
      this.refuseCollectionPath(this.store.byId(id)?.path)
  }

  private refuseCollectionPath(path: string | undefined): void {
    const refusal = this.collectionRefusal(path)
    if (refusal !== undefined)
      throw new Error(refusal)
  }

  private collectionRefusal(path: string | undefined): string | undefined {
    const name = path === undefined
      ? null
      : collectionOf(this.ctx.storage.sql, path)
    return name === null
      ? undefined
      : collectionNoteMessage(name, path!)
  }

  private async enqueue(jobs: IndexJob[]): Promise<void> {
    for (let at = 0; at < jobs.length; at += SEND_BATCH_MAX)
      await this.env.INDEX_QUEUE.sendBatch(jobs.slice(at, at + SEND_BATCH_MAX).map(body => ({ body, contentType: 'json' })))
  }

  async write(actor: Actor, input: WriteInput): Promise<WriteResult> {
    const who = parse(actorSchema, actor)
    const note = parse(writeInputSchema, input)
    checkBodySize(note.body)
    this.refuseCollectionPath(note.path)
    const rejected = this.rejectSecrets(who, 'write', null, note)
    if (rejected)
      return rejected
    const hash = await contentHash(note.title, note.body)

    const tombstone = this.store.tombstone(hash)
    if (tombstone)
      return { status: 'tombstoned', ...tombstone, duplicates: [] }

    const supersede = note.supersedes
      ? [
          this.activeNote(note.supersedes),
        ]
      : note.supersede_topic
        ? this.store.activeByTopic(note.topic_key!)
        : []
    this.refuseReadOnly(supersede.map(old => old.id))
    const duplicates = this.store.duplicates(note.title, note.topic_key, note.vector, new Set(supersede.map(old => old.id)))
    const meaning_checked = note.vector !== undefined && this.store.hasActiveVectors()
    if (duplicates.some(blocksWrite) && note.on_duplicate === 'return')
      return { status: 'duplicates', duplicates, meaning_checked }

    const { vector: _vector, ...fields } = note
    const committed = this.ctx.storage.transactionSync(() => this.store.create({ ...fields, contentHash: hash }, who, supersede))
    await this.send(committed.map(change => change.job))
    const created = committed[0]!.note
    return {
      status: 'created',
      id: created.id,
      version: created.version,
      path: created.path,
      superseded: supersede.map(old => old.id),
      duplicates,
      meaning_checked,
    }
  }

  private rejectSecrets(actor: Actor, op: RejectedOp, noteId: string | null, fields: ScannedFields): SecretRejection | undefined {
    return this.rejectTexts(actor, op, noteId, [
      fields.title,
      fields.body,
      fields.path ?? '',
      fields.topic_key ?? '',
      fields.tags?.join('\n') ?? '',
      entryLines(fields.source),
      entryLines(fields.extra_frontmatter),
    ])
  }

  // A forget or un-archive reason goes into the audit summary and the tombstone, so a secret in it fails the call.
  private rejectReason(actor: Actor, op: RejectedOp, noteId: string | null, reason: string | undefined): void {
    const rejected = reason === undefined
      ? undefined
      : this.rejectTexts(actor, op, noteId, [reason])
    if (rejected)
      throw new Error(`invalid input: reason: ${rejected.message}`)
  }

  private rejectTexts(actor: Actor, op: RejectedOp, noteId: string | null, texts: string[]): SecretRejection | undefined {
    const findings = texts.flatMap(text => scanForSecrets(text))
    if (findings.length === 0)
      return undefined
    const rules = [
      ...new Set(findings.map(finding => finding.rule)),
    ]
    this.store.rejection(actor, op, noteId, rules)
    return {
      status: 'rejected',
      message: describeSecretFindings(findings),
      rules,
    }
  }

  async importNote(actor: Actor, input: ImportNoteInput): Promise<ImportNoteResult> {
    const who = parse(actorSchema, actor)
    const parsed = parse(importNoteInputSchema, input)
    checkBodySize(parsed.note.body)
    if (parsed.format === 'kioku')
      return this.importKiokuNote(who, parsed.note)
    const { note, on_duplicate, vector } = parsed
    const written = await this.write(who, {
      ...note,
      on_duplicate,
      ...(vector && {
        vector: Array.from(vector),
      }),
    })
    switch (written.status) {
      case 'created':
        return { status: 'created', id: written.id }
      case 'rejected':
        return { status: 'skipped', reason: 'rejected', message: written.message }
      case 'tombstoned':
        return {
          status: 'skipped',
          reason: 'tombstoned',
          message: tombstonedMessage(written),
        }
      case 'duplicates':
        return {
          status: 'skipped',
          reason: 'duplicate',
          message: `${written.duplicates.length} similar notes exist: ${written.duplicates.map(duplicate => `${duplicate.title} (${duplicate.id}, ${duplicate.reason})`).join('; ')}. Import with on_duplicate "create" to write it anyway.`,
        }
    }
  }

  private async importKiokuNote(actor: Actor, note: MirrorNote): Promise<ImportNoteResult> {
    this.refuseCollectionPath(note.path)
    const existing = this.store.byId(note.id)
    if (existing) {
      return sameNote(toMirror(existing), note)
        ? { status: 'unchanged', id: note.id }
        : { status: 'skipped', reason: 'duplicate', message: `note ${note.id} exists with other content (version ${existing.version}); import never rewrites a note` }
    }
    const rejected = this.rejectSecrets(actor, 'import', note.id, note)
    if (rejected)
      return { status: 'skipped', reason: 'rejected', message: rejected.message }
    const hash = await contentHash(note.title, note.body)
    const tombstone = this.store.tombstone(hash)
    if (tombstone) {
      return {
        status: 'skipped',
        reason: 'tombstoned',
        message: tombstonedMessage(tombstone),
      }
    }
    const holder = this.store.byPath(note.path)
    if (holder)
      return { status: 'skipped', reason: 'duplicate', message: `path ${note.path} is in use by note ${holder.id}` }
    const committed = this.ctx.storage.transactionSync(() => this.store.insertImported({ ...note, content_hash: hash }, actor))
    await this.send([committed.job])
    return { status: 'created', id: note.id }
  }

  private activeNote(id: string): Note {
    const note = this.store.byId(id)
    if (!note)
      throw new Error(`supersedes: note ${id} does not exist`)
    if (note.status !== 'active')
      throw new Error(`supersedes: note ${id} is ${note.status}, not active`)
    return note
  }

  async edit(actor: Actor, input: EditInput): Promise<EditResult> {
    const who = parse(actorSchema, actor)
    const { id, if_version, ops } = parse(editInputSchema, input)
    const note = this.store.byId(id)
    if (!note)
      throw new Error(`note ${id} does not exist`)
    this.refuseReadOnly([id])
    if (note.version !== if_version)
      return conflict(note)

    const draft = applyEditOps(note.body, ops)
    checkBodySize(draft.body)
    const rejected = this.rejectSecrets(who, 'edit', id, {
      title: draft.frontmatter.title ?? note.title,
      body: draft.body,
      path: draft.frontmatter.path,
      topic_key: draft.frontmatter.topic_key,
      tags: draft.frontmatter.tags,
    })
    if (rejected)
      return rejected
    const { title, type, tags, path, topic_key, pinned } = draft.frontmatter
    const change = changedFields(note, {
      body: draft.body,
      title,
      type,
      tags,
      path,
      topic_key,
      pinned,
    })
    return this.commitEdit(who, note, if_version, change, 'edit', `${ops.map(op => op.op).join(',')}; `)
  }

  // Edit and restore: a change of an agent note at the version that the caller read.
  private async commitEdit(who: Actor, note: Note, ifVersion: number, change: NoteChange, op: 'edit' | 'restore', label: string): Promise<EditResult> {
    this.refuseCollectionPath(change.path)
    const committed = await commitChange(this.writer, who, note, change, {
      op,
      label,
      recheck: (current) => {
        if (!current)
          throw new Error(`note ${note.id} does not exist`)
        return current.version === ifVersion
          ? undefined
          : conflict(current)
      },
    })
    return committed.status === 'stopped'
      ? committed.result
      : {
          status: committed.status,
          id: note.id,
          version: committed.note.version,
          path: committed.note.path,
        }
  }

  collections(): Collection[] {
    return this.collectionSync.list()
  }

  putCollection(input: CollectionPutInput): CollectionPutResult {
    return this.collectionSync.put(parse(collectionPutInputSchema, input))
  }

  planCollection(input: CollectionPlanInput): CollectionPlan | null {
    return this.collectionSync.plan(parse(collectionPlanInputSchema, input))
  }

  uploadCollectionFiles(actor: Actor, input: CollectionFilesInput): Promise<CollectionFileResult[] | null> {
    return this.collectionSync.upload(parse(actorSchema, actor), parse(collectionFilesInputSchema, input))
  }

  removeCollectionFiles(actor: Actor, input: CollectionRemoveInput): Promise<{ archived: number } | null> {
    return this.collectionSync.remove(parse(actorSchema, actor), parse(collectionRemoveInputSchema, input))
  }

  deleteCollection(actor: Actor, name: string): Promise<{ archived: number } | null> {
    return this.collectionSync.delete(parse(actorSchema, actor), parse(collectionNameSchema, name))
  }

  versions(id: string): VersionSummary[] | null {
    parse(noteIdSchema, id)
    return this.store.byId(id)
      ? versionSummaries(this.ctx.storage.sql, id)
      : null
  }

  version(id: string, version: number): NoteVersionResponse['version'] | null {
    parse(noteIdSchema, id)
    const note = this.store.version(id, parse(versionSchema, version))
    return note
      ? {
          version: note.version,
          created_at: note.updated_at,
          title: note.title,
          type: note.type,
          status: note.status,
          tags: note.tags,
          path: note.path,
          topic_key: note.topic_key,
          body: note.body,
        }
      : null
  }

  async restore(actor: Actor, input: RestoreInput): Promise<EditResult> {
    const who = parse(actorSchema, actor)
    const { id, version, if_version } = parse(restoreInputSchema, input)
    const note = this.store.byId(id)
    if (!note)
      throw new Error(`note ${id} does not exist. A hard-deleted note cannot be restored, because its versions were deleted with it.`)
    this.refuseReadOnly([id])
    if (note.version !== if_version)
      return conflict(note)
    const old = this.store.version(id, version)
    if (!old)
      throw new Error(`note ${id} does not exist at version ${version}`)
    checkBodySize(old.body)
    const rejected = this.rejectSecrets(who, 'restore', id, {
      title: old.title,
      body: old.body,
      path: old.path,
      topic_key: old.topic_key,
      tags: old.tags,
    })
    if (rejected)
      return rejected
    const change = changedFields(note, {
      title: old.title,
      type: old.type,
      tags: old.tags,
      path: old.path,
      topic_key: old.topic_key,
      body: old.body,
    })
    return this.commitEdit(who, note, if_version, change, 'restore', `from v${version}; `)
  }

  breakGlassSignIn(actor: Actor): void {
    this.store.breakGlassSignIn(parse(actorSchema, actor))
  }

  audit(input: AuditInput): { items: AuditEntry[], next_cursor: string | null } {
    return auditPage(this.ctx.storage.sql, parse(auditInputSchema, input))
  }

  read(actor: Actor, input: ReadInput): ReadResult {
    parse(actorSchema, actor)
    const { refs, glob, include_links, version, from_line, max_lines, max_bytes } = parse(readInputSchema, input)
    const ranged = (note: Note): ReadNote => ({
      ...note,
      ...sliceBody(note.body, from_line, max_lines),
      read_only: readOnlyOf(this.ctx.storage.sql, note.path),
    })
    const result = glob === undefined
      ? this.readRefs(refs!, version, ranged)
      : this.readGlob(glob, max_bytes, ranged)
    if (include_links) {
      for (const note of result.notes)
        note.links = noteLinks(this.ctx.storage.sql, note.id)
    }
    return result
  }

  private readRefs(refs: string[], version: number | undefined, ranged: (note: Note) => ReadNote): ReadResult {
    const notes: ReadNote[] = []
    const missing: string[] = []
    const seen = new Set<string>()
    for (const ref of refs) {
      const current = this.resolveRef(ref)
      const note = current && version !== undefined
        ? this.store.version(current.id, version)
        : current
      if (!note) {
        missing.push(ref)
        continue
      }
      if (seen.has(note.id))
        continue
      seen.add(note.id)
      notes.push(ranged(note))
    }
    return {
      notes,
      missing,
      skipped: [],
      skipped_total: 0,
    }
  }

  // The active notes whose paths match the glob, in path order, while they fit max_bytes (after the line range) and GLOB_NOTES_MAX.
  // A note that does not fit is skipped, and the next ones still get their chance, so one large note does not hide the rest.
  private readGlob(glob: string, maxBytes: number, ranged: (note: Note) => ReadNote): ReadResult {
    const matcher = globMatcher(glob)
    const matches = this.ctx.storage.sql.exec<{ id: string, path: string }>(
      'SELECT id, path FROM notes WHERE status = \'active\' AND instr(path, ?) = 1 ORDER BY path',
      matcher.prefix,
    ).toArray().filter(row => matcher.test(row.path))
    const notes: ReadNote[] = []
    const skipped: string[] = []
    let used = 0
    for (const match of matches) {
      if (notes.length >= GLOB_NOTES_MAX) {
        skipped.push(match.path)
        continue
      }
      const note = ranged(this.store.byId(match.id)!)
      const bytes = byteLength(note.body)
      if (used + bytes > maxBytes) {
        skipped.push(match.path)
        continue
      }
      notes.push(note)
      used += bytes
    }
    return {
      notes,
      missing: [],
      skipped: skipped.slice(0, SKIPPED_PATHS_MAX),
      skipped_total: skipped.length,
    }
  }

  status(): VaultStatus {
    const counts = Object.fromEntries(noteStatuses.map(status => [status, 0])) as Record<NoteStatus, number>
    for (const row of this.ctx.storage.sql.exec<{ status: NoteStatus, count: number }>('SELECT status, count(*) AS count FROM notes GROUP BY status'))
      counts[row.status] = row.count
    return {
      notes: counts,
      waiting_for_vectors: waitingForVectors(this.ctx.storage.sql),
      collections: this.collectionSync.list().map(({ name, description, files }) => ({ name, description, files })),
    }
  }

  private resolveRef(ref: string): Note | undefined {
    if (ref.startsWith(MEMORY_URL)) {
      let path = ref.slice(MEMORY_URL.length)
      try {
        path = decodeURIComponent(path)
      }
      catch {}
      return this.store.byPath(path)
    }
    return (noteIdSchema.safeParse(ref).success
      ? this.store.byId(ref)
      : undefined) ?? this.store.byPath(ref)
  }

  list(actor: Actor, input: ListInput): { items: NoteSummary[], next_cursor: string | null } {
    parse(actorSchema, actor)
    return listNotes(this.ctx.storage.sql, parse(listInputSchema, input))
  }

  graph(input: GraphInput): Graph {
    return buildGraph(this.ctx.storage.sql, parse(graphInputSchema, input))
  }

  search(actor: Actor, input: SearchInput): VaultSearch {
    parse(actorSchema, actor)
    return searchVault(this.ctx.storage.sql, parse(searchInputSchema, input))
  }

  context(actor: Actor, input: ContextInput): ContextResult {
    parse(actorSchema, actor)
    return buildContext(this.ctx.storage.sql, parse(contextInputSchema, input))
  }

  async forget(actor: Actor, input: ForgetInput): Promise<ForgetResult> {
    const who = parse(actorSchema, actor)
    const { ids, mode, reason } = parse(forgetInputSchema, input)
    this.rejectReason(who, mode, ids.length === 1
      ? ids[0]!
      : null, reason)
    const versionHashes = new Map<string, string[]>()
    if (mode === 'delete') {
      for (const id of ids)
        versionHashes.set(id, await Promise.all(this.store.versionTexts(id).map(({ title, body }) => contentHash(title, body))))
    }
    const jobs: IndexJob[] = []
    const results = this.ctx.storage.transactionSync(() => ids.map((id): ForgetOutcome => {
      const note = this.store.byId(id)
      if (!note)
        return { id, result: 'not_found' }
      const refusal = this.collectionRefusal(note.path)
      if (refusal !== undefined)
        return { id, result: 'refused', message: refusal }
      if (mode === 'delete') {
        const deleted = this.store.hardDelete(note, who, reason, versionHashes.get(id) ?? [])
        jobs.push(deleted.job, ...deleted.undone.map(change => change.job))
        return { id, result: 'deleted' }
      }
      if (note.status === 'archived')
        return { id, result: 'unchanged' }
      jobs.push(this.store.update(note, { status: 'archived' }, who, 'archive', `status archived: ${reason}`).job)
      return { id, result: 'archived' }
    }))
    await this.send(jobs)
    const settings = this.backups.settings()
    const { snapshot_retention_days: retention, github } = settings
    const now = Date.now()
    return {
      results,
      residual_copies: {
        do_point_in_time_recovery_until: new Date(now + PITR_DAYS * DAY_MS).toISOString(),
        // The nightly job deletes a snapshot at its first run after the snapshot is older than the retention.
        r2_snapshots_until: retention === null
          ? null
          : firstRunFrom(now + retention * DAY_MS, settings).toISOString(),
        github_backup_repository: github?.repository ?? null,
      },
    }
  }

  // An archived note becomes active again as a new version. Its path is still its own, because a path is unique over every
  // status. A superseded note stays out: the note that replaced it is the current one.
  async unarchive(actor: Actor, input: UnarchiveInput): Promise<UnarchiveResult> {
    const who = parse(actorSchema, actor)
    const { id, if_version, reason } = parse(unarchiveInputSchema, input)
    this.rejectReason(who, 'unarchive', id, reason)
    const note = this.store.byId(id)
    const refusal = this.unarchiveRefusal(id, note)
    if (refusal !== undefined)
      throw new Error(refusal)
    if (note!.version !== if_version)
      return conflict(note!)
    const committed = this.ctx.storage.transactionSync(() => this.store.update(note!, { status: 'active' }, who, 'unarchive', unarchiveSummary(reason)))
    await this.send([committed.job])
    return {
      status: 'unarchived',
      id,
      version: committed.note.version,
      path: committed.note.path,
    }
  }

  // Un-archive of many notes in one transaction, with one result for each ID.
  async unarchiveMany(actor: Actor, input: UnarchiveManyInput): Promise<{ results: UnarchiveOutcome[] }> {
    const who = parse(actorSchema, actor)
    const { ids, reason } = parse(unarchiveManyInputSchema, input)
    this.rejectReason(who, 'unarchive', ids.length === 1
      ? ids[0]!
      : null, reason)
    const jobs: IndexJob[] = []
    const results = this.ctx.storage.transactionSync(() => [
      ...new Set(ids),
    ].map((id): UnarchiveOutcome => {
      const note = this.store.byId(id)
      const refusal = this.unarchiveRefusal(id, note)
      if (refusal !== undefined) {
        return {
          id,
          result: note
            ? 'refused'
            : 'not_found',
          message: refusal,
        }
      }
      const committed = this.store.update(note!, { status: 'active' }, who, 'unarchive', unarchiveSummary(reason))
      jobs.push(committed.job)
      return { id, result: 'unarchived', path: committed.note.path }
    }))
    await this.send(jobs)
    return { results }
  }

  private unarchiveRefusal(id: string, note: Note | undefined): string | undefined {
    if (!note)
      return `note ${id} does not exist. A hard-deleted note cannot be un-archived, because its versions were deleted with it.`
    if (note.superseded_by !== null)
      return `note ${id} was superseded by note ${note.superseded_by}, so it cannot be un-archived. Restore the newer note ${note.superseded_by} instead.`
    if (note.status !== 'archived')
      return `note ${id} is ${note.status}, not archived, so there is nothing to un-archive.`
    return this.collectionRefusal(note.path)
  }

  health(): VaultHealth {
    const tables = new Set(this.ctx.storage.sql.exec<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notes_fts', 'notes_fts_tri')`,
    ).toArray().map(row => row.name))
    const { migrations } = this.ctx.storage.sql.exec<{ migrations: number }>(
      'SELECT count(*) AS migrations FROM __drizzle_migrations',
    ).one()
    return {
      fts: tables.has('notes_fts'),
      trigram: tables.has('notes_fts_tri'),
      migrations,
      last_snapshot_at: this.ctx.storage.kv.get<string>(LAST_SNAPSHOT_KEY) ?? null,
    }
  }

  snapshotRows(table: SnapshotTable, after: number | null): RowPage {
    return rowPage(this.ctx.storage.sql, parse(snapshotTableSchema, table), after)
  }

  recordSnapshot(at: string): void {
    this.ctx.storage.kv.put(LAST_SNAPSHOT_KEY, parse(z.iso.datetime(), at))
  }

  backupSettings(): BackupSettings {
    return this.backups.settings()
  }

  updateBackupSettings(patch: BackupSettingsPatch): BackupSettings {
    return this.backups.update(parse(backupSettingsPatchSchema, patch))
  }

  claimNightly(at: number): string | null {
    return this.backups.claimNightly(parse(z.number(), at))
  }

  nextNightlyRun(): string {
    return this.backups.nextNightlyRun(Date.now()).toISOString()
  }

  githubBackupStatus(): GithubBackupStatus {
    return this.backups.githubStatus()
  }

  startGithubBackup(): GithubBackupStart {
    return this.backups.startGithub()
  }

  finishGithubBackup(lease: string, run: GithubBackupRun): boolean {
    return this.backups.finishGithub(lease, run)
  }

  reconcilePage(after: string | null): ReconcilePage {
    const notes = vectorStates(this.ctx.storage.sql, after, RECONCILE_BATCH)
    return {
      notes,
      next: notes.length < RECONCILE_BATCH
        ? null
        : notes.at(-1)!.id,
    }
  }

  async repair(input: RepairInput): Promise<{ enqueued: number }> {
    const { vectors, mirrors } = parse(repairInputSchema, input)
    const jobs = [
      ...new Set([
        ...vectors,
        ...mirrors,
      ]),
    ].flatMap((id) => {
      const note = this.store.byId(id)
      return note
        ? [
            this.store.job(note),
          ]
        : []
    })
    await this.enqueue(jobs)
    return { enqueued: jobs.length }
  }

  drift(): DriftReport {
    return this.ctx.storage.kv.get<DriftReport>(DRIFT_KEY) ?? neverChecked
  }

  recordDrift(report: DriftReport): void {
    this.ctx.storage.kv.put(DRIFT_KEY, parse(driftReportSchema, report))
  }

  exportNote(id: string): MirrorNote | null {
    const note = this.store.byId(id)
    return note
      ? toMirror(note)
      : null
  }

  exportPage(after: string | null): ExportPage {
    const files: ExportFile[] = []
    let bytes = 0
    let cursor = after
    for (;;) {
      const notes = this.store.after(cursor, EXPORT_BATCH)
      for (const note of notes) {
        const data = encoder.encode(renderNote(toMirror(note)))
        files.push({
          id: note.id,
          path: note.path,
          version: note.version,
          status: note.status,
          updated_at: note.updated_at,
          data,
        })
        bytes += data.length
        if (bytes >= EXPORT_PAGE_BYTES)
          return { files, next: note.id }
      }
      if (notes.length < EXPORT_BATCH)
        return { files, next: null }
      cursor = notes.at(-1)!.id
    }
  }

  applyDerived(input: DerivedInput): { status: 'applied' | 'stale' | 'not_found' } {
    const derived = parse(applyDerivedInputSchema, input)
    const note = this.store.byId(derived.noteId)
    if (!note)
      return { status: 'not_found' }
    if (derived.version !== note.version)
      return { status: 'stale' }
    this.ctx.storage.transactionSync(() => this.store.replaceDerived(note, derived))
    return { status: 'applied' }
  }

  indexNote(id: string): IndexedNote | null {
    const note = this.store.byId(id)
    return note
      ? {
          note: toMirror(note),
          chunks: chunkRows(this.ctx.storage.sql, id),
        }
      : null
  }

  applyChunks(input: ChunksInput): ChunksResult {
    const chunks = parse(applyChunksInputSchema, input)
    const note = this.store.byId(chunks.noteId)
    if (!note)
      return { status: 'not_found' }
    if (chunks.version !== note.version)
      return { status: 'stale' }
    return this.ctx.storage.transactionSync(() => replaceChunks(this.ctx.storage.sql, chunks))
      ? { status: 'applied' }
      : { status: 'stale' }
  }

  async reindex(): Promise<{ enqueued: number }> {
    let enqueued = 0
    let after: string | null = null
    for (;;) {
      const notes = this.store.after(after, REINDEX_BATCH)
      if (notes.length > 0) {
        await this.enqueue(notes.map(note => this.store.job(note)))
        enqueued += notes.length
      }
      if (notes.length < REINDEX_BATCH)
        return { enqueued }
      after = notes.at(-1)!.id
    }
  }
}
