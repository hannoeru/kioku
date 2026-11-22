import type { AuditEntry, DriftReport, NoteVersionResponse, VersionSummary } from './api/v1/contract'
import type { DerivedInput } from './indexer/consumer'
import type { ChunksInput, IndexedNote } from './indexer/vectors'
import type { JsonValue, MirrorNote, NoteStatus } from './markdown/note'
import type { ReconcilePage, RepairInput, RowPage, SnapshotTable } from './ops/model'
import type { NoteState, NoteStatePage, SyncedFileInput, SyncedFileResult, SyncedRemoveInput, SyncedRemoveResult } from './sync/model'
import type { ChunksResult } from './vault/chunks'
import type { ImportNoteInput, ImportNoteResult } from './vault/import'
import type { AuditInput, ContextInput, EditInput, ForgetInput, ListInput, ReadInput, RestoreInput, SearchInput, UnarchiveInput, WriteInput } from './vault/inputs'
import type { Actor, IndexJob, Note } from './vault/model'
import type { ContextResult, IncomingLink, NoteSummary, OutgoingLink, SearchResult } from './vault/recall'
import type { Duplicate, NoteChange, RejectedOp } from './vault/store'
import { DurableObject } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { z } from 'zod'
import migrations from '../drizzle/migrations.js'
import { hasVectors } from './indexer/vectors'
import { renderNote } from './markdown/note'
import { driftReportSchema, neverChecked, repairInputSchema, snapshotTableSchema } from './ops/model'
import { rowPage } from './ops/rows'
import { describeSecretFindings, scanForSecrets } from './secrets/scan'
import { remoteName, syncRemote } from './sync/config'
import { SYNC_ACTOR_CLIENT } from './sync/model'
import { gitSyncStub } from './sync/stub'
import { applyChunksInputSchema, chunkRows, replaceChunkRows } from './vault/chunks'
import { applyEditOps } from './vault/edit-ops'
import { auditPage, versionSummaries } from './vault/history'
import { importNoteInputSchema } from './vault/import'
import { applyDerivedInputSchema, auditInputSchema, contextInputSchema, editInputSchema, forgetInputSchema, ifVersionSchema, listInputSchema, noteIdSchema, readInputSchema, restoreInputSchema, searchInputSchema, unarchiveInputSchema, writeInputSchema } from './vault/inputs'
import { actorSchema, NOTE_BODY_MAX_BYTES } from './vault/model'
import { buildContext, listNotes, noteLinks, searchVault } from './vault/recall'
import * as schema from './vault/schema'
import { changeSummary, VaultStore } from './vault/store'
import { VAULT_NAME } from './vault/stub'
import { syncedFileInputSchema, syncedRemoveInputSchema } from './vault/synced'
import { byteLength, contentHash } from './vault/text'

export interface SecretRejection { status: 'rejected', message: string, rules: string[] }

export type WriteResult
  = | SecretRejection
    | { status: 'created', id: string, version: number, path: string, superseded: string[], duplicates: Duplicate[] }
    | { status: 'duplicates', duplicates: Duplicate[] }
    | { status: 'tombstoned', deleted_at: string, reason: string, duplicates: never[] }

export type EditResult
  = | SecretRejection
    | { status: 'updated' | 'unchanged', id: string, version: number, path: string }
    | { status: 'conflict', current: Note }

export type ReadNote = Note & { links?: { outgoing: OutgoingLink[], incoming: IncomingLink[] } }

export type UnarchiveResult
  = | { status: 'unarchived', id: string, version: number, path: string }
    | { status: 'conflict', current: Note }

