import type { VaultWriter } from './commit'
import type { Actor, IndexJob } from './model'
import { z } from 'zod'
import { sha256Hex } from '../auth/crypto'
import { noteTypes } from '../markdown/note'
import { changedFields, commitChange } from './commit'
import { parseCollectionFile } from './import'
import { bodySchema, noteIdSchema } from './inputs'
import { notePathSchema, tagsSchema, titleSchema } from './model'
import { byteLength, contentHash } from './text'

export const COLLECTION_PLAN_FILES_MAX = 10_000
export const COLLECTION_UPLOAD_FILES_MAX = 50
export const COLLECTION_REMOVE_PATHS_MAX = 1_000
export const COLLECTION_REQUEST_MAX_BYTES = 8 * 1024 * 1024

export const collectionNameSchema = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/u, 'a collection name is lowercase letters, digits and "-", and starts with a letter or digit').refine(
  name => !(noteTypes as readonly string[]).includes(name),
  `a collection name cannot be a note type (${noteTypes.join(', ')}), because agent notes use those folders`,
)
export const collectionDescriptionSchema = z.string().max(200).regex(/^[^\r\n]*$/u, 'a description is one line')
const filePathSchema = z.string().min(1).max(1000)
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/u, 'sha256 is 64 lowercase hex characters')

export const collectionPutBody = z.strictObject({
  description: collectionDescriptionSchema.optional(),
})
export const collectionPlanBody = z.strictObject({
  files: z.array(z.strictObject({ path: filePathSchema, sha256: sha256Schema })).max(COLLECTION_PLAN_FILES_MAX),
})
export const collectionFilesBody = z.strictObject({
  files: z.array(z.strictObject({
    path: filePathSchema,
    content: z.string(),
  })).min(1).max(COLLECTION_UPLOAD_FILES_MAX),
})
export const collectionRemoveBody = z.strictObject({
  paths: z.array(filePathSchema).max(COLLECTION_REMOVE_PATHS_MAX),
})

export const collectionPutInputSchema = collectionPutBody.extend({
  name: collectionNameSchema,
  admin: z.boolean(),
})
export const collectionPlanInputSchema = collectionPlanBody.extend({ name: collectionNameSchema })
export const collectionFilesInputSchema = collectionFilesBody.extend({ name: collectionNameSchema })
export const collectionRemoveInputSchema = collectionRemoveBody.extend({ name: collectionNameSchema })

export const collectionNoteSchema = z.strictObject({
  id: noteIdSchema.nullable(),
  path: notePathSchema,
  title: titleSchema,
  tags: tagsSchema,
  body: bodySchema,
})

export type CollectionNote = z.output<typeof collectionNoteSchema>
export type CollectionPutInput = z.input<typeof collectionPutInputSchema>
export type CollectionPlanInput = z.input<typeof collectionPlanInputSchema>
export type CollectionFilesInput = z.input<typeof collectionFilesInputSchema>
export type CollectionRemoveInput = z.input<typeof collectionRemoveInputSchema>

export interface Collection {
  name: string
  description: string
  files: number
  updated_at: string
}

export interface CollectionPlan {
  upload: string[]
  remove: string[]
}

export interface CollectionFileResult {
  path: string
  status: 'created' | 'updated' | 'unchanged' | 'refused'
  id?: string
  version?: number
  reason?: string
}

export type CollectionPutResult
  = | { status: 'ok', collection: Collection }
    | { status: 'conflict' | 'forbidden', message: string }

export function collectionNotePath(name: string, file: string): string {
  return `${name}/${file.replace(/\.md$/iu, '')}`
}

export interface ReadOnly {
  collection: string
  file: string
}

function collectionFile(name: string, notePath: string): string {
  return `${notePath.slice(name.length + 1)}.md`
}

export const COLLECTION_ADMIN_MESSAGE = 'Creating a collection or changing its description needs a token with the memory:admin scope, because the description goes into the server instructions of every connection.'

export function collectionNoteMessage(name: string, notePath: string): string {
  return `This note comes from the collection ${name}. Change the file ${collectionFile(name, notePath)} and run kioku collection sync.`
}

export function listCollections(sql: SqlStorage): Collection[] {
  return sql.exec<{ name: string, description: string, files: number, updated_at: string }>(`SELECT c.name, c.description, c.updated_at,
      (SELECT count(*) FROM collection_files f WHERE f.collection = c.name) AS files
    FROM collections c ORDER BY c.name`).toArray()
}

export function getCollection(sql: SqlStorage, name: string): Collection | undefined {
  return listCollections(sql).find(collection => collection.name === name)
}

export function collectionOf(sql: SqlStorage, path: string): string | null {
  const slash = path.indexOf('/')
  if (slash < 0)
    return null
  const name = path.slice(0, slash)
  return sql.exec('SELECT 1 FROM collections WHERE name = ?', name).toArray().length > 0
    ? name
    : null
}

export function readOnlyOf(sql: SqlStorage, path: string): ReadOnly | null {
  const name = collectionOf(sql, path)
  return name === null
    ? null
    : {
        collection: name,
        file: collectionFile(name, path),
      }
}

