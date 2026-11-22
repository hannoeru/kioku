import { z } from 'zod'
import { noteIdSchema } from './inputs'

export interface ChunkRow {
  idx: number
  text: string
  hash: string
  vector_id: string | null
  embedded_version: number | null
}

export function chunkRows(sql: SqlStorage, noteId: string): ChunkRow[] {
  return sql.exec<Pick<ChunkRow, keyof ChunkRow>>(
    'SELECT idx, text, hash, vector_id, embedded_version FROM chunks WHERE note_id = ? ORDER BY idx',
    noteId,
  ).toArray()
}

export function replaceChunkRows(sql: SqlStorage, noteId: string, rows: ChunkRow[]): void {
  sql.exec('DELETE FROM chunks WHERE note_id = ?', noteId)
  for (const row of rows) {
    sql.exec(
      'INSERT INTO chunks (note_id, idx, text, hash, vector_id, embedded_version) VALUES (?, ?, ?, ?, ?, ?)',
      noteId,
      row.idx,
      row.text,
      row.hash,
      row.vector_id,
      row.embedded_version,
    )
  }
}

export interface ChunksResult { status: 'applied' | 'stale' | 'not_found' }

export const applyChunksInputSchema = z.strictObject({
  noteId: noteIdSchema,
  version: z.int().positive(),
  chunks: z.array(z.strictObject({
    idx: z.int().nonnegative(),
    text: z.string().max(64 * 1024),
    hash: z.string().regex(/^[0-9a-f]{64}$/u),
    vector_id: z.string().min(1).max(64),
    embedded_version: z.int().positive(),
  })).max(1000),
})
