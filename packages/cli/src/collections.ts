import type { Connection } from './connection.ts'
import type { AgentDeps } from './memory.ts'
import type { Session } from './session.ts'
import { createHash } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, posix, resolve } from 'node:path'
import { defineCommand } from 'citty'
import { z } from 'zod'
import { api, callTool, connect, HttpFailure } from './connection.ts'
import { batches, markdownFiles } from './files.ts'
import { originArg } from './memory.ts'

const DEFAULT_GLOB = '**/*.md'
const PLAN_MAX_FILES = 10_000
const REMOVE_BATCH_PATHS = 1_000
const COLLECTION_FILE_MAX_BYTES = 1024 * 1024

const collectionNameSchema = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/, 'use 1 to 64 lowercase letters, digits and "-", starting with a letter or digit')
const descriptionSchema = z.string().max(200).regex(/^[^\r\n]*$/, 'use one line')

const collectionSchema = z.object({
  name: collectionNameSchema,
  vault: z.string().min(1),
  origin: z.string().min(1),
  dir: z.string().refine(isAbsolute, 'use an absolute path'),
  glob: z.string().min(1),
  description: descriptionSchema,
})

const configSchema = z.object({
  collections: z.array(collectionSchema),
})

export type Collection = z.infer<typeof collectionSchema>
export type CollectionsConfig = z.infer<typeof configSchema>

export function configFile(env: Record<string, string | undefined>): string {
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'kioku', 'collections.json')
}

export async function readConfig(file: string): Promise<CollectionsConfig> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { collections: [] }
    throw error
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`)
  }
  const parsed = configSchema.safeParse(value)
  if (!parsed.success)
    throw new Error(`${file} is not a valid collections file:\n${z.prettifyError(parsed.error)}`)
  return parsed.data
}

export async function writeConfig(file: string, config: CollectionsConfig): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`)
}

interface LocalFile {
  path: string
  sha256: string
  content?: string
  refused?: string
}

interface UploadResult {
  path: string
  status: 'created' | 'updated' | 'unchanged' | 'refused'
  id?: string
  version?: number
  reason?: string
}

export interface SyncSummary {
  name: string
  created: number
  updated: number
  unchanged: number
  refused: { path: string, reason: string }[]
  archived: number
}

const decoder = new TextDecoder('utf-8', { fatal: true })

async function localFiles(collection: Collection): Promise<{ files: LocalFile[], symlinks: string[] }> {
  const folder = await markdownFiles(collection.dir)
  const files: LocalFile[] = []
  for (const file of folder.files) {
    if (!posix.matchesGlob(file.path, collection.glob))
      continue
    const bytes = await readFile(file.full)
    const raw = createHash('sha256').update(bytes).digest('hex')
    if (bytes.byteLength > COLLECTION_FILE_MAX_BYTES) {
      files.push({ path: file.path, sha256: raw, refused: `the file is ${bytes.byteLength} bytes; the CLI sends at most ${COLLECTION_FILE_MAX_BYTES}` })
      continue
    }
    let content: string
    try {
      content = decoder.decode(bytes)
    }
    catch {
      files.push({ path: file.path, sha256: raw, refused: 'the file is not UTF-8 text' })
      continue
    }
    // The server hashes the text it stores. The decoder drops a byte order mark, so the hash of the raw bytes would never match.
    files.push({
      path: file.path,
      sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
      content,
    })
  }
  return {
    files,
    symlinks: folder.symlinks.filter(path => posix.matchesGlob(path, collection.glob)),
  }
}

function route(collection: Collection, suffix = ''): string {
  return `/api/collections/${encodeURIComponent(collection.name)}${suffix}`
}

async function putCollection(session: Session, connection: Connection, collection: Collection): Promise<void> {
  await api(session, connection, 'PUT', route(collection), { vault: collection.vault }, { description: collection.description })
}

