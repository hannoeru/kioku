import type { NoteStatus, NoteType } from '../markdown/note'

export interface VectorMetadata {
  note_id: string
  type: NoteType
  status: NoteStatus
  path_prefix: string
  version: number
  chunk_hash: string
}

export interface VectorRef {
  vault: string
  noteId: string
  chunk: number
}

const VECTOR_ID = /^([a-z][a-z0-9-]{0,31}):([0-9A-HJKMNP-TV-Z]{26}):(\d{1,3})$/u

export function vectorId(vault: string, noteId: string, chunk: number): string {
  return `${vault}:${noteId}:${chunk}`
}

export function parseVectorId(id: string): VectorRef | null {
  const parsed = VECTOR_ID.exec(id)
  if (!parsed)
    return null
  const [, vault, noteId, chunk] = parsed as unknown as [string, string, string, string]
  return {
    vault,
    noteId,
    chunk: Number(chunk),
  }
}

export function pathPrefix(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash < 0
    ? ''
    : path.slice(0, slash + 1)
}

export function prefixRange(prefix: string): VectorizeVectorMetadataFilter[string] {
  const last = prefix.codePointAt(prefix.length - 1)!
  return { $gte: prefix, $lt: prefix.slice(0, -1) + String.fromCodePoint(last + 1) }
}