export const COLLECTION_BODY_MAX_BYTES = 512 * 1024

const COLLECTION_GONE = 'the collection was deleted during this sync'

export interface CollectionDeps extends VaultWriter {
  rejectSecrets: (actor: Actor, noteId: string | null, fields: { title: string, body: string, path: string, tags: string[] }) => string | undefined
}

type FileOutcome = Omit<CollectionFileResult, 'path'>

/** Other requests can run during each await, so each transaction checks again that the collection exists. https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/ */
export class CollectionSync {
  constructor(private readonly deps: CollectionDeps) {}

  private get sql(): SqlStorage {
    return this.deps.storage.sql
  }

  list(): Collection[] {
    return listCollections(this.sql)
  }

  put({ name, description, admin }: z.output<typeof collectionPutInputSchema>): CollectionPutResult {
    const now = new Date().toISOString()
    const known = getCollection(this.sql, name)
    if (!admin && (!known || (description !== undefined && description !== known.description)))
      return { status: 'forbidden', message: COLLECTION_ADMIN_MESSAGE }
    if (known) {
      if (description !== undefined && description !== known.description)
        this.sql.exec('UPDATE collections SET description = ?, updated_at = ? WHERE name = ?', description, now, name)
      return {
        status: 'ok',
        collection: getCollection(this.sql, name)!,
      }
    }
    const used = this.sql.exec<{ count: number }>(
      `SELECT count(*) AS count FROM notes WHERE instr(path, ?1) = 1
       AND (status = 'active' OR json_extract(source_json, '$.collection') IS NOT ?2)`,
      `${name}/`,
      name,
    ).one().count
    if (used > 0)
      return { status: 'conflict', message: `${used} notes already use the folder ${name}/: active notes, or notes that do not come from this collection. Choose another collection name, or move those notes first.` }
    this.sql.exec('INSERT INTO collections (name, description, updated_at) VALUES (?, ?, ?)', name, description ?? '', now)
    return {
      status: 'ok',
      collection: getCollection(this.sql, name)!,
    }
  }

