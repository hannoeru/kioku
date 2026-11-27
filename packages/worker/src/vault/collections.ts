import { z } from 'zod'
import { noteTypes } from '../markdown/note'
import { bodySchema, noteIdSchema } from './inputs'
import { notePathSchema, tagsSchema, titleSchema } from './model'

export const COLLECTION_PLAN_FILES_MAX = 10_000
export const COLLECTION_UPLOAD_FILES_MAX = 50
export const COLLECTION_REMOVE_PATHS_MAX = 1_000
export const COLLECTION_REQUEST_MAX_BYTES = 8 * 1024 * 1024

// A note type is not a collection name, because a new agent note without a path goes to the folder of its type.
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

// `admin`: the caller has memory:admin. A new collection and a new description change the server instructions of every connection, so they need it.
export const collectionPutInputSchema = collectionPutBody.extend({
  name: collectionNameSchema,
  admin: z.boolean(),
})
export const collectionPlanInputSchema = collectionPlanBody.extend({ name: collectionNameSchema })
export const collectionFilesInputSchema = collectionFilesBody.extend({ name: collectionNameSchema })
export const collectionRemoveInputSchema = collectionRemoveBody.extend({ name: collectionNameSchema })

// The note that a collection file makes. `id` is the note of the file state, or null for a new file.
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

// The note path of a collection file: "<collection>/<relative path without .md>".
export function collectionNotePath(name: string, file: string): string {
  return `${name}/${file.replace(/\.md$/iu, '')}`
}

// A note that agents and the API cannot change, with the collection file to change instead.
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

// The collection whose folder holds this note path, if any.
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

export async function sha256Hex(content: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}