export async function syncCollection(session: Session, token: string | undefined, collection: Collection): Promise<SyncSummary> {
  const connection = connect(session, collection.origin, token)
  const query = { vault: collection.vault }
  const { files, symlinks } = await localFiles(collection)
  if (files.length > PLAN_MAX_FILES)
    throw new Error(`${collection.dir} has ${files.length} files that match ${collection.glob}; a collection holds at most ${PLAN_MAX_FILES}. Pass a narrower --glob.`)
  session.say(`${collection.name}: ${files.length} files in ${collection.dir}.`)
  await putCollection(session, connection, collection)
  const plan = await api<{ upload: string[], remove: string[] }>(session, connection, 'POST', route(collection, '/plan'), query, {
    files: files.map(({ path, sha256 }) => ({ path, sha256 })),
  })
  const summary: SyncSummary = {
    name: collection.name,
    created: 0,
    updated: 0,
    unchanged: 0,
    refused: symlinks.map(path => ({ path, reason: 'symbolic links are not followed' })),
    archived: 0,
  }
  const byPath = new Map(files.map(file => [file.path, file]))
  const upload: { path: string, content: string }[] = []
  for (const path of plan.upload) {
    const file = byPath.get(path)
    if (file?.content !== undefined)
      upload.push({ path, content: file.content })
    else if (file?.refused)
      summary.refused.push({ path, reason: file.refused })
  }
  const parts = batches(upload, {})
  for (const [index, batch] of parts.entries()) {
    session.say(`${collection.name}: upload ${index + 1}/${parts.length}, ${batch.length} files.`)
    const { results } = await api<{ results: UploadResult[] }>(session, connection, 'POST', route(collection, '/files'), query, { files: batch })
    for (const result of results) {
      if (result.status === 'refused')
        summary.refused.push({ path: result.path, reason: result.reason ?? 'refused' })
      else
        summary[result.status]++
    }
  }
  for (let start = 0; start < plan.remove.length; start += REMOVE_BATCH_PATHS) {
    const { archived } = await api<{ archived: number }>(session, connection, 'POST', route(collection, '/remove'), query, {
      paths: plan.remove.slice(start, start + REMOVE_BATCH_PATHS),
    })
    summary.archived += archived
  }
  summary.unchanged += files.length - plan.upload.length
  session.say(`${collection.name}: created ${summary.created}, updated ${summary.updated}, unchanged ${summary.unchanged}, refused ${summary.refused.length}, archived ${summary.archived}.`)
  for (const refused of summary.refused)
    session.say(`  refused ${refused.path}: ${refused.reason}`)
  return summary
}

export interface AddOptions {
  dir: string
  name: string
  vault?: string
  description?: string
  glob?: string
  origin: string | undefined
}

export async function addCollection(deps: AgentDeps, options: AddOptions): Promise<SyncSummary> {
  const file = configFile(deps.env)
  const name = collectionNameSchema.safeParse(options.name)
  if (!name.success)
    throw new Error(`--name ${JSON.stringify(options.name)}: ${name.error.issues[0]!.message}.`)
  const description = descriptionSchema.safeParse(options.description ?? '')
  if (!description.success)
    throw new Error(`--description: ${description.error.issues[0]!.message}, at most 200 characters.`)
  const dir = resolve(deps.cwd, options.dir)
  if (!(await stat(dir).catch(() => undefined))?.isDirectory())
    throw new Error(`${dir} is not a folder.`)
  const connection = connect(deps.session, options.origin, deps.env.KIOKU_TOKEN)
  const vault = options.vault ?? firstVault(await callTool(deps.session, connection, 'memory_status', {}))
  const collection: Collection = {
    name: name.data,
    vault,
    origin: connection.origin,
    dir,
    glob: options.glob ?? DEFAULT_GLOB,
    description: description.data,
  }
  const config = await readConfig(file)
  const existing = config.collections.find(entry => entry.name === collection.name)
  if (existing && (existing.origin !== collection.origin || existing.vault !== collection.vault))
    throw new Error(`The collection ${collection.name} exists for the vault ${existing.vault} at ${existing.origin}. Run kioku collection remove ${collection.name} first, or use another --name.`)
  await putCollection(deps.session, connection, collection)
  await writeConfig(file, {
    collections: existing
      ? config.collections.map(entry => entry.name === collection.name
          ? collection
          : entry)
      : [...config.collections, collection],
  })
  deps.session.say(`${existing
    ? 'Updated'
    : 'Added'} the collection ${collection.name} (vault ${vault}) in ${file}.`)
  return syncCollection(deps.session, deps.env.KIOKU_TOKEN, collection)
}

function firstVault(status: { structured: Record<string, unknown> }): string {
  const vault = (status.structured.vaults as { name: string }[] | undefined)?.[0]?.name
  if (!vault)
    throw new Error('memory_status returned no vault for KIOKU_TOKEN. Pass --vault.')
  return vault
}

function selected(config: CollectionsConfig, names: string[]): Collection[] {
  if (names.length === 0)
    return config.collections
  const unknown = names.filter(name => !config.collections.some(entry => entry.name === name))
  if (unknown.length > 0)
    throw new Error(`No collection named ${unknown.join(', ')}. kioku collection list shows the collections.`)
  return config.collections.filter(entry => names.includes(entry.name))
}

export async function syncCollections(deps: AgentDeps, names: string[]): Promise<SyncSummary[]> {
  const file = configFile(deps.env)
  const collections = selected(await readConfig(file), names)
  if (collections.length === 0)
    deps.session.say(`No collections in ${file}. Add one with kioku collection add <dir> --name <name>.`)
  const summaries: SyncSummary[] = []
  for (const collection of collections)
    summaries.push(await syncCollection(deps.session, deps.env.KIOKU_TOKEN, collection))
  return summaries
}

