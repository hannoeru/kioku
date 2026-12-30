import type { Baseline, ModeReport, QueryRun } from './metrics'
import type { EvalQuery, QueryKind } from './types'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { dedupText } from '../../src/search/semantic'
import { embedTexts } from '../../src/semantic/embed'
import { nearestNotes, unitVector } from '../../src/semantic/vectors'
import { SIMILAR_MEANING_HINT_MIN, SIMILAR_MEANING_HITS, SIMILAR_MEANING_MIN } from '../../src/vault/store'
import { tool } from '../fixtures/mcp'
import baseline from './baseline.json'
import { dedupProbes } from './dedup'
import { expectCacheCurrent, loadEvalVault } from './harness'
import { baselineOf, belowBaseline, holdOut, modeReport, modeTable, negativeTable, sweepTable, thresholdSweep } from './metrics'
import { queries } from './queries'
import { lex, vec } from './types'

/** keyword and vector are one lex or one vec item of the query text, hybrid is the plain query, typed is the fixed searches of the query. https://github.com/hannoeru/kioku/blob/main/docs/eval.md */
const searchInputs: Record<string, (query: EvalQuery) => Record<string, unknown>> = {
  keyword: query => ({
    searches: [
      lex(query.query),
    ],
  }),
  vector: query => ({
    searches: [
      vec(query.query),
    ],
  }),
  hybrid: query => ({ query: query.query }),
  typed: query => ({ searches: query.searches }),
}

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

it('hybrid search ranks the eval set at least as well as keyword-only search, typed searches at least as well as hybrid, and dedup by meaning flags no false duplicate', { timeout: 300_000 }, async () => {
  const vault = await loadEvalVault()

  const reports: Record<string, ModeReport> = {}
  const runsOf: Record<string, QueryRun[]> = {}
  for (const [name, input] of Object.entries(searchInputs)) {
    const runs: QueryRun[] = []
    for (const query of queries) {
      const found = await tool(vault.connection, 'memory_search', {
        ...input(query),
        limit: SEARCH_LIMIT,
      })
      expect(found.structuredContent.notice, `${query.id} ran ${name} search without a keyword fallback`).toBeUndefined()
      runs.push({
        query,
        ranked: found.structuredContent.results.map((hit: { path: string }) => hit.path),
      })
    }
    runsOf[name] = runs
    reports[name] = modeReport(runs)
  }
  const heldOutIds = new Set(holdOut(queries).heldOut.map(query => query.id))
  const heldOut = (name: string) => modeReport(runsOf[name]!.filter(run => heldOutIds.has(run.query.id)))

  const pairs = []
  for (const probe of dedupProbes) {
    const [vector] = await embedTexts(env.AI, [
      dedupText(probe.title, probe.body),
    ])
    const hits = await runInDurableObject(vault.stub, (_instance, state) =>
      nearestNotes(state.storage.sql, [
        unitVector(vector!),
      ], { where: `notes.status = 'active'`, params: [] }, SIMILAR_MEANING_HITS)[0]!)
    pairs.push({ ...probe, score: hits.find(hit => hit.id === vault.ids.get(probe.existing))?.score ?? null })
  }
  const sweep = thresholdSweep(pairs, [
    ...new Set([...THRESHOLDS, SIMILAR_MEANING_HINT_MIN, SIMILAR_MEANING_MIN]),
  ].sort((a, b) => a - b))

  for (const pair of pairs) {
    const written = await tool(vault.connection, 'memory_write', {
      title: pair.title,
      body: pair.body,
      type: pair.type,
      on_duplicate: 'return',
    })
    const reason = written.structuredContent.duplicates.find((duplicate: { id: string }) => duplicate.id === vault.ids.get(pair.existing))?.reason
    const score = pair.score ?? 0
    const expected = score >= SIMILAR_MEANING_MIN
      ? 'similar_meaning'
      : score >= SIMILAR_MEANING_HINT_MIN
        ? 'nearby_meaning'
        : undefined
    expect(reason, `${pair.id}: memory_write flags ${pair.existing} as similar_meaning from SIMILAR_MEANING_MIN and as nearby_meaning from SIMILAR_MEANING_HINT_MIN`).toBe(expected)
  }

  await expectCacheCurrent()
  console.warn(`KIOKU_EVAL_REPORT ${JSON.stringify({
    modes: modeTable(reports),
    heldOut: modeTable({
      hybrid: heldOut('hybrid'),
      typed: heldOut('typed'),
    }),
    negative: negativeTable(reports),
    dedup: `${sweepTable(sweep)}\n\nSIMILAR_MEANING_MIN is ${SIMILAR_MEANING_MIN} and SIMILAR_MEANING_HINT_MIN is ${SIMILAR_MEANING_HINT_MIN}. Pair scores (duplicate, score): ${pairs.map(pair => `${pair.id} ${pair.duplicate ? 'dup' : 'not'} ${pair.score?.toFixed(3) ?? '-'}`).join(', ')}.`,
  })}`)
  const current = baselineOf(reports)
  console.warn(`KIOKU_EVAL_BASELINE ${JSON.stringify(current)}`)

  expect(belowBaseline(current, baseline as Baseline), 'no recall@5 or MRR is below test/eval/baseline.json; pnpm eval rewrites it, so commit an intended drop').toEqual([])
  const { keyword, hybrid, typed } = reports
  expect(typed!.overall.recallAt5, 'typed recall@5 is not below hybrid').toBeGreaterThanOrEqual(hybrid!.overall.recallAt5)
  expect(typed!.overall.mrr, 'typed MRR is not below hybrid').toBeGreaterThanOrEqual(hybrid!.overall.mrr)
  for (const kind of KEYWORD_STRONG) {
    expect(typed!.byKind[kind]!.recallAt5, `typed recall@5 on ${kind} queries is not below hybrid`).toBeGreaterThanOrEqual(hybrid!.byKind[kind]!.recallAt5)
    expect(typed!.byKind[kind]!.mrr, `typed MRR on ${kind} queries is not below hybrid`).toBeGreaterThanOrEqual(hybrid!.byKind[kind]!.mrr)
  }
  expect(hybrid!.overall.recallAt5, 'hybrid recall@5 is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.recallAt5)
  expect(hybrid!.overall.mrr, 'hybrid MRR is not below keyword-only').toBeGreaterThanOrEqual(keyword!.overall.mrr)
  for (const kind of KEYWORD_STRONG) {
    expect(hybrid!.byKind[kind]!.recallAt5, `hybrid recall@5 on ${kind} queries is not below keyword-only`).toBeGreaterThanOrEqual(keyword!.byKind[kind]!.recallAt5)
    expect(hybrid!.byKind[kind]!.mrr, `hybrid MRR on ${kind} queries is not below keyword-only`).toBeGreaterThanOrEqual(keyword!.byKind[kind]!.mrr)
  }
  const atMin = sweep.find(row => row.threshold === SIMILAR_MEANING_MIN)!
  expect(atMin.precision ?? 1, 'no labeled non-duplicate reaches SIMILAR_MEANING_MIN').toBe(1)
  const atHint = sweep.find(row => row.threshold === SIMILAR_MEANING_HINT_MIN)!
  expect(atHint.precision ?? 1, 'no labeled non-duplicate reaches SIMILAR_MEANING_HINT_MIN').toBe(1)
})
