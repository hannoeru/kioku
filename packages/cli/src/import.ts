import type { Session } from './session.ts'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { connect, failureMessage } from './connection.ts'
import { BATCH_FILES, batches, ignoredDirectory, markdownFiles } from './files.ts'
import { readZip } from './zip.ts'

export const IMPORT_FILE_MAX_BYTES = 128 * 1024

export type OnDuplicate = 'return' | 'create'
export type ImportFormat = 'kioku' | 'basic-memory' | 'obsidian'

export interface ImportOptions {
  origin: string | undefined
  token: string | undefined
  source: string
  vault?: string
  onDuplicate: OnDuplicate
  dryRun: boolean
  cwd: string
}

export interface ImportFile {
  path: string
  content: string
}

export interface Skipped {
  path: string
  reason: 'tombstoned' | 'rejected' | 'duplicate' | 'invalid'
  message: string
}

export interface ImportResult {
  created: number
  unchanged: number
  skipped: Skipped[]
}

interface Collected {
  files: ImportFile[]
  skipped: Skipped[]
}

const decoder = new TextDecoder('utf-8', { fatal: true })

function addFile(collected: Collected, path: string, bytes: Uint8Array | 'too large'): void {
  if (bytes === 'too large' || bytes.byteLength > IMPORT_FILE_MAX_BYTES) {
    const size = bytes === 'too large'
      ? `more than ${IMPORT_FILE_MAX_BYTES}`
      : bytes.byteLength
    collected.skipped.push({ path, reason: 'invalid', message: `the file is ${size} bytes; the limit is ${IMPORT_FILE_MAX_BYTES}` })
    return
  }
  try {
    collected.files.push({
      path,
      content: decoder.decode(bytes),
    })
  }
  catch {
    collected.skipped.push({ path, reason: 'invalid', message: 'the file is not UTF-8 text' })
  }
}

export async function collectFiles(source: string): Promise<Collected> {
  const collected: Collected = { files: [], skipped: [] }
  if ((await stat(source)).isDirectory()) {
    const folder = await markdownFiles(source)
    for (const file of folder.files)
      addFile(collected, file.path, new Uint8Array(await readFile(file.full)))
    for (const path of folder.symlinks)
      collected.skipped.push({ path, reason: 'invalid', message: 'symbolic links are not followed' })
    collected.skipped.sort((a, b) => a.path.localeCompare(b.path))
    return collected
  }
  for (const file of readZip(new Uint8Array(await readFile(source)), IMPORT_FILE_MAX_BYTES)) {
    const segments = file.name.split('/')
    if (file.name.toLowerCase().endsWith('.md') && !segments.slice(0, -1).some(segment => ignoredDirectory(segment) || segment === '__MACOSX'))
      addFile(collected, file.name, file.data)
  }
  return collected
}

export function detectFormat(content: string): ImportFormat {
  const text = content.replace(/\r\n?/g, '\n')
  const close = text.startsWith('---\n')
    ? text.indexOf('\n---', 3)
    : -1
  const keys = new Set(close === -1
    ? []
    : [
        ...text.slice(4, close + 1).matchAll(/^([^\s:#][^:]*):/gm),
      ].map(match => match[1]!.trim()))
  if (keys.has('id') && keys.has('version'))
    return 'kioku'
  return keys.has('permalink')
    ? 'basic-memory'
    : 'obsidian'
}

function describe(result: ImportResult): string[] {
  return [
    `Created ${result.created}, unchanged ${result.unchanged}, skipped ${result.skipped.length}.`,
    ...result.skipped.map(skip => `  skipped ${skip.path} (${skip.reason}): ${skip.message}`),
  ]
}

export async function importNotes(session: Session, options: ImportOptions): Promise<ImportResult> {
  const source = resolve(options.cwd, options.source)
  const { files, skipped } = await collectFiles(source)
  const plan = batches(files, { on_duplicate: options.onDuplicate })
  session.say(`Found ${files.length} Markdown files in ${source} (${plan.length} requests of at most ${BATCH_FILES} files).`)
  const result: ImportResult = {
    created: 0,
    unchanged: 0,
    skipped: [...skipped],
  }

  if (options.dryRun) {
    for (const file of files)
      session.say(`  ${detectFormat(file.content)}\t${file.path}`)
    for (const line of describe(result).slice(1))
      session.say(line)
    session.say('Dry run: nothing was sent.')
    return result
  }

  const { origin, token } = connect(session, options.origin, options.token)
  const url = new URL('/api/import', origin)
  if (options.vault)
    url.searchParams.set('vault', options.vault)
  for (const [index, batch] of plan.entries()) {
    session.say(`POST ${url} (${index + 1}/${plan.length}, ${batch.length} files)`)
    const response = await session.fetch(url, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ files: batch, on_duplicate: options.onDuplicate }),
    })
    if (response.status === 401) {
      throw new Error(`${origin} refused KIOKU_TOKEN (401). Use a personal access token with the memory:write scope${options.vault
        ? ` and the vault ${options.vault}`
        : ''}. Create one at ${origin}/settings/tokens.`)
    }
    if (!response.ok)
      throw new Error(`POST ${url} returned HTTP ${response.status}: ${await failureMessage(response)}. Batches before this one are imported; run the import again to continue, because notes that exist are reported as unchanged or duplicate.`)
    const part = await response.json() as ImportResult
    result.created += part.created
    result.unchanged += part.unchanged
    result.skipped.push(...part.skipped)
  }
  for (const line of describe(result))
    session.say(line)
  return result
}
