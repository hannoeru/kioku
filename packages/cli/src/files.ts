import { readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

export const BATCH_FILES = 50
export const REQUEST_MAX_BYTES = 8 * 1024 * 1024

export interface MarkdownFile {
  path: string
  full: string
}

export interface MarkdownFolder {
  files: MarkdownFile[]
  symlinks: string[]
}

const IGNORED_DIRECTORIES = new Set(['node_modules'])

export function ignoredDirectory(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRECTORIES.has(name)
}

async function walk(root: string, directory: string, folder: MarkdownFolder): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = join(directory, entry.name)
    const path = relative(root, full).split(sep).join('/')
    if (entry.isDirectory() && !ignoredDirectory(entry.name))
      await walk(root, full, folder)
    else if (entry.isSymbolicLink())
      folder.symlinks.push(path)
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      folder.files.push({ path, full })
  }
}

export async function markdownFiles(root: string): Promise<MarkdownFolder> {
  const folder: MarkdownFolder = { files: [], symlinks: [] }
  await walk(root, root, folder)
  return folder
}

const encoder = new TextEncoder()

export function batches<T>(files: T[], envelope: Record<string, unknown>): T[][] {
  const overhead = encoder.encode(JSON.stringify({ ...envelope, files: [] })).byteLength
  const result: T[][] = []
  let current: T[] = []
  let size = overhead
  for (const file of files) {
    const bytes = encoder.encode(JSON.stringify(file)).byteLength + 1
    if (current.length > 0 && (current.length === BATCH_FILES || size + bytes > REQUEST_MAX_BYTES)) {
      result.push(current)
      current = []
      size = overhead
    }
    current.push(file)
    size += bytes
  }
  if (current.length > 0)
    result.push(current)
  return result
}
