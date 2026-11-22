import type { IndexJob } from '../src/vault/model'
import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { reconcileVault } from '../src/ops/reconcile'
import { parseVectorId, vectorId } from '../src/semantic/vectors'
import { testEnv } from './fixtures/mcp'
import { actor, created, holdJobs, note, openVault, testVaultName } from './fixtures/vault'

async function runQueue(jobs: IndexJob[]): Promise<void> {
  const batch = createMessageBatch<IndexJob>('kioku-index', jobs.splice(0).map((body, index) => ({
    id: `m${index}`,
    timestamp: new Date(),
    attempts: 1,
    body,
  })))
  await worker.queue(batch, testEnv)
  const result = await getQueueResult(batch, createExecutionContext())
  expect(result.retryMessages, 'every index job succeeds').toEqual([])
}

function legacyId(noteId: string, chunk: number): string {
  return `${noteId}:${chunk}`
}

async function useLegacyIds(vault: string, noteId: string): Promise<void> {
  const [current] = await env.VECTORIZE.getByIds([
    vectorId(vault, noteId, 0),
  ])
  await env.VECTORIZE.deleteByIds([
    vectorId(vault, noteId, 0),
  ])
  await env.VECTORIZE.upsert([
    {
      ...current!,
      id: legacyId(noteId, 0),
    },
  ])
  await runInDurableObject(openVault(vault), (_instance, state) => {
    state.storage.sql.exec('UPDATE chunks SET vector_id = ? WHERE note_id = ? AND idx = 0', legacyId(noteId, 0), noteId)
  })
}

describe('vector IDs', () => {
  it('fits the longest vault name, a ULID and the last chunk index in the 64-byte Vectorize ID limit, and parses back', () => {
    const vault = `v${'a'.repeat(31)}`
    const noteId = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
    const id = vectorId(vault, noteId, 999)

    expect(new TextEncoder().encode(id).byteLength).toBeLessThanOrEqual(64)
    expect(parseVectorId(id)).toEqual({ vault, noteId, chunk: 999 })
    expect(parseVectorId(legacyId(noteId, 0)), 'an ID without a vault is not a vector ID').toBeNull()
  })

  it('keeps separate vectors for the same note ID in two vaults, so an import into one vault and an archive there leave the other vault searchable and clean', async () => {
    const first = testVaultName()
    const second = testVaultName()
    const firstStub = openVault(first)
    const secondStub = openVault(second)
    const firstJobs = await holdJobs(firstStub)
    const secondJobs = await holdJobs(secondStub)
    const made = await created(firstStub, note('Shared plan', 'The vault keeps notes in SQLite.'))
    await runQueue(firstJobs)
    const exported = await firstStub.exportNote(made.id)
    expect(await secondStub.importNote(actor, { format: 'kioku', note: exported! })).toEqual({ status: 'created', id: made.id })
    await runQueue(secondJobs)

    const vectors = await env.VECTORIZE.getByIds([
      vectorId(first, made.id, 0),
      vectorId(second, made.id, 0),
    ])
    expect(vectors.map(vector => vector.namespace).sort()).toEqual([first, second].sort())
    expect((await reconcileVault(env, first)).missing_vectors).toEqual([])

    await secondStub.forget(actor, {
      ids: [made.id],
      mode: 'archive',
      reason: 'copy',
    })
    await runQueue(secondJobs)

    expect(await env.VECTORIZE.getByIds([
      vectorId(second, made.id, 0),
    ])).toEqual([])
    expect((await env.VECTORIZE.getByIds([
      vectorId(first, made.id, 0),
    ])).map(vector => vector.namespace)).toEqual([first])
  })

  it('counts a vector in another namespace as missing during reconcile', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const jobs = await holdJobs(stub)
    const made = await created(stub, note('Moved vector', 'The vault keeps notes in SQLite.'))
    await runQueue(jobs)
    const [current] = await env.VECTORIZE.getByIds([
      vectorId(vault, made.id, 0),
    ])
    await env.VECTORIZE.upsert([
      {
        ...current!,
        namespace: testVaultName(),
      },
    ])

    expect((await reconcileVault(env, vault)).missing_vectors).toEqual([made.id])
  })

  it('replaces legacy <note id>:<chunk> vectors on reindex: the consumer deletes the legacy IDs that the chunk rows name and writes vault-scoped IDs', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const jobs = await holdJobs(stub)
    const made = await created(stub, note('Legacy note', 'The vault keeps notes in SQLite.'))
    await runQueue(jobs)
    await useLegacyIds(vault, made.id)

    expect(await stub.reindex()).toEqual({ enqueued: 1 })
    await runQueue(jobs)

    expect(await env.VECTORIZE.getByIds([
      legacyId(made.id, 0),
    ])).toEqual([])
    expect((await env.VECTORIZE.getByIds([
      vectorId(vault, made.id, 0),
    ])).map(vector => vector.namespace)).toEqual([vault])
    const [chunk] = (await stub.indexNote(made.id))!.chunks
    expect(chunk?.vector_id).toBe(vectorId(vault, made.id, 0))
  })

  it('makes the nightly reconcile flag a note with legacy vector IDs as missing vectors, so its repair job migrates them', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const jobs = await holdJobs(stub)
    const made = await created(stub, note('Legacy note', 'The vault keeps notes in SQLite.'))
    await runQueue(jobs)
    await useLegacyIds(vault, made.id)

    expect((await reconcileVault(env, vault)).missing_vectors).toEqual([made.id])
    await runQueue(jobs)

    expect(await env.VECTORIZE.getByIds([
      legacyId(made.id, 0),
    ])).toEqual([])
    expect(await reconcileVault(env, vault)).toMatchObject({ missing_vectors: [], orphan_vectors: [] })
  })
})