export async function removeCollection(deps: AgentDeps, name: string): Promise<number> {
  const file = configFile(deps.env)
  const config = await readConfig(file)
  const [collection] = selected(config, [name])
  const connection = connect(deps.session, collection!.origin, deps.env.KIOKU_TOKEN)
  const { archived } = await api<{ archived: number }>(deps.session, connection, 'DELETE', route(collection!), { vault: collection!.vault }).catch((error: unknown) => {
    if (error instanceof HttpFailure && error.status === 404)
      return { archived: 0 }
    throw error
  })
  await writeConfig(file, {
    collections: config.collections.filter(entry => entry.name !== name),
  })
  deps.session.say(`Removed the collection ${name}: archived ${archived} notes in the vault ${collection!.vault}. The files in ${collection!.dir} stay as they are.`)
  return archived
}

interface RemoteCollection {
  name: string
  description: string
  files: number
  updated_at: string
}

export async function listCollections(deps: AgentDeps, json: boolean): Promise<void> {
  const file = configFile(deps.env)
  const { collections } = await readConfig(file)
  const remote = new Map<string, RemoteCollection>()
  for (const key of new Set(collections.map(entry => `${entry.origin} ${entry.vault}`))) {
    const [origin, vault] = key.split(' ') as [string, string]
    const connection = connect(deps.session, origin, deps.env.KIOKU_TOKEN)
    const answer = await api<{ collections: RemoteCollection[] }>(deps.session, connection, 'GET', '/api/collections', { vault })
    for (const entry of answer.collections)
      remote.set(`${key} ${entry.name}`, entry)
  }
  const rows = collections.map((entry) => {
    const server = remote.get(`${entry.origin} ${entry.vault} ${entry.name}`)
    return {
      ...entry,
      files: server?.files ?? null,
      updated_at: server?.updated_at ?? null,
    }
  })
  if (json) {
    deps.session.say(JSON.stringify({ collections: rows }, null, 2))
    return
  }
  if (rows.length === 0) {
    deps.session.say(`No collections in ${file}. Add one with kioku collection add <dir> --name <name>.`)
    return
  }
  for (const row of rows) {
    deps.session.say(`${row.name} (vault ${row.vault} at ${row.origin}): ${row.dir}, glob ${row.glob}, ${row.files === null
      ? 'not on the server; run kioku collection sync'
      : `${row.files} files, synced ${row.updated_at}`}${row.description
      ? `\n  ${row.description}`
      : ''}`)
  }
}

export function collectionCommand(deps: AgentDeps) {
  const add = defineCommand({
    meta: { name: 'add', description: 'Add a local folder of Markdown files as a read-only collection in a vault, and sync it. Reads the token from KIOKU_TOKEN.' },
    args: {
      dir: { type: 'positional', required: true, description: 'Folder of Markdown files.' },
      name: { type: 'string', required: true, description: 'Collection name: lowercase letters, digits and "-". Its notes get the path <name>/<file path without .md>.' },
      vault: { type: 'string', description: 'Vault of the collection (default: the first vault of the token).' },
      description: { type: 'string', description: 'One line of at most 200 characters that tells agents what the collection holds.' },
      glob: { type: 'string', description: `Files to sync, relative to the folder (default: ${DEFAULT_GLOB}).` },
      origin: originArg,
    },
    async run({ args }) {
      await addCollection(deps, {
        dir: args.dir,
        name: args.name,
        vault: args.vault,
        description: args.description,
        glob: args.glob,
        origin: args.origin ?? deps.env.KIOKU_ORIGIN,
      })
    },
  })
  const list = defineCommand({
    meta: { name: 'list', description: 'List the collections in the local configuration with their file counts on the server.' },
    args: {
      json: { type: 'boolean', description: 'Print the collections as JSON.' },
    },
    async run({ args }) {
      await listCollections(deps, args.json === true)
    },
  })
  const sync = defineCommand({
    meta: { name: 'sync', description: 'Send the changed files of each collection, or of the named ones, and archive the notes of deleted files.' },
    args: {
      names: { type: 'positional', required: false, description: 'Collection names (default: all).' },
    },
    async run({ args }) {
      await syncCollections(deps, args._)
    },
  })
  const remove = defineCommand({
    meta: { name: 'remove', description: 'Delete a collection on the server (its notes are archived) and from the local configuration. The files stay.' },
    args: {
      name: { type: 'positional', required: true, description: 'Collection name.' },
    },
    async run({ args }) {
      await removeCollection(deps, args.name)
    },
  })
  return defineCommand({
    meta: { name: 'collection', description: 'Keep local folders of Markdown files in step with read-only collections in a vault.' },
    subCommands: { add, list, sync, remove },
  })
}
