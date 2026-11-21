import type { VaultDurableObject } from '../../src/vault'
import type { IndexJob } from '../../src/vault/model'
import type { ModeReport, QueryRun } from './metrics'
import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it, vi } from 'vitest'
import worker from '../../src/index'
import { patConnection, testEnv, tool } from '../fixtures/mcp'
import { actor, openVault } from '../fixtures/vault'
import { corpus } from './corpus'
import cache from './embeddings.json'
import { modeReport, modeTable, negativeTable } from './metrics'
import { queries } from './queries'

const searchModes = {
  keyword: 'keyword',
  vector: 'semantic',
  hybrid: 'auto',
} as const

const QUEUE_BATCH = 10
const SEARCH_LIMIT = 10

interface EmbeddingCache {
  useEmbeddingCache: (vectors: Record<string, string>) => Promise<void>
  embeddingCacheReport: () => Promise<{ used: string[], missing: string[] }>
}

async function writeCorpus(vault: DurableObjectStub<VaultDurableObject>): Promise<IndexJob[]> {
  return runInDurableObject(vault, async (instance: VaultDurableObject) => {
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
      return jobs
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

it('hybrid search ranks the eval set at least as well as keyword-only search', { timeout: 300_000 }, async () => {
  const ai = env.AI as unknown as EmbeddingCache
  await ai.useEmbeddingCache(cache.vectors)
  const connection = await patConnection(['memory:write'])
  await runIndexer(await writeCorpus(openVault(connection.vaults[0])))

  const reports: Record<string, ModeReport> = {}
  for (const [name, mode] of Object.entries(searchModes)) {
    const runs: QueryRun[] = []
    for (const query of queries) {
      const found = await tool(connection, 'memory_search', { query: query.query, mode, limit: SEARCH_LIMIT })
      runs.push({
        query,
        ranked: found.structuredContent.results.map((hit: { path: string }) => hit.path),
      })
    }
    reports[name] = modeReport(runs)
  }

  const { used, missing } = await ai.embeddingCacheReport()
  console.warn(`KIOKU_EVAL_USED ${JSON.stringify(used)}`)
  for (const text of missing)
    console.warn(`KIOKU_EVAL_MISSING ${JSON.stringify(text)}`)
  expect(missing, 'the embedding cache is stale: run pnpm eval at the repository root').toEqual([])

  console.warn(`KIOKU_EVAL_REPORT ${JSON.stringify({
    modes: modeTable(reports),
    negative: negativeTable(reports),
  })}`)
  const { keyword, hybrid } = reports
  expect(hybrid!.overall.recallAt5, 'hybrid recall@5 is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.recallAt5)
  expect(hybrid!.overall.mrr, 'hybrid MRR is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.mrr)
})
