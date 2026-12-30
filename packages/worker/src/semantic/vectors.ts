import type { NoteFilter, VectorHit } from '../search/search'
import { EMBEDDING_DIMENSIONS } from './embed'

export function getsVectors(table: string): string {
  return `${table}.type <> 'task' AND ${table}.status <> 'archived'`
}

export function unitVector(values: readonly number[]): Float32Array {
  if (values.length !== EMBEDDING_DIMENSIONS)
    throw new Error(`a vector has ${EMBEDDING_DIMENSIONS} values, not ${values.length}`)
  const vector = Float32Array.from(values)
  let norm = 0
  for (const value of vector)
    norm += value * value
  norm = Math.sqrt(norm) || 1
  for (let at = 0; at < vector.length; at++)
    vector[at]! /= norm
  return vector
}

/** The BLOB of a chunk row: the unit vector as float32 in the byte order of the host, little-endian on Cloudflare. https://github.com/hannoeru/kioku/blob/main/docs/vectors.md */
export function vectorBlob(values: readonly number[]): ArrayBuffer {
  return unitVector(values).buffer as ArrayBuffer
}

interface ChunkVectorRow extends Record<string, SqlStorageValue> {
  note_id: string
  idx: number
  vector: ArrayBuffer
}

export function nearestNotes(sql: SqlStorage, queries: readonly Float32Array[], filter: NoteFilter, limit: number): VectorHit[][] {
  if (queries.length === 0)
    return []
  const best = queries.map(() => new Map<string, VectorHit>())
  const rows = sql.exec<ChunkVectorRow>(
    `SELECT chunks.note_id AS note_id, chunks.idx AS idx, chunks.vector AS vector
     FROM chunks JOIN notes ON notes.id = chunks.note_id
     WHERE chunks.vector IS NOT NULL AND (${filter.where})`,
    ...filter.params,
  )
  for (const row of rows) {
    const vector = new Float32Array(row.vector)
    queries.forEach((query, at) => {
      let score = 0
      for (let index = 0; index < vector.length; index++)
        score += vector[index]! * query[index]!
      const known = best[at]!.get(row.note_id)
      if (!known || score > known.score)
        best[at]!.set(row.note_id, { id: row.note_id, score, chunk: row.idx })
    })
  }
  return best.map(hits => [
    ...hits.values(),
  ].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit))
}
