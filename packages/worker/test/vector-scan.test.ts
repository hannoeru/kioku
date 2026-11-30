/// <reference types="vite/client" />
import type { VaultDurableObject } from '../src/vault'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vite-plus/test'
import { searchNotes, searchPlan } from '../src/search/search'
import { EMBEDDING_DIMENSIONS } from '../src/semantic/embed'
import { unitVector, vectorBlob } from '../src/semantic/vectors'
import { actor, created, note, openVault } from './fixtures/vault'

const CHUNKS_PER_NOTE = 5
const RUNS = 9

function randomVector(seed: number): number[] {
  let state = seed
  return Array.from({ length: EMBEDDING_DIMENSIONS }, () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0
    return state / 2 ** 32 - 0.5
  })
}

async function vaultWithChunks(chunks: number): Promise<{ stub: DurableObjectStub<VaultDurableObject>, ids: string[] }> {
  const stub = openVault()
  const ids: string[] = []
  for (let at = 0; at < chunks / CHUNKS_PER_NOTE; at++)
    ids.push((await created(stub, note(`Note ${at}`, `Body ${at}`, { on_duplicate: 'create' }))).id)
  await runInDurableObject(stub, (_instance, state) => {
    ids.forEach((id, noteAt) => {
      for (let idx = 0; idx < CHUNKS_PER_NOTE; idx++) {
        state.storage.sql.exec(
          'INSERT INTO chunks (note_id, idx, text, hash, vector, embedded_version) VALUES (?, ?, ?, ?, ?, 1)',
          id,
          idx,
          `chunk ${idx}`,
          `hash-${idx}`,
          vectorBlob(randomVector(noteAt * CHUNKS_PER_NOTE + idx + 1)),
        )
      }
    })
  })
  return { stub, ids }
}

// The rows that one search reads, counted with the cursors of the real searchNotes.
function rowsRead(sql: SqlStorage, query?: Float32Array): number {
  const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = []
  const counting = {
    exec: (...args: Parameters<SqlStorage['exec']>) => {
      const cursor = sql.exec(...args)
      cursors.push(cursor)
      return cursor
    },
  } as SqlStorage
  searchNotes(counting, searchPlan({
    query: 'zzz',
    ...(query && { vector: query }),
  }), {
    filter: { where: `notes.status = 'active'`, params: [] },
  })
  return cursors.reduce((sum, cursor) => sum + cursor.rowsRead, 0)
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

// Writes 1,200 notes and 6,000 chunk vectors, so it runs only on request: pnpm bench:scan.
describe.runIf(import.meta.env.MODE === 'bench')('vector scan cost', () => {
  for (const chunks of [1000, 5000]) {
    it(`reads each chunk row of the eligible notes once for ${chunks} chunks, and reports the time`, { timeout: 120_000 }, async () => {
      const { stub, ids } = await vaultWithChunks(chunks)
      const query = randomVector(0)

      const read = await runInDurableObject(stub, (_instance, state) => rowsRead(state.storage.sql, unitVector(query)))
      const keywordRead = await runInDurableObject(stub, (_instance, state) => rowsRead(state.storage.sql))
      // One row for each chunk, plus at most two for each note: its row and a key probe.
      expect(read - keywordRead).toBeGreaterThanOrEqual(chunks)
      expect(read - keywordRead).toBeLessThanOrEqual(chunks + 2 * ids.length)

      const semantic: number[] = []
      const keyword: number[] = []
      for (let run = 0; run < RUNS; run++) {
        let started = Date.now()
        const { results: hits } = await stub.search(actor, {
          searches: [
            { type: 'vec', query: 'zzz' },
          ],
          vectors: [
            query,
          ],
          limit: 10,
        })
        semantic.push(Date.now() - started)
        expect(hits.every(hit => ids.includes(hit.id))).toBe(true)
        started = Date.now()
        await stub.search(actor, {
          searches: [
            { type: 'lex', query: 'zzz' },
          ],
          limit: 10,
        })
        keyword.push(Date.now() - started)
      }
      console.warn(`KIOKU_SCAN chunks=${chunks} rows_read=${read} keyword_rows_read=${keywordRead} semantic_ms_median=${median(semantic)} keyword_ms_median=${median(keyword)} semantic_ms=${semantic.join(',')}`)
    })
  }
})
