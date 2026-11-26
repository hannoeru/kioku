import type { AuditEntry, DriftReport, NoteVersionResponse, VersionSummary } from './api/v1/contract'
import type { DerivedInput } from './indexer/consumer'
import type { IndexedNote } from './indexer/vectors'
import type { JsonValue, MirrorNote, NoteStatus } from './markdown/note'
import type { ReconcilePage, RepairInput, RowPage, SnapshotTable } from './ops/model'
import type { SyncedFileInput, SyncedFileResult, SyncedRemoveInput, SyncedRemoveResult } from './sync/model'
import type { ChunksInput, ChunksResult } from './vault/chunks'
import type { Collection, CollectionFileResult, CollectionFilesInput, CollectionPlan, CollectionPlanInput, CollectionPutInput, CollectionPutResult, CollectionRemoveInput } from './vault/collections'
import type { ImportNoteInput, ImportNoteResult } from './vault/import'
import type { AuditInput, ContextInput, EditInput, ForgetInput, ListInput, ReadInput, RestoreInput, SearchInput, UnarchiveInput, WriteInput } from './vault/inputs'
import type { Actor, IndexJob, Note } from './vault/model'
import type { ReadNote, ReadResult } from './vault/read'
import type { ContextResult, NoteSummary, VaultSearch } from './vault/recall'
import type { Duplicate, NoteChange, RejectedOp } from './vault/store'
import { DurableObject } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { z } from 'zod'
import migrations from '../drizzle/migrations.js'
import { hasVectors } from './indexer/vectors'
import { noteStatuses, renderNote } from './markdown/note'
import { driftReportSchema, neverChecked, repairInputSchema, snapshotTableSchema } from './ops/model'
import { rowPage } from './ops/rows'
import { describeSecretFindings, scanForSecrets } from './secrets/scan'
import { remoteName, syncRemote } from './sync/config'
import { syncedNoteMessage } from './sync/model'
import { gitSyncStub } from './sync/stub'
import { applyChunksInputSchema, chunkRows, replaceChunks, waitingForVectors } from './vault/chunks'
import { COLLECTION_ADMIN_MESSAGE, collectionFilesInputSchema, collectionNameSchema, collectionNoteMessage, collectionNotePath, collectionOf, collectionPlanInputSchema, collectionPutInputSchema, collectionRemoveInputSchema, getCollection, listCollections, readOnlyOf, sha256Hex } from './vault/collections'
import { applyEditOps } from './vault/edit-ops'
import { auditPage, versionSummaries } from './vault/history'
import { importNoteInputSchema, parseCollectionFile } from './vault/import'
import { applyDerivedInputSchema, auditInputSchema, contextInputSchema, editInputSchema, forgetInputSchema, listInputSchema, noteIdSchema, readInputSchema, restoreInputSchema, searchInputSchema, unarchiveInputSchema, versionSchema, writeInputSchema } from './vault/inputs'
import { actorSchema, NOTE_BODY_MAX_BYTES, notePathSchema } from './vault/model'
import { GLOB_NOTES_MAX, globMatcher, SKIPPED_PATHS_MAX, sliceBody } from './vault/read'
import { buildContext, listNotes, noteLinks, searchVault } from './vault/recall'
import * as schema from './vault/schema'
import { changeSummary, VaultStore } from './vault/store'
import { VAULT_NAME } from './vault/stub'
import { syncedFileInputSchema, syncedRemoveInputSchema } from './vault/synced'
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

export interface ForgetResult {
  results: { id: string, result: 'archived' | 'deleted' | 'unchanged' | 'not_found' }[]
  residual_copies: {
    do_point_in_time_recovery_until: string
    r2_snapshots_until: string
    // The sync remote, "<owner>/<repo>@<branch>", while Git sync is on: its history and every clone keep the content.
    git_history?: string
  }
}

export interface VaultStatus {
  notes: Record<NoteStatus, number>
  waiting_for_vectors: number
  collections: { name: string, description: string, files: number }[]
}