  plan({ name, files }: z.output<typeof collectionPlanInputSchema>): CollectionPlan | null {
    if (!getCollection(this.sql, name))
      return null
    const known = new Map(this.sql.exec<{ path: string, sha256: string }>('SELECT path, sha256 FROM collection_files WHERE collection = ?', name).toArray().map(row => [row.path, row.sha256]))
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

  async upload(actor: Actor, { name, files }: z.output<typeof collectionFilesInputSchema>): Promise<CollectionFileResult[] | null> {
    if (!getCollection(this.sql, name))
      return null
    const results: CollectionFileResult[] = []
    for (const { path, content } of files) {
      try {
        results.push({
          path,
          ...await this.applyFile(actor, name, path, content),
        })
      }
      catch (error) {
        results.push({ path, status: 'refused', reason: (error as Error).message })
      }
    }
    this.sql.exec('UPDATE collections SET updated_at = ? WHERE name = ?', new Date().toISOString(), name)
    return results
  }

  async remove(actor: Actor, { name, paths }: z.output<typeof collectionRemoveInputSchema>): Promise<{ archived: number } | null> {
    if (!getCollection(this.sql, name))
      return null
    const jobs = this.deps.storage.transactionSync(() => this.archiveFiles(actor, name, paths))
    await this.deps.send(jobs)
    return { archived: jobs.length }
  }

  async delete(actor: Actor, name: string): Promise<{ archived: number } | null> {
    if (!getCollection(this.sql, name))
      return null
    const jobs = this.deps.storage.transactionSync(() => {
      const paths = this.sql.exec<{ path: string }>('SELECT path FROM collection_files WHERE collection = ?', name).toArray().map(row => row.path)
      const archived = this.archiveFiles(actor, name, paths)
      this.sql.exec('DELETE FROM collections WHERE name = ?', name)
      return archived
    })
    await this.deps.send(jobs)
    return { archived: jobs.length }
  }

  private record(name: string, path: string, sha256: string, noteId: string): void {
    this.sql.exec(`INSERT INTO collection_files (collection, path, sha256, note_id) VALUES (?, ?, ?, ?)
      ON CONFLICT (collection, path) DO UPDATE SET sha256 = excluded.sha256, note_id = excluded.note_id`, name, path, sha256, noteId)
  }

  private gone(name: string): boolean {
    return getCollection(this.sql, name) === undefined
  }

  private async applyFile(actor: Actor, name: string, path: string, content: string): Promise<FileOutcome> {
    if (!/\.md$/iu.test(path) || path.startsWith('/') || path.includes('\\'))
      return { status: 'refused', reason: 'a collection file is a relative path with "/" separators that ends in .md' }
    const notePath = collectionNotePath(name, path)
    const validPath = notePathSchema.safeParse(notePath)
    if (!validPath.success)
      return { status: 'refused', reason: `the note path ${notePath} is not valid: ${validPath.error.issues[0]!.message}` }
    const sha256 = await sha256Hex(content)
    const row = this.sql.exec<{ sha256: string, note_id: string }>('SELECT sha256, note_id FROM collection_files WHERE collection = ? AND path = ?', name, path).toArray()[0]
    const known = row && this.deps.store.byId(row.note_id)
    if (row?.sha256 === sha256 && known?.status === 'active')
      return { status: 'unchanged', id: known.id, version: known.version }
    const parsed = parseCollectionFile(path, content)
    const bytes = byteLength(parsed.body)
    if (bytes > COLLECTION_BODY_MAX_BYTES)
      return { status: 'refused', reason: `the note body is ${bytes} bytes; the limit for a collection file is ${COLLECTION_BODY_MAX_BYTES}` }
    const file = collectionNoteSchema.parse({
      id: row?.note_id ?? null,
      path: notePath,
      title: parsed.title,
      tags: parsed.tags,
      body: parsed.body,
    })
    return this.applyNote(actor, name, path, sha256, file)
  }

  private async applyNote(actor: Actor, name: string, path: string, sha256: string, file: CollectionNote): Promise<FileOutcome> {
    const { store, storage } = this.deps
    const hash = await contentHash(file.title, file.body)
    const holder = store.byPath(file.path)
    const target = (file.id === null
      ? undefined
      : store.byId(file.id)) ?? holder
    if (holder && holder.id !== target?.id)
      return { status: 'refused', reason: `path ${file.path} is in use by note ${holder.id}` }
    if (target?.superseded_by)
      return { status: 'refused', reason: `note ${target.id} was superseded by note ${target.superseded_by}, so this file cannot change it. Move the file to a new path to make a new note.` }

    const rejected = this.deps.rejectSecrets(actor, target?.id ?? null, {
      title: file.title,
      body: file.body,
      path: file.path,
      tags: file.tags,
    })
    if (rejected)
      return { status: 'refused', reason: rejected }
    const tombstone = hash === target?.content_hash
      ? undefined
      : store.tombstone(hash)
    if (tombstone)
      return { status: 'refused', reason: `the owner deleted this content on ${tombstone.deleted_at}` }

    const summaryPrefix = `collection:${name}; `
    if (!target) {
      const committed = storage.transactionSync(() => {
        if (this.gone(name))
          return undefined
        const made = store.create({
          title: file.title,
          body: file.body,
          type: 'note',
          tags: file.tags,
          path: file.path,
          pinned: false,
          source: { collection: name, file: path },
          extra_frontmatter: {},
          contentHash: hash,
        }, actor, [], 'collection', summaryPrefix)
        this.record(name, path, sha256, made[0]!.note.id)
        return made
      })
      if (!committed)
        return { status: 'refused', reason: COLLECTION_GONE }
      await this.deps.send(committed.map(change => change.job))
      return { status: 'created', id: committed[0]!.note.id, version: 1 }
    }

    const change = changedFields(target, {
      title: file.title,
      type: 'note',
      tags: file.tags,
      topic_key: null,
      pinned: false,
      body: file.body,
      path: file.path,
      extra_frontmatter: {},
      status: 'active',
    })
    if (Object.keys(change).length === 0) {
      const recorded = storage.transactionSync(() => {
        if (this.gone(name))
          return false
        this.record(name, path, sha256, target.id)
        return true
      })
      return recorded
        ? { status: 'unchanged', id: target.id, version: target.version }
        : { status: 'refused', reason: COLLECTION_GONE }
    }
    const committed = await commitChange<string>(this.deps, actor, target, change, {
      op: 'collection',
      summaryPrefix: `${summaryPrefix}${change.status === 'active'
        ? `un-archived: the file is in the collection ${name}; `
        : ''}`,
      recheck: current => this.gone(name)
        ? COLLECTION_GONE
        : current?.version === target.version
          ? undefined
          : `note ${target.id} changed during this sync; run kioku collection sync again`,
      afterUpdate: () => this.record(name, path, sha256, target.id),
    })
    return committed.status === 'stopped'
      ? { status: 'refused', reason: committed.result }
      : { status: 'updated', id: target.id, version: committed.note.version }
  }

  private archiveFiles(actor: Actor, name: string, paths: string[]): IndexJob[] {
    const jobs = paths.flatMap((path) => {
      const row = this.sql.exec<{ note_id: string }>('SELECT note_id FROM collection_files WHERE collection = ? AND path = ?', name, path).toArray()[0]
      if (!row)
        return []
      this.sql.exec('DELETE FROM collection_files WHERE collection = ? AND path = ?', name, path)
      const note = this.deps.store.byId(row.note_id)
      if (note?.status !== 'active')
        return []
      return [this.deps.store.update(note, { status: 'archived' }, actor, 'archive', `status archived: collection:${name}; the file ${path} is gone`).job]
    })
    if (jobs.length > 0)
      this.sql.exec('UPDATE collections SET updated_at = ? WHERE name = ?', new Date().toISOString(), name)
    return jobs
  }
}