export interface ForgetResult {
  results: { id: string, result: 'archived' | 'deleted' | 'unchanged' | 'not_found' }[]
  residual_copies: {
    do_point_in_time_recovery_until: string
    r2_snapshots_until: string
    // The sync remote, "<owner>/<repo>@<branch>", while Git sync is on: its history and every clone keep the content.
    git_history?: string
  }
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
const RECONCILE_BATCH = 200
const NOTE_STATE_BATCH = 500
const LAST_SNAPSHOT_KEY = 'ops:last_snapshot_at'
const DRIFT_KEY = 'ops:drift'
const RESIDUAL_COPY_DAYS = 30
const encoder = new TextEncoder()
const MEMORY_URL = 'memory://'
const restoredFields = [
  'title',
  'type',
  'tags',
  'path',
  'topic_key',
  'body',
] as const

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

function revivable(note: Note): boolean {
  return note.status === 'archived' && note.superseded_by === null
}

// Every user-supplied note field, because each one reaches the R2 mirror and the Git history.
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

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const name = ctx.id.name
    if (name === undefined || !VAULT_NAME.test(name))
      throw new Error(`a vault Durable Object needs a vault name that matches ${VAULT_NAME.source}`)
    const db = drizzle(ctx.storage, { schema })
    this.store = new VaultStore(db, ctx.storage.sql, name)
    void ctx.blockConcurrencyWhile(async () => {
      await migrate(db, migrations)
    })
  }

  // After each commit: the index jobs, and the Git sync outbound list unless Git sync made the change itself (no echo loop).
  // Neither failure fails the write, because the change is already committed.
  private async send(jobs: IndexJob[], who: Actor): Promise<void> {
    if (jobs.length === 0)
      return
    try {
      await this.env.INDEX_QUEUE.sendBatch(jobs.map(body => ({ body, contentType: 'json' })))
    }
    catch (error) {
      console.error('index job send failed after commit; the reconcile cron repairs the drift', { jobs, error })
    }
    if (who.clientId === SYNC_ACTOR_CLIENT || !syncRemote(this.env, this.store.vault))
      return
    try {
      await gitSyncStub(this.env, this.store.vault).enqueue(jobs.map(job => job.noteId))
    }
    catch (error) {
      console.error('git sync notify failed after commit; the catch-up of the nightly run or POST /sync/run writes it', { jobs, error })
    }
  }

  async write(actor: Actor, input: WriteInput): Promise<WriteResult> {
    const who = parse(actorSchema, actor)
    const note = parse(writeInputSchema, input)
    checkBodySize(note.body)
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
    const duplicates = this.store.duplicates(note.title, note.topic_key, note.similar, new Set(supersede.map(old => old.id)))
    if (duplicates.length > 0 && note.on_duplicate === 'return')
      return { status: 'duplicates', duplicates }

    const { similar: _similar, ...fields } = note
    const committed = this.ctx.storage.transactionSync(() => this.store.create({ ...fields, contentHash: hash }, who, supersede))
    await this.send(committed.map(change => change.job), who)
    const created = committed[0]!.note
    return {
      status: 'created',
      id: created.id,
      version: created.version,
      path: created.path,
      superseded: supersede.map(old => old.id),
      duplicates,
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
    const { note, on_duplicate, similar } = parsed
    const written = await this.write(who, { ...note, on_duplicate, similar })
    switch (written.status) {
      case 'created':
        return { status: 'created', id: written.id }
      case 'rejected':
        return { status: 'skipped', reason: 'rejected', message: written.message }
      case 'tombstoned':
        return { status: 'skipped', reason: 'tombstoned', message: `the owner deleted this content on ${written.deleted_at} (reason: ${written.reason})` }
      case 'duplicates':
        return {
          status: 'skipped',
          reason: 'duplicate',
          message: `${written.duplicates.length} similar notes exist: ${written.duplicates.map(duplicate => `${duplicate.title} (${duplicate.id}, ${duplicate.reason})`).join('; ')}. Import with on_duplicate "create" to write it anyway.`,
        }
    }
  }

  private async importKiokuNote(actor: Actor, note: MirrorNote): Promise<ImportNoteResult> {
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
    if (tombstone)
      return { status: 'skipped', reason: 'tombstoned', message: `the owner deleted this content on ${tombstone.deleted_at} (reason: ${tombstone.reason})` }
    const holder = this.store.byPath(note.path)
    if (holder)
      return { status: 'skipped', reason: 'duplicate', message: `path ${note.path} is in use by note ${holder.id}` }
    const committed = this.ctx.storage.transactionSync(() => this.store.insertImported({ ...note, content_hash: hash }, actor))
    await this.send([committed.job], actor)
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
    if (note.version !== if_version)
      return { status: 'conflict', current: note }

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
    const change: NoteChange = {}
    if (draft.body !== note.body)
      change.body = draft.body
    for (const key of [
      'title',
      'type',
      'tags',
      'path',
      'topic_key',
      'pinned',
    ] as const) {
      const value = draft.frontmatter[key]
      if (value !== undefined && JSON.stringify(value) !== JSON.stringify(note[key]))
        Object.assign(change, { [key]: value })
    }
    if (Object.keys(change).length === 0) {
      return {
        status: 'unchanged',
        id,
        version: note.version,
        path: note.path,
      }
    }
    if (change.title !== undefined || change.body !== undefined)
      change.contentHash = await contentHash(change.title ?? note.title, change.body ?? note.body)

    const current = this.store.byId(id)
    if (!current)
      throw new Error(`note ${id} does not exist`)
    if (current.version !== if_version)
      return { status: 'conflict', current }
    const summary = `${ops.map(op => op.op).join(',')}; changed ${changeSummary(change)}`
    const committed = this.ctx.storage.transactionSync(() => this.store.update(current, change, who, 'edit', summary))
    await this.send([committed.job], who)
    return {
      status: 'updated',
      id,
      version: committed.note.version,
      path: committed.note.path,
    }
  }

  async applySyncedFile(actor: Actor, input: SyncedFileInput): Promise<SyncedFileResult> {
    const who = parse(actorSchema, actor)
    const file = parse(syncedFileInputSchema, input)
    checkBodySize(file.body)
    const { title, type, tags, topic_key, pinned } = file.fields
    const hash = await contentHash(title, file.body)
    const holder = this.store.byPath(file.path)
    const target = file.id === null
      ? (holder && revivable(holder)
          ? holder
          : undefined)
      : this.store.byId(file.id)
    if (holder && holder.id !== target?.id) {
      return target
        ? { status: 'invalid', message: `path ${file.path} is in use by note ${holder.id}` }
        : { status: 'conflict', id: holder.id, current_version: holder.version }
    }
    const revival = target && revivable(target)
      ? this.revival(target, file)
      : undefined
    if (target && target.version !== (revival ? revival.base_version : file.base_version))
      return { status: 'conflict', id: target.id, current_version: target.version }

    const rejected = this.rejectSecrets(who, 'sync', target?.id ?? null, {
      ...file.fields,
      body: file.body,
      path: file.path,
      extra_frontmatter: file.extra_frontmatter,
    })
    if (rejected)
      return rejected
    const tombstone = hash === target?.content_hash
      ? undefined
      : this.store.tombstone(hash)
    if (tombstone)
      return { status: 'tombstoned', deleted_at: tombstone.deleted_at }

    if (!target) {
      const committed = this.ctx.storage.transactionSync(() => this.store.create({
        title,
        body: file.body,
        type,
        tags,
        path: file.path,
        ...(topic_key !== null && { topic_key }),
        pinned,
        source: { sync: 'git', file: `${file.path}.md` },
        extra_frontmatter: file.extra_frontmatter,
        contentHash: hash,
      }, who, [], 'sync'))
      await this.send(committed.map(change => change.job), who)
      return { status: 'created', id: committed[0]!.note.id, version: 1 }
    }

    const wanted = {
      title,
      type,
      tags,
      topic_key,
      pinned,
      body: file.body,
      path: file.path,
      extra_frontmatter: file.extra_frontmatter,
    }
    const change: NoteChange = revival
      ? { status: 'active' }
      : {}
    for (const [key, value] of Object.entries(wanted)) {
      if (JSON.stringify(value) !== JSON.stringify(target[key as keyof typeof wanted]))
        Object.assign(change, { [key]: value })
    }
    if (Object.keys(change).length === 0)
      return { status: 'unchanged', id: target.id, version: target.version }
    if (hash !== target.content_hash)
      change.contentHash = hash
    const summary = revival
      ? `${revival.reason}; changed ${changeSummary(change)}`
      : `changed ${changeSummary(change)}`
    const committed = this.ctx.storage.transactionSync(() => this.store.update(target, change, who, 'sync', summary))
    await this.send([committed.job], who)
    return { status: 'updated', id: target.id, version: committed.note.version }
  }

  // A file in Git un-archives its note. A file that the sync state tracks is checked against its row version, as for an
  // active note, so a stale edit of a note archived in Kioku is a conflict. A file that comes back after a Git sync archive
  // (the file was removed) has the version that archive made as its base, so a plain revert applies and a later Kioku change
  // still makes a conflict copy. A file that comes back after an archive in Kioku is the user's explicit intent: no version check.
  private revival(note: Note, file: SyncedFileInput): { base_version: number | null, reason: string } {
    if (file.tracked)
      return { base_version: file.base_version, reason: 'un-archived: the file changed in Git' }
    const archive = this.store.latestArchive(note.id)
    if (archive?.actorClient === SYNC_ACTOR_CLIENT)
      return { base_version: archive.version, reason: `un-archived: the file came back in Git after Git sync archived the note in v${archive.version}` }
    const by = archive
      ? `${archive.actorName ?? archive.actorClient} archived the note in Kioku in v${archive.version}`
      : 'the note was archived in Kioku'
    return { base_version: note.version, reason: `un-archived: the file came back in Git after ${by}; applied as the user's intent, with no version check` }
  }

  // A file removed in Git archives its active note. A superseded or archived note keeps its status.
  async archiveSyncedNote(actor: Actor, input: SyncedRemoveInput): Promise<SyncedRemoveResult> {
    const who = parse(actorSchema, actor)
    const { id, base_version, reason } = parse(syncedRemoveInputSchema, input)
    const note = this.store.byId(id)
    if (!note)
      return { status: 'not_found' }
    if (note.status !== 'active')
      return { status: 'not_active' }
    const committed = this.ctx.storage.transactionSync(() => this.store.update(note, { status: 'archived' }, who, 'archive', `status archived: ${reason}`))
    await this.send([committed.job], who)
    return { status: 'archived', version: committed.note.version, changed: note.version !== base_version }
  }

  versions(id: string): VersionSummary[] | null {
    parse(noteIdSchema, id)
    return this.store.byId(id)
      ? versionSummaries(this.ctx.storage.sql, id)
      : null
  }

  version(id: string, version: number): NoteVersionResponse['version'] | null {
    parse(noteIdSchema, id)
    const note = this.store.version(id, parse(ifVersionSchema, version))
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
    if (note.version !== if_version)
      return { status: 'conflict', current: note }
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
    const change: NoteChange = {}
    for (const key of restoredFields) {
      if (JSON.stringify(old[key]) !== JSON.stringify(note[key]))
        Object.assign(change, { [key]: old[key] })
    }
    if (Object.keys(change).length === 0) {
      return {
        status: 'unchanged',
        id,
        version: note.version,
        path: note.path,
      }
    }
    if (change.title !== undefined || change.body !== undefined)
      change.contentHash = await contentHash(old.title, old.body)

    const current = this.store.byId(id)
    if (!current)
      throw new Error(`note ${id} does not exist`)
    if (current.version !== if_version)
      return { status: 'conflict', current }
    const committed = this.ctx.storage.transactionSync(() => this.store.update(current, change, who, 'restore', `from v${version}; changed ${changeSummary(change)}`))
    await this.send([committed.job], who)
    return {
      status: 'updated',
      id,
      version: committed.note.version,
      path: committed.note.path,
    }
  }

  breakGlassSignIn(actor: Actor): void {
    this.store.breakGlassSignIn(parse(actorSchema, actor))
  }

  audit(input: AuditInput): { items: AuditEntry[], next_cursor: string | null } {
    return auditPage(this.ctx.storage.sql, parse(auditInputSchema, input))
  }

  read(actor: Actor, input: ReadInput): { notes: ReadNote[], missing: string[] } {
    parse(actorSchema, actor)
    const { refs, include_links, version } = parse(readInputSchema, input)
    const found: ReadNote[] = []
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
      found.push(include_links
        ? {
            ...note,
            links: noteLinks(this.ctx.storage.sql, note.id),
          }
        : note)
    }
    return { notes: found, missing }
  }

  private resolveRef(ref: string): Note | undefined {
    if (ref.startsWith(MEMORY_URL)) {
      const rest = ref.slice(MEMORY_URL.length)
      const slash = rest.indexOf('/')
      const vault = slash < 0
        ? rest
        : rest.slice(0, slash)
      if (vault !== this.store.vault)
        throw new Error(`${ref} names vault ${vault}, but this is vault ${this.store.vault}`)
      if (slash < 0)
        return undefined
      let path = rest.slice(slash + 1)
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

  search(actor: Actor, input: SearchInput): SearchResult[] {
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
    const results = this.ctx.storage.transactionSync(() => ids.map((id) => {
      const note = this.store.byId(id)
      if (!note)
        return { id, result: 'not_found' as const }
      if (mode === 'delete') {
        const vectorIds = chunkRows(this.ctx.storage.sql, note.id).flatMap(row => row.vector_id ?? [])
        const deleted = this.store.hardDelete(note, who, reason, versionHashes.get(id) ?? [])
        jobs.push({ ...deleted.job, vectorIds }, ...deleted.undone.map(change => change.job))
        return { id, result: 'deleted' as const }
      }
      if (note.status === 'archived')
        return { id, result: 'unchanged' as const }
      jobs.push(this.store.update(note, { status: 'archived' }, who, 'archive', `status archived: ${reason}`).job)
      return { id, result: 'archived' as const }
    }))
    await this.send(jobs, who)
    const until = new Date(Date.now() + RESIDUAL_COPY_DAYS * 86_400_000).toISOString()
    const remote = syncRemote(this.env, this.store.vault)
    return {
      results,
      residual_copies: {
        do_point_in_time_recovery_until: until,
        r2_snapshots_until: until,
        ...(remote && {
          git_history: remoteName(remote),
        }),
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
    if (!note)
      throw new Error(`note ${id} does not exist. A hard-deleted note cannot be un-archived, because its versions were deleted with it.`)
    if (note.superseded_by !== null)
      throw new Error(`note ${id} was superseded by note ${note.superseded_by}, so it cannot be un-archived. Restore the newer note ${note.superseded_by} instead.`)
    if (note.status !== 'archived')
      throw new Error(`note ${id} is ${note.status}, not archived, so there is nothing to un-archive.`)
    if (note.version !== if_version)
      return { status: 'conflict', current: note }
    const committed = this.ctx.storage.transactionSync(() => this.store.update(note, { status: 'active' }, who, 'unarchive', reason === undefined
      ? 'status active'
      : `status active: ${reason}`))
    await this.send([committed.job], who)
    return {
      status: 'unarchived',
      id,
      version: committed.note.version,
      path: committed.note.path,
    }
  }

  // The outbound Git sync catch-up compares these pages with its sync state.
  noteStates(after: string | null): NoteStatePage {
    const notes = this.ctx.storage.sql.exec<NoteState & Record<string, SqlStorageValue>>(
      'SELECT id, path, version, status FROM notes WHERE id > ? ORDER BY id LIMIT ?',
      after === null
        ? ''
        : parse(noteIdSchema, after),
      NOTE_STATE_BATCH,
    ).toArray()
    return {
      notes,
      next: notes.length < NOTE_STATE_BATCH
        ? null
        : notes.at(-1)!.id,
    }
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

  reconcilePage(after: string | null): ReconcilePage {
    const notes = this.store.after(after, RECONCILE_BATCH)
    return {
      notes: notes.map(note => ({
        id: note.id,
        path: note.path,
        version: note.version,
        wants_vectors: hasVectors(note),
        chunks: chunkRows(this.ctx.storage.sql, note.id).map(row => ({
          vector_id: row.vector_id,
          embedded_version: row.embedded_version,
        })),
      })),
      next: notes.length < RECONCILE_BATCH
        ? null
        : notes.at(-1)!.id,
    }
  }

  deletedNoteIds(): string[] {
    return this.ctx.storage.sql.exec<{ note_id: string }>(
      `SELECT DISTINCT note_id FROM audit WHERE op = 'delete' AND note_id IS NOT NULL AND note_id NOT IN (SELECT id FROM notes) ORDER BY note_id`,
    ).toArray().map(row => row.note_id)
  }

  async repair(input: RepairInput): Promise<{ enqueued: number }> {
    const { vectors, mirrors } = parse(repairInputSchema, input)
    const jobs = this.ctx.storage.transactionSync(() => {
      for (const id of vectors)
        this.ctx.storage.sql.exec('UPDATE chunks SET embedded_version = NULL WHERE note_id = ?', id)
      return [
        ...new Set([
          ...vectors,
          ...mirrors,
        ]),
      ].flatMap((id): IndexJob[] => {
        const note = this.store.byId(id)
        return note
          ? [
              {
                vault: this.store.vault,
                noteId: note.id,
                version: note.version,
                op: 'upsert',
              },
            ]
          : []
      })
    })
    for (let at = 0; at < jobs.length; at += REINDEX_BATCH)
      await this.env.INDEX_QUEUE.sendBatch(jobs.slice(at, at + REINDEX_BATCH).map(body => ({ body, contentType: 'json' })))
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

  // The current notes for an outbound Git sync commit; a deleted note is missing from the result.
  exportNotes(ids: string[]): MirrorNote[] {
    return parse(z.array(noteIdSchema).max(EXPORT_BATCH * 2), ids).flatMap(id => this.exportNote(id) ?? [])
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
    const { noteId, version, chunks } = parse(applyChunksInputSchema, input)
    const note = this.store.byId(noteId)
    if (!note)
      return { status: 'not_found' }
    if (version !== note.version)
      return { status: 'stale' }
    this.ctx.storage.transactionSync(() => replaceChunkRows(this.ctx.storage.sql, noteId, chunks))
    return { status: 'applied' }
  }

  async reindex(): Promise<{ enqueued: number }> {
    let enqueued = 0
    let after: string | null = null
    for (;;) {
      const notes = this.store.after(after, REINDEX_BATCH)
      if (notes.length > 0) {
        await this.env.INDEX_QUEUE.sendBatch(notes.map(note => ({
          body: {
            vault: this.store.vault,
            noteId: note.id,
            version: note.version,
            op: 'upsert',
          } satisfies IndexJob,
          contentType: 'json',
        })))
        enqueued += notes.length
      }
      if (notes.length < REINDEX_BATCH)
        return { enqueued }
      after = notes.at(-1)!.id
    }
  }
}
