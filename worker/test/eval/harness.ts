import type { VaultDurableObject } from '../../src/vault'
import type { IndexJob } from '../../src/vault/model'
import type { Connection } from '../fixtures/mcp'
import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, vi } from 'vitest'
import worker from '../../src/index'
import { patConnection, testEnv } from '../fixtures/mcp'
import { actor, openVault } from '../fixtures/vault'
import { corpus } from './corpus'
import cache from './embeddings.json'
import rerankCache from './rerank-scores.json'

const QUEUE_BATCH = 10

interface EmbeddingCache {
  useEmbeddingCache: (vectors: Record<string, string>) => Promise<void>
  embeddingCacheReport: () => Promise<{ used: string[], missing: string[] }>
  useRerankCache: (scores: Record<string, number>) => Promise<void>
  rerankCacheReport: () => Promise<{ used: string[], missing: [string, string][] }>
}

const ai = env.AI as unknown as EmbeddingCache

export interface EvalVault {
  connection: Connection
  name: string
  stub: DurableObjectStub<VaultDurableObject>
  ids: Map<string, string>
}

async function writeCorpus(stub: DurableObjectStub<VaultDurableObject>): Promise<{ ids: Map<string, string>, jobs: IndexJob[] }> {
  return runInDurableObject(stub, async (instance: VaultDurableObject) => {
    const queue = (instance as unknown as { env: Env }).env.INDEX_QUEUE
    const jobs: IndexJob[] = []
    const spy = vi.spyOn(queue, 'sendBatch').mockImplementation(async (messages) => {
      jobs.push(...[...messages].map(message => message.body as IndexJob))
      return {
        metadata: {
          metrics: { backlogCount: 0, backlogBytes: 0 },
        },
      }
    })
    try {
      const ids = new Map<string, string>()
      for (const { supersedes, ...note } of corpus) {
        const written = await instance.write(actor, {
          ...note,
          on_duplicate: 'create',
          ...(supersedes && {
            supersedes: ids.get(supersedes),
          }),
        })
        if (written.status !== 'created')
          throw new Error(`corpus note ${note.path} was not written: ${written.status}`)
        ids.set(note.path, written.id)
      }
      return { ids, jobs }
    }
    finally {
      spy.mockRestore()
    }
  })
}

async function runIndexer(jobs: IndexJob[]): Promise<void> {
  for (let start = 0; start < jobs.length; start += QUEUE_BATCH) {
    const batch = createMessageBatch<IndexJob>('kioku-index', jobs.slice(start, start + QUEUE_BATCH).map((body, index) => ({
      id: `m${start + index}`,
      timestamp: new Date(),
      attempts: 1,
      body,
    })))
    await worker.queue(batch, testEnv)
    const result = await getQueueResult(batch, createExecutionContext())
    expect(result.retryMessages, 'the indexer acknowledges every job').toEqual([])
  }
}

export async function loadEvalVault(scopes: Parameters<typeof patConnection>[0] = ['memory:write']): Promise<EvalVault> {
  await ai.useEmbeddingCache(cache.vectors)
  await ai.useRerankCache(rerankCache.scores)
  const connection = await patConnection(scopes)
  const name = connection.vaults[0]!
  const stub = openVault(name)
  const { ids, jobs } = await writeCorpus(stub)
  await runIndexer(jobs)
  return { connection, name, stub, ids }
}

export async function expectCacheCurrent(): Promise<void> {
  const { used, missing } = await ai.embeddingCacheReport()
  console.warn(`KIOKU_EVAL_USED ${JSON.stringify(used)}`)
  for (const text of missing)
    console.warn(`KIOKU_EVAL_MISSING ${JSON.stringify(text)}`)
  const rerank = await ai.rerankCacheReport()
  console.warn(`KIOKU_EVAL_RERANK_USED ${JSON.stringify(rerank.used)}`)
  for (const pair of rerank.missing)
    console.warn(`KIOKU_EVAL_RERANK_MISSING ${JSON.stringify(pair)}`)
  expect(missing, 'the embedding cache is stale: run pnpm eval at the repository root').toEqual([])
  expect(rerank.missing, 'the rerank score cache is stale: run pnpm eval at the repository root').toEqual([])
}
