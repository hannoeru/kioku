/// <reference types="vite/client" />
import type { VaultDurableObject } from '../../src/vault'
import type { VectorHitInput } from '../../src/vault/inputs'
import type { ModeReport, QueryRun } from './metrics'
import type { EvalQuery, QueryKind } from './types'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { RANKING } from '../../src/search/fuse'
import { nearestNotes, SEARCH_TOP_K, vectorFilter } from '../../src/search/semantic'
import { actor } from '../fixtures/vault'
import { expectCacheCurrent, loadEvalVault } from './harness'
import { modeReport, modeTable } from './metrics'
import { queries } from './queries'

type Weights = Pick<typeof RANKING, 'keyword' | 'vector' | 'rrfK' | 'vectorMinScore'>

const GRID = {
  keyword: [0.5, 1],
  vector: [0.8, 1, 2, 3, 4, 6],
  rrfK: [5, 10, 20, 60],
  vectorMinScore: [0, 0.35, 0.4, 0.45, 0.5],
}
const KEYWORD_STRONG: QueryKind[] = ['exact', 'short_ja']

function holdOut(all: EvalQuery[]): { tune: EvalQuery[], heldOut: EvalQuery[] } {
  const seen = new Map<QueryKind, number>()
  const tune: EvalQuery[] = []
  const heldOut: EvalQuery[] = []
  for (const query of all) {
    const index = seen.get(query.kind) ?? 0
    seen.set(query.kind, index + 1);
    (index % 3 === 2
      ? heldOut
      : tune).push(query)
  }
  return { tune, heldOut }
}

function combos(): Weights[] {
  return GRID.keyword.flatMap(keyword => GRID.vector.flatMap(vector => GRID.rrfK.flatMap(rrfK => GRID.vectorMinScore.map(vectorMinScore => ({
    keyword,
    vector,
    rrfK,
    vectorMinScore,
  })))))
}

function objective(report: ModeReport): number {
  return report.overall.recallAt5 + report.overall.mrr
}

function keepsKeywordKinds(hybrid: ModeReport, keyword: ModeReport): boolean {
  return KEYWORD_STRONG.every(kind => hybrid.byKind[kind]!.recallAt5 >= keyword.byKind[kind]!.recallAt5 && hybrid.byKind[kind]!.mrr >= keyword.byKind[kind]!.mrr)
}

function label(weights: Weights): string {
  return `kw ${weights.keyword} vec ${weights.vector} k ${weights.rrfK} min ${weights.vectorMinScore}`
}

describe.runIf(import.meta.env.MODE === 'tune')('ranking weights', () => {
  it('searches the fusion weights on two thirds of the queries and checks them on the held-out third', { timeout: 600_000 }, async () => {
    const vault = await loadEvalVault()
    const hits = new Map<string, VectorHitInput[]>()
    for (const query of queries)
      hits.set(query.id, await nearestNotes(env, vault.name, query.query, vectorFilter(), SEARCH_TOP_K))
    await expectCacheCurrent()

    const current: Weights = {
      keyword: RANKING.keyword,
      vector: RANKING.vector,
      rrfK: RANKING.rrfK,
      vectorMinScore: RANKING.vectorMinScore,
    }
    const { tune, heldOut } = holdOut(queries)
    const results = await runInDurableObject(vault.stub, async (instance: VaultDurableObject) => {
      const runs = (set: EvalQuery[], mode: 'keyword' | 'semantic' | 'hybrid'): QueryRun[] => set.map(query => ({
        query,
        ranked: instance.search(actor, {
          query: query.query,
          limit: 10,
          mode,
          vector: mode === 'keyword'
            ? []
            : hits.get(query.id)!,
        }).map(hit => hit.path),
      }))
      const evaluate = (weights: Weights) => {
        Object.assign(RANKING, weights)
        return {
          weights,
          tune: modeReport(runs(tune, 'hybrid')),
          heldOut: modeReport(runs(heldOut, 'hybrid')),
          all: modeReport(runs(queries, 'hybrid')),
        }
      }
      try {
        return {
          keyword: {
            tune: modeReport(runs(tune, 'keyword')),
            heldOut: modeReport(runs(heldOut, 'keyword')),
            all: modeReport(runs(queries, 'keyword')),
          },
          vector: {
            tune: modeReport(runs(tune, 'semantic')),
            heldOut: modeReport(runs(heldOut, 'semantic')),
            all: modeReport(runs(queries, 'semantic')),
          },
          current: evaluate(current),
          grid: combos().map(evaluate),
        }
      }
      finally {
        Object.assign(RANKING, current)
      }
    })

    const allowed = results.grid
      .filter(entry => keepsKeywordKinds(entry.tune, results.keyword.tune))
      .sort((a, b) => objective(b.tune) - objective(a.tune))
    const best = allowed[0]!
    const row = (name: string, entry: { tune: ModeReport, heldOut: ModeReport, all: ModeReport }) =>
      `| ${name} | ${entry.tune.overall.recallAt5.toFixed(3)} | ${entry.tune.overall.mrr.toFixed(3)} | ${entry.heldOut.overall.recallAt5.toFixed(3)} | ${entry.heldOut.overall.mrr.toFixed(3)} | ${entry.all.negative.meanTop5.toFixed(1)} |`
    console.warn([
      `KIOKU_EVAL_TUNE tune ${tune.length} queries, held out ${heldOut.length}, ${results.grid.length} weight sets, ${allowed.length} keep keyword-strong kinds on the tune set`,
      '| Ranking | Tune R@5 | Tune MRR | Held-out R@5 | Held-out MRR | Negative false hits in top 5 |',
      '| --- | --- | --- | --- | --- | --- |',
      row('keyword only', results.keyword),
      row('vector only', results.vector),
      row(`current: ${label(current)}`, results.current),
      ...allowed.slice(0, 12).map(entry => row(label(entry.weights), entry)),
      ...GRID.vectorMinScore.map((min) => {
        const entry = allowed.find(candidate => candidate.weights.vectorMinScore === min)!
        return row(`best with min ${min}: ${label(entry.weights)}`, entry)
      }),
      '',
      `Best on the tune set: ${label(best.weights)}. Full set by kind:`,
      modeTable({
        keyword: results.keyword.all,
        vector: results.vector.all,
        current: results.current.all,
        best: best.all,
      }),
    ].join('\n'))
    expect(best).toBeDefined()
  })
})
