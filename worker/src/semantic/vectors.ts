import type { NoteStatus, NoteType } from '../markdown/note'

export interface VectorMetadata {
  note_id: string
  type: NoteType
  status: NoteStatus
  path_prefix: string
  version: number
  chunk_hash: string
}

export function vectorId(noteId: string, chunk: number): string {
  return `${noteId}:${chunk}`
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