// Where an owned file comes from: Git sync or a collection. Its note changes only through that source.
interface FileOrigin {
  op: 'sync' | 'collection'
  source: Record<string, JsonValue>
  place: string
  label: string
  record?: (noteId: string) => void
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
const LAST_SNAPSHOT_KEY = 'ops:last_snapshot_at'
const DRIFT_KEY = 'ops:drift'
const RESIDUAL_COPY_DAYS = 30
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

type ChangeableField = 'title' | 'body' | 'type' | 'tags' | 'path' | 'topic_key' | 'pinned'

function changedFields(note: Note, wanted: Partial<Pick<Note, ChangeableField>>): NoteChange {
  const change: NoteChange = {}
  for (const [key, value] of Object.entries(wanted)) {
    if (value !== undefined && JSON.stringify(value) !== JSON.stringify(note[key as ChangeableField]))
      Object.assign(change, { [key]: value })
  }
  return change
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

  // One read-only rule: a note of a collection changes only through its file and kioku collection sync, and a note that Git
  // sync owns changes only through Git. Agents and the API get an error that names the file.
  private async refuseReadOnly(ids: string[]): Promise<void> {
    for (const id of ids) {
      const path = this.store.byId(id)?.path
      if (path !== undefined)
        this.refuseCollectionPath(path)
    }
    const remote = syncRemote(this.env, this.store.vault)
    if (!remote || ids.length === 0)
      return
    const file = await gitSyncStub(this.env, this.store.vault).ownedFile(ids)
    if (file !== null)
      throw new Error(syncedNoteMessage(remote, file))
  }

  private refuseCollectionPath(path: string | undefined): void {
    if (path === undefined)
      return
    const name = collectionOf(this.ctx.storage.sql, path)
    if (name !== null)
      throw new Error(collectionNoteMessage(name, path))
  }

  private async enqueue(jobs: IndexJob[]): Promise<void> {
    await this.env.INDEX_QUEUE.sendBatch(jobs.map(body => ({ body, contentType: 'json' })))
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
    await this.refuseReadOnly(supersede.map(old => old.id))
    const duplicates = this.store.duplicates(note.title, note.topic_key, note.vector, new Set(supersede.map(old => old.id)))
    const meaning_checked = note.vector !== undefined && this.store.hasActiveVectors()
    if (duplicates.length > 0 && note.on_duplicate === 'return')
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
    await this.refuseReadOnly([id])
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
    this.refuseCollectionPath(change.path)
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
      return conflict(current)
    const summary = `${ops.map(op => op.op).join(',')}; changed ${changeSummary(change)}`
    const committed = this.ctx.storage.transactionSync(() => this.store.update(current, change, who, 'edit', summary))
    await this.send([committed.job])
    return {
      status: 'updated',
      id,
      version: committed.note.version,
      path: committed.note.path,
    }
  }

  // Git wins: a file overwrites its note as a new version, and a file of an archived note makes the note active again.
  // The target is the note that the file names (the sync state's note or the frontmatter `id`), or else the note at the file's path.
  async applySyncedFile(actor: Actor, input: SyncedFileInput): Promise<SyncedFileResult> {
    const who = parse(actorSchema, actor)
    const file = parse(syncedFileInputSchema, input)
    checkBodySize(file.body)
    const collection = collectionOf(this.ctx.storage.sql, file.path)
    if (collection !== null)
      return { status: 'invalid', message: `path ${file.path} is in the collection ${collection}, which only kioku collection sync changes` }
    return this.applyFile(who, file, {
      op: 'sync',
      source: { sync: 'git', file: `${file.path}.md` },
      place: 'Git',
      label: '',
    })
  }

  // The file overwrites its note as a new version, and a file of an archived note makes the note active again.
  private async applyFile(who: Actor, file: z.output<typeof syncedFileInputSchema>, origin: FileOrigin): Promise<SyncedFileResult> {
    const { title, type, tags, topic_key, pinned } = file.fields
    const hash = await contentHash(title, file.body)
    const holder = this.store.byPath(file.path)
    const target = (file.id === null
      ? undefined
      : this.store.byId(file.id)) ?? holder
    if (holder && holder.id !== target?.id)
      return { status: 'invalid', message: `path ${file.path} is in use by note ${holder.id}` }
    if (target?.superseded_by)
      return { status: 'invalid', message: `note ${target.id} was superseded by note ${target.superseded_by}, so this file cannot change it. Move the file to a new path to make a new note.` }

    const rejected = this.rejectSecrets(who, origin.op, target?.id ?? null, {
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
      const committed = this.ctx.storage.transactionSync(() => {
        const made = this.store.create({
          title,
          body: file.body,
          type,
          tags,
          path: file.path,
          ...(topic_key !== null && { topic_key }),
          pinned,
          source: origin.source,
          extra_frontmatter: file.extra_frontmatter,
          contentHash: hash,
        }, who, [], origin.op, origin.label)
        origin.record?.(made[0]!.note.id)
        return made
      })
      await this.send(committed.map(change => change.job))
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
    const revived = target.status === 'archived'
    const change: NoteChange = revived
      ? { status: 'active' }
      : {}
    for (const [key, value] of Object.entries(wanted)) {
      if (JSON.stringify(value) !== JSON.stringify(target[key as keyof typeof wanted]))
        Object.assign(change, { [key]: value })
    }
    if (Object.keys(change).length === 0) {
      origin.record?.(target.id)
      return { status: 'unchanged', id: target.id, version: target.version }
    }
    if (hash !== target.content_hash)
      change.contentHash = hash
    const summary = `${origin.label}${revived
      ? `un-archived: the file is in ${origin.place}; `
      : ''}changed ${changeSummary(change)}`
    const committed = this.ctx.storage.transactionSync(() => {
      const updated = this.store.update(target, change, who, origin.op, summary)
      origin.record?.(target.id)
      return updated
    })
    await this.send([committed.job])
    return { status: 'updated', id: target.id, version: committed.note.version }
  }

  async archiveSyncedNote(actor: Actor, input: SyncedRemoveInput): Promise<SyncedRemoveResult> {
    const who = parse(actorSchema, actor)
    const { id, reason } = parse(syncedRemoveInputSchema, input)
    const note = this.store.byId(id)
    if (!note)
      return { status: 'not_found' }
    if (note.status !== 'active')
      return { status: 'not_active' }
    const committed = this.ctx.storage.transactionSync(() => this.store.update(note, { status: 'archived' }, who, 'archive', `status archived: ${reason}`))
    await this.send([committed.job])
    return { status: 'archived', version: committed.note.version }
  }

  collections(): Collection[] {
    return listCollections(this.ctx.storage.sql)
  }

  // Creates the collection or changes its description. A new collection needs a top-level folder without active notes.
  putCollection(input: CollectionPutInput): CollectionPutResult {
    const { name, description, admin } = parse(collectionPutInputSchema, input)
    const { sql } = this.ctx.storage
    const now = new Date().toISOString()
    const known = getCollection(sql, name)
    if (!admin && (!known || (description !== undefined && description !== known.description)))
      return { status: 'forbidden', message: COLLECTION_ADMIN_MESSAGE }
    if (known) {
      if (description !== undefined && description !== known.description)
        sql.exec('UPDATE collections SET description = ?, updated_at = ? WHERE name = ?', description, now, name)
      return {
        status: 'ok',
        collection: getCollection(sql, name)!,
      }
    }
    const used = sql.exec<{ count: number }>('SELECT count(*) AS count FROM notes WHERE status = \'active\' AND instr(path, ?) = 1', `${name}/`).one().count
    if (used > 0)
      return { status: 'conflict', message: `${used} active notes already use the folder ${name}/. Choose another collection name, or move those notes first.` }
    sql.exec('INSERT INTO collections (name, description, updated_at) VALUES (?, ?, ?)', name, description ?? '', now)
    return {
      status: 'ok',
      collection: getCollection(sql, name)!,
    }
  }

  // The files to upload (new or changed sha256) and the known files that the list no longer has.
  planCollection(input: CollectionPlanInput): CollectionPlan | null {
    const { name, files } = parse(collectionPlanInputSchema, input)
    const { sql } = this.ctx.storage
    if (!getCollection(sql, name))
      return null
    const known = new Map(sql.exec<{ path: string, sha256: string }>('SELECT path, sha256 FROM collection_files WHERE collection = ?', name).toArray().map(row => [row.path, row.sha256]))
    const listed = new Set(files.map(file => file.path))
    return {
      upload: [
        ...new Set(files.filter(file => known.get(file.path) !== file.sha256).map(file => file.path)),
      ],
      remove: [
        ...known.keys(),
      ].filter(path => !listed.has(path)).sort(),
    }
  }

  async uploadCollectionFiles(actor: Actor, input: CollectionFilesInput): Promise<CollectionFileResult[] | null> {
    const who = parse(actorSchema, actor)
    const { name, files } = parse(collectionFilesInputSchema, input)
    const { sql } = this.ctx.storage
    if (!getCollection(sql, name))
      return null
    const results: CollectionFileResult[] = []
    for (const { path, content } of files) {
      try {
        results.push({
          path,
          ...await this.applyCollectionFile(who, name, path, content),
        })
      }
      catch (error) {
        results.push({ path, status: 'refused', reason: (error as Error).message })
      }
    }
    sql.exec('UPDATE collections SET updated_at = ? WHERE name = ?', new Date().toISOString(), name)
    return results
  }

  private async applyCollectionFile(who: Actor, name: string, path: string, content: string): Promise<Omit<CollectionFileResult, 'path'>> {
    const { sql } = this.ctx.storage
    if (!/\.md$/iu.test(path) || path.startsWith('/') || path.includes('\\'))
      return { status: 'refused', reason: 'a collection file is a relative path with "/" separators that ends in .md' }
    const notePath = collectionNotePath(name, path)
    const validPath = notePathSchema.safeParse(notePath)
    if (!validPath.success)
      return { status: 'refused', reason: `the note path ${notePath} is not valid: ${validPath.error.issues[0]!.message}` }
    const sha256 = await sha256Hex(content)
    const row = sql.exec<{ sha256: string, note_id: string }>('SELECT sha256, note_id FROM collection_files WHERE collection = ? AND path = ?', name, path).toArray()[0]
    const known = row && this.store.byId(row.note_id)
    if (row?.sha256 === sha256 && known?.status === 'active')
      return { status: 'unchanged', id: known.id, version: known.version }
    const parsed = parseCollectionFile(path, content)
    const bytes = byteLength(parsed.body)
    if (bytes > NOTE_BODY_MAX_BYTES)
      return { status: 'refused', reason: `the note body is ${bytes} bytes; the limit is ${NOTE_BODY_MAX_BYTES}` }
    const file = parse(syncedFileInputSchema, {
      id: row?.note_id ?? null,
      path: notePath,
      fields: {
        title: parsed.title,
        type: 'note',
        tags: parsed.tags,
        topic_key: null,
        pinned: false,
      },
      extra_frontmatter: {},
      body: parsed.body,
    })
    const applied = await this.applyFile(who, file, {
      op: 'collection',
      source: { collection: name, file: path },
      place: `the collection ${name}`,
      label: `collection:${name}; `,
      record: noteId => sql.exec(`INSERT INTO collection_files (collection, path, sha256, note_id) VALUES (?, ?, ?, ?)
        ON CONFLICT (collection, path) DO UPDATE SET sha256 = excluded.sha256, note_id = excluded.note_id`, name, path, sha256, noteId),
    })
    switch (applied.status) {
      case 'created':
      case 'updated':
      case 'unchanged':
        return applied
      case 'rejected':
        return { status: 'refused', reason: applied.message }
      case 'tombstoned':
        return { status: 'refused', reason: `the owner deleted this content on ${applied.deleted_at}` }
      case 'invalid':
        return { status: 'refused', reason: applied.message }
    }
  }

  async removeCollectionFiles(actor: Actor, input: CollectionRemoveInput): Promise<{ archived: number } | null> {
    const who = parse(actorSchema, actor)
    const { name, paths } = parse(collectionRemoveInputSchema, input)
    if (!getCollection(this.ctx.storage.sql, name))
      return null
    return this.archiveCollectionFiles(who, name, paths)
  }

  async deleteCollection(actor: Actor, name: string): Promise<{ archived: number } | null> {
    const who = parse(actorSchema, actor)
    const { sql } = this.ctx.storage
    if (!getCollection(sql, parse(collectionNameSchema, name)))
      return null
    const paths = sql.exec<{ path: string }>('SELECT path FROM collection_files WHERE collection = ?', name).toArray().map(row => row.path)
    const removed = await this.archiveCollectionFiles(who, name, paths)
    sql.exec('DELETE FROM collections WHERE name = ?', name)
    return removed
  }

  // Archives the notes of the files and deletes their file state, so a file that comes back makes its note active again.
  private async archiveCollectionFiles(who: Actor, name: string, paths: string[]): Promise<{ archived: number }> {
    const { sql } = this.ctx.storage
    const jobs = this.ctx.storage.transactionSync(() => paths.flatMap((path) => {
      const row = sql.exec<{ note_id: string }>('SELECT note_id FROM collection_files WHERE collection = ? AND path = ?', name, path).toArray()[0]
      if (!row)
        return []
      sql.exec('DELETE FROM collection_files WHERE collection = ? AND path = ?', name, path)
      const note = this.store.byId(row.note_id)
      if (note?.status !== 'active')
        return []
      return [this.store.update(note, { status: 'archived' }, who, 'archive', `status archived: collection:${name}; the file ${path} is gone`).job]
    }))
    if (jobs.length > 0)
      sql.exec('UPDATE collections SET updated_at = ? WHERE name = ?', new Date().toISOString(), name)
    await this.send(jobs)
    return { archived: jobs.length }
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
    await this.refuseReadOnly([id])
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
    this.refuseCollectionPath(change.path)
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
      return conflict(current)
    const committed = this.ctx.storage.transactionSync(() => this.store.update(current, change, who, 'restore', `from v${version}; changed ${changeSummary(change)}`))
    await this.send([committed.job])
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
      collections: listCollections(this.ctx.storage.sql).map(({ name, description, files }) => ({ name, description, files })),
    }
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
    await this.refuseReadOnly(ids)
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
        const deleted = this.store.hardDelete(note, who, reason, versionHashes.get(id) ?? [])
        jobs.push(deleted.job, ...deleted.undone.map(change => change.job))
        return { id, result: 'deleted' as const }
      }
      if (note.status === 'archived')
        return { id, result: 'unchanged' as const }
      jobs.push(this.store.update(note, { status: 'archived' }, who, 'archive', `status archived: ${reason}`).job)
      return { id, result: 'archived' as const }
    }))
    await this.send(jobs)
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
    await this.refuseReadOnly([id])
    if (note.version !== if_version)
      return conflict(note)
    const committed = this.ctx.storage.transactionSync(() => this.store.update(note, { status: 'active' }, who, 'unarchive', reason === undefined
      ? 'status active'
      : `status active: ${reason}`))
    await this.send([committed.job])
    return {
      status: 'unarchived',
      id,
      version: committed.note.version,
      path: committed.note.path,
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
      notes: notes.map((note) => {
        const chunks = chunkRows(this.ctx.storage.sql, note.id)
        return {
          id: note.id,
          path: note.path,
          version: note.version,
          vectors_current: hasVectors(note)
            ? chunks.length > 0 && chunks.every(row => row.embedded && row.embedded_version === note.version)
            : chunks.length === 0,
        }
      }),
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
            this.store.job(note, 'upsert'),
          ]
        : []
    })
    for (let at = 0; at < jobs.length; at += REINDEX_BATCH)
      await this.enqueue(jobs.slice(at, at + REINDEX_BATCH))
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
        await this.enqueue(notes.map(note => this.store.job(note, 'upsert')))
        enqueued += notes.length
      }
      if (notes.length < REINDEX_BATCH)
        return { enqueued }
      after = notes.at(-1)!.id
    }
  }
}
