import { z } from 'zod'
import { EMBEDDING_DIMENSIONS } from '../semantic/embed'
import { vectorBlob } from '../semantic/vectors'
import { noteIdSchema } from './inputs'

export interface ChunkRow {
  idx: number
  text: string
  hash: string
  embedded: boolean
  embedded_version: number | null
}

// The same test as reconcilePage: a note that gets vectors needs chunks, each with a vector of its current version.
export function waitingForVectors(sql: SqlStorage): number {
  return sql.exec<{ waiting: number }>(`SELECT count(*) AS waiting FROM notes n
    WHERE n.type <> 'task' AND n.status <> 'archived' AND (
      NOT EXISTS (SELECT 1 FROM chunks c WHERE c.note_id = n.id)
      OR EXISTS (SELECT 1 FROM chunks c WHERE c.note_id = n.id AND (c.vector IS NULL OR c.embedded_version IS NOT n.version))
    )`).one().waiting
}

export function chunkRows(sql: SqlStorage, noteId: string): ChunkRow[] {
  return sql.exec<{ idx: number, text: string, hash: string, embedded: number, embedded_version: number | null }>(
    'SELECT idx, text, hash, vector IS NOT NULL AS embedded, embedded_version FROM chunks WHERE note_id = ? ORDER BY idx',
    noteId,
  ).toArray().map(row => ({ ...row, embedded: row.embedded === 1 }))
}

export interface ChunksResult { status: 'applied' | 'stale' | 'not_found' }

export const applyChunksInputSchema = z.strictObject({
  noteId: noteIdSchema,
  version: z.int().positive(),
  chunks: z.array(z.strictObject({
    idx: z.int().nonnegative(),
    text: z.string().max(64 * 1024),
    hash: z.string().regex(/^[0-9a-f]{64}$/u),
  })).max(1000),
  // The embedding of each chunk hash that the note has no stored vector for.
  vectors: z.record(z.string().regex(/^[0-9a-f]{64}$/u), z.array(z.number()).length(EMBEDDING_DIMENSIONS)),
})

export type ChunksInput = z.input<typeof applyChunksInputSchema>

// Replaces the chunk rows of a note. A chunk takes its vector from the input or, for a hash it already had, from its old
// row. When a hash has neither, the input was planned from rows that changed since, so nothing is written.
export function replaceChunks(sql: SqlStorage, { noteId, version, chunks, vectors }: z.output<typeof applyChunksInputSchema>): boolean {
  const stored = new Map(sql.exec<{ hash: string, vector: ArrayBuffer }>(
    'SELECT hash, vector FROM chunks WHERE note_id = ? AND vector IS NOT NULL',
    noteId,
  ).toArray().map(row => [row.hash, row.vector]))
  const rows = chunks.map(chunk => ({
    ...chunk,
    vector: vectors[chunk.hash]
      ? vectorBlob(vectors[chunk.hash]!)
      : stored.get(chunk.hash),
  }))
  if (rows.some(row => row.vector === undefined))
    return false
  sql.exec('DELETE FROM chunks WHERE note_id = ?', noteId)
  for (const row of rows)
    sql.exec('INSERT INTO chunks (note_id, idx, text, hash, vector, embedded_version) VALUES (?, ?, ?, ?, ?, ?)', noteId, row.idx, row.text, row.hash, row.vector!, version)
  return true
}
