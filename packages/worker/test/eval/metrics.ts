import type { EvalQuery, QueryKind } from './types'
import { queryKinds } from './types'

export const RECALL_DEPTH = 5

export interface QueryRun {
  query: EvalQuery
  ranked: string[]
}

export interface Score {
  queries: number
  recallAt5: number
  mrr: number
}

export interface NegativeScore {
  queries: number
  empty: number
  meanTop5: number
}

export interface ModeReport {
  overall: Score
  byKind: Partial<Record<QueryKind, Score>>
  negative: NegativeScore
}

// Every third query of each kind, for checks that the ranking was not tuned on.
export function holdOut(all: EvalQuery[]): { tune: EvalQuery[], heldOut: EvalQuery[] } {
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

export function recallAt(run: QueryRun, depth = RECALL_DEPTH): number {
  const top = new Set(run.ranked.slice(0, depth))
  return run.query.relevant.filter(path => top.has(path)).length / run.query.relevant.length
}

export function reciprocalRank(run: QueryRun): number {
  const relevant = new Set(run.query.relevant)
  const rank = run.ranked.findIndex(path => relevant.has(path))
  return rank < 0
    ? 0
    : 1 / (rank + 1)
}

function mean(values: number[]): number {
  return values.length === 0
    ? 0
    : values.reduce((sum, value) => sum + value, 0) / values.length
}

function score(runs: QueryRun[]): Score {
  return {
    queries: runs.length,
    recallAt5: mean(runs.map(run => recallAt(run))),
    mrr: mean(runs.map(reciprocalRank)),
  }
}

export function modeReport(runs: QueryRun[]): ModeReport {
  const positive = runs.filter(run => run.query.relevant.length > 0)
  const negative = runs.filter(run => run.query.relevant.length === 0)
  const byKind: Partial<Record<QueryKind, Score>> = {}
  for (const kind of queryKinds) {
    const ofKind = positive.filter(run => run.query.kind === kind)
    if (ofKind.length > 0)
      byKind[kind] = score(ofKind)
  }
  return {
    overall: score(positive),
    byKind,
    negative: {
      queries: negative.length,
      empty: negative.filter(run => run.ranked.length === 0).length,
      meanTop5: mean(negative.map(run => Math.min(run.ranked.length, RECALL_DEPTH))),
    },
  }
}

export interface BaselineScore {
  recallAt5: number
  mrr: number
}

export interface ModeBaseline {
  overall: BaselineScore
  byKind: Partial<Record<QueryKind, BaselineScore>>
}

export type Baseline = Record<string, ModeBaseline>

function baselineScore({ recallAt5, mrr }: Score): BaselineScore {
  return { recallAt5, mrr }
}

export function baselineOf(reports: Record<string, ModeReport>): Baseline {
  return Object.fromEntries(Object.entries(reports).map(([mode, report]) => [
    mode,
    {
      overall: baselineScore(report.overall),
      byKind: Object.fromEntries(Object.entries(report.byKind).map(([kind, found]) => [
        kind,
        baselineScore(found),
      ])),
    },
  ]))
}

// Each recall@5 and MRR of `current` that is below the same value of `baseline`, as `mode kind metric current < baseline`.
export function belowBaseline(current: Baseline, baseline: Baseline): string[] {
  const drops: string[] = []
  for (const [mode, expected] of Object.entries(baseline)) {
    const found = current[mode]
    const scores: [string, BaselineScore, BaselineScore | undefined][] = [
      ['overall', expected.overall, found?.overall],
      ...Object.entries(expected.byKind).map(([kind, score]): [string, BaselineScore, BaselineScore | undefined] => [kind, score, found?.byKind[kind as QueryKind]]),
    ]
    for (const [label, want, got] of scores) {
      for (const metric of ['recallAt5', 'mrr'] as const) {
        const value = got?.[metric] ?? 0
        if (value < want[metric])
          drops.push(`${mode} ${label} ${metric} ${value.toFixed(3)} < ${want[metric].toFixed(3)}`)
      }
    }
  }
  return drops
}

export interface LabeledPair {
  duplicate: boolean
  score: number | null
}

export interface ThresholdRow {
  threshold: number
  flagged: number
  precision: number | null
  recall: number
}

export function thresholdSweep(pairs: LabeledPair[], thresholds: number[]): ThresholdRow[] {
  const positives = pairs.filter(pair => pair.duplicate).length
  return thresholds.map((threshold) => {
    const flagged = pairs.filter(pair => pair.score !== null && pair.score >= threshold)
    const correct = flagged.filter(pair => pair.duplicate).length
    return {
      threshold,
      flagged: flagged.length,
      precision: flagged.length === 0
        ? null
        : correct / flagged.length,
      recall: positives === 0
        ? 0
        : correct / positives,
    }
  })
}

function fixed(value: number | null): string {
  return value === null
    ? '-'
    : value.toFixed(3)
}

export function modeTable(reports: Record<string, ModeReport>): string {
  const modes = Object.keys(reports)
  const header = [
    'Query kind',
    'Queries',
    ...modes.flatMap(mode => [`${mode} R@5`, `${mode} MRR`]),
  ]
  const kinds = queryKinds.filter(kind => modes.some(mode => reports[mode]!.byKind[kind]))
  const row = (label: string, pick: (report: ModeReport) => Score | undefined) => {
    const count = pick(reports[modes[0]!]!)?.queries ?? 0
    return [
      label,
      String(count),
      ...modes.flatMap((mode) => {
        const found = pick(reports[mode]!)
        return [
          fixed(found?.recallAt5 ?? null),
          fixed(found?.mrr ?? null),
        ]
      }),
    ]
  }
  const rows = [
    ...kinds.map(kind => row(kind, report => report.byKind[kind])),
    row('all positive', report => report.overall),
  ]
  return markdownTable(header, rows)
}

export function negativeTable(reports: Record<string, ModeReport>): string {
  return markdownTable(
    [
      'Mode',
      'Negative queries',
      'No result',
      'Mean false hits in the top 5',
    ],
    Object.entries(reports).map(([mode, report]) => [
      mode,
      String(report.negative.queries),
      String(report.negative.empty),
      report.negative.meanTop5.toFixed(1),
    ]),
  )
}

export function sweepTable(rows: ThresholdRow[]): string {
  return markdownTable(
    [
      'Threshold',
      'Flagged',
      'Precision',
      'Recall',
    ],
    rows.map(row => [
      row.threshold.toFixed(2),
      String(row.flagged),
      fixed(row.precision),
      fixed(row.recall),
    ]),
  )
}

function markdownTable(header: string[], rows: string[][]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.join(' | ')} |`),
  ].join('\n')
}
