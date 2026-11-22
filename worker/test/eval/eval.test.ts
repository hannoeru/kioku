import type { ModeReport, QueryRun } from './metrics'
import type { QueryKind } from './types'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { RANKING } from '../../src/search/fuse'
import { DEDUP_TOP_K, dedupText, nearestNotes, vectorFilter } from '../../src/search/semantic'
import { SIMILAR_MEANING_MIN } from '../../src/vault/store'
import { tool } from '../fixtures/mcp'
import { dedupProbes } from './dedup'
import { expectCacheCurrent, loadEvalVault } from './harness'
import { modeReport, modeTable, negativeTable, sweepTable, thresholdSweep } from './metrics'
import { queries } from './queries'

const searchModes = {
  keyword: { mode: 'keyword', used: 'keyword', rerank: false },
  vector: { mode: 'semantic', used: 'semantic', rerank: false },
  hybrid: { mode: 'auto', used: 'hybrid', rerank: false },
  rerank: { mode: 'auto', used: 'hybrid', rerank: true },
} as const

const SEARCH_LIMIT = 10
const KEYWORD_STRONG: QueryKind[] = ['exact', 'short_ja']
const THRESHOLDS = [
  0.6,
  0.65,
  0.7,
  0.72,
  0.75,
  0.8,
  0.85,
  0.9,
]

it('hybrid search ranks the eval set at least as well as keyword-only search, and dedup by meaning flags no false duplicate', { timeout: 300_000 }, async () => {
  const vault = await loadEvalVault()

  const reports: Record<string, ModeReport> = {}
  const shipped = RANKING.rerank.enabled
  for (const [name, { mode, used, rerank }] of Object.entries(searchModes)) {
    RANKING.rerank.enabled = rerank
    const runs: QueryRun[] = []
    try {
      for (const query of queries) {
        const found = await tool(vault.connection, 'memory_search', { query: query.query, mode, limit: SEARCH_LIMIT })
        expect(found.structuredContent.mode_used, `${query.id} ran ${name} search`).toBe(used)
        runs.push({
          query,
          ranked: found.structuredContent.results.map((hit: { path: string }) => hit.path),
        })
      }
    }
    finally {
      RANKING.rerank.enabled = shipped
    }
    reports[name] = modeReport(runs)
  }

  const pairs = []
  for (const probe of dedupProbes) {
    const hits = await nearestNotes(env, vault.name, dedupText(probe.title, probe.body), vectorFilter(), DEDUP_TOP_K)
    pairs.push({ ...probe, score: hits.find(hit => hit.id === vault.ids.get(probe.existing))?.score ?? null })
  }
  const sweep = thresholdSweep(pairs, [
    ...new Set([...THRESHOLDS, SIMILAR_MEANING_MIN]),
  ].sort((a, b) => a - b))

  for (const pair of pairs) {
    const written = await tool(vault.connection, 'memory_write', {
      title: pair.title,
      body: pair.body,
      type: pair.type,
      on_duplicate: 'return',
    })
    const flagged = written.structuredContent.duplicates.some((duplicate: { id: string, reason: string }) =>
      duplicate.id === vault.ids.get(pair.existing) && duplicate.reason === 'similar_meaning')
    expect(flagged, `${pair.id}: memory_write flags ${pair.existing} as similar_meaning exactly when its score is at least SIMILAR_MEANING_MIN`).toBe(pair.score !== null && pair.score >= SIMILAR_MEANING_MIN)
  }

  await expectCacheCurrent()
  console.warn(`KIOKU_EVAL_REPORT ${JSON.stringify({
    modes: modeTable(reports),
    negative: negativeTable(reports),
    dedup: `${sweepTable(sweep)}\n\nSIMILAR_MEANING_MIN is ${SIMILAR_MEANING_MIN}. Pair scores (duplicate, score): ${pairs.map(pair => `${pair.id} ${pair.duplicate ? 'dup' : 'not'} ${pair.score?.toFixed(3) ?? '-'}`).join(', ')}.`,
  })}`)

  const keyword = reports.keyword
  const hybrid = shipped
    ? reports.rerank
    : reports.hybrid
  expect(hybrid!.overall.recallAt5, 'hybrid recall@5 is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.recallAt5)
  expect(hybrid!.overall.mrr, 'hybrid MRR is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.mrr)
  for (const kind of KEYWORD_STRONG) {
    expect(hybrid!.byKind[kind]!.recallAt5, `hybrid recall@5 on ${kind} queries is not below keyword-only`).toBeGreaterThanOrEqual(keyword!.byKind[kind]!.recallAt5)
    expect(hybrid!.byKind[kind]!.mrr, `hybrid MRR on ${kind} queries is not below keyword-only`).toBeGreaterThanOrEqual(keyword!.byKind[kind]!.mrr)
  }
  const atMin = sweep.find(row => row.threshold === SIMILAR_MEANING_MIN)!
  expect(atMin.precision ?? 1, 'no labeled non-duplicate reaches SIMILAR_MEANING_MIN').toBe(1)
})
