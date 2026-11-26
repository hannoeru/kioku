import type { ModeReport, QueryRun } from './metrics'
import type { QueryKind } from './types'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { dedupText } from '../../src/search/semantic'
import { embedTexts } from '../../src/semantic/embed'
import { nearestNotes, unitVector } from '../../src/semantic/vectors'
import { SIMILAR_MEANING_HITS, SIMILAR_MEANING_MIN } from '../../src/vault/store'
import { tool } from '../fixtures/mcp'
import { dedupProbes } from './dedup'
import { expectCacheCurrent, loadEvalVault } from './harness'
import { modeReport, modeTable, negativeTable, sweepTable, thresholdSweep } from './metrics'
import { queries } from './queries'

const searchModes = {
  keyword: { mode: 'keyword', used: 'keyword' },
  vector: { mode: 'semantic', used: 'semantic' },
  hybrid: { mode: 'auto', used: 'hybrid' },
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
  for (const [name, { mode, used }] of Object.entries(searchModes)) {
    const runs: QueryRun[] = []
    for (const query of queries) {
      const found = await tool(vault.connection, 'memory_search', { query: query.query, mode, limit: SEARCH_LIMIT })
      expect(found.structuredContent.mode_used, `${query.id} ran ${name} search`).toBe(used)
      runs.push({
        query,
        ranked: found.structuredContent.results.map((hit: { path: string }) => hit.path),
      })
    }
    reports[name] = modeReport(runs)
  }

  const pairs = []
  for (const probe of dedupProbes) {
    const [vector] = await embedTexts(env.AI, [
      dedupText(probe.title, probe.body),
    ])
    const hits = await runInDurableObject(vault.stub, (_instance, state) =>
      nearestNotes(state.storage.sql, unitVector(vector!), { where: `notes.status = 'active'`, params: [] }, SIMILAR_MEANING_HITS))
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

  const { keyword, hybrid } = reports
  expect(hybrid!.overall.recallAt5, 'hybrid recall@5 is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.recallAt5)
  expect(hybrid!.overall.mrr, 'hybrid MRR is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.mrr)
  for (const kind of KEYWORD_STRONG) {
    expect(hybrid!.byKind[kind]!.recallAt5, `hybrid recall@5 on ${kind} queries is not below keyword-only`).toBeGreaterThanOrEqual(keyword!.byKind[kind]!.recallAt5)
    expect(hybrid!.byKind[kind]!.mrr, `hybrid MRR on ${kind} queries is not below keyword-only`).toBeGreaterThanOrEqual(keyword!.byKind[kind]!.mrr)
  }
  const atMin = sweep.find(row => row.threshold === SIMILAR_MEANING_MIN)!
  expect(atMin.precision ?? 1, 'no labeled non-duplicate reaches SIMILAR_MEANING_MIN').toBe(1)
})
