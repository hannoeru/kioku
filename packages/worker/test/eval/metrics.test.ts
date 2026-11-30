import type { EvalQuery } from './types'
import { describe, expect, it } from 'vite-plus/test'
import { corpus } from './corpus'
import { dedupProbes } from './dedup'
import { belowBaseline, modeReport, recallAt, reciprocalRank, thresholdSweep } from './metrics'
import { queries } from './queries'

function query(relevant: string[], kind: EvalQuery['kind'] = 'exact'): EvalQuery {
  return {
    id: 'q',
    kind,
    query: 'q',
    relevant,
    searches: [],
  }
}

describe('ranking metrics', () => {
  it('counts the share of relevant notes in the top 5', () => {
    expect(recallAt({
      query: query(['a', 'b']),
      ranked: ['x', 'a', 'y', 'z', 'w', 'b'],
    })).toBe(0.5)
  })

  it('scores the first relevant hit by its reciprocal rank, and a miss as 0', () => {
    expect(reciprocalRank({
      query: query(['a', 'b']),
      ranked: ['x', 'y', 'b', 'a'],
    })).toBeCloseTo(1 / 3)
    expect(reciprocalRank({
      query: query(['a']),
      ranked: ['x'],
    })).toBe(0)
  })

  it('averages positive queries per kind and reports negative queries apart', () => {
    const report = modeReport([
      {
        query: query(['a'], 'exact'),
        ranked: ['a'],
      },
      {
        query: query(['b'], 'paraphrase'),
        ranked: ['x', 'b'],
      },
      {
        query: query([], 'negative'),
        ranked: [],
      },
      {
        query: query([], 'negative'),
        ranked: ['x', 'y'],
      },
    ])
    expect(report.overall).toEqual({ queries: 2, recallAt5: 1, mrr: 0.75 })
    expect(report.byKind.paraphrase).toEqual({ queries: 1, recallAt5: 1, mrr: 0.5 })
    expect(report.byKind.negative).toBeUndefined()
    expect(report.negative).toEqual({ queries: 2, empty: 1, meanTop5: 1 })
  })

  it('lists each overall and per-kind value that is below the baseline, and a mode or kind that the run lost as 0', () => {
    const baseline = {
      hybrid: {
        overall: { recallAt5: 0.9, mrr: 0.8 },
        byKind: {
          exact: { recallAt5: 1, mrr: 1 },
          paraphrase: { recallAt5: 0.5, mrr: 0.5 },
        },
      },
      typed: {
        overall: { recallAt5: 0.9, mrr: 0.9 },
        byKind: {},
      },
    }
    expect(belowBaseline({
      hybrid: {
        overall: { recallAt5: 0.95, mrr: 0.79 },
        byKind: {
          exact: { recallAt5: 1, mrr: 1 },
        },
      },
    }, baseline)).toEqual([
      'hybrid overall mrr 0.790 < 0.800',
      'hybrid paraphrase recallAt5 0.000 < 0.500',
      'hybrid paraphrase mrr 0.000 < 0.500',
      'typed overall recallAt5 0.000 < 0.900',
      'typed overall mrr 0.000 < 0.900',
    ])
    expect(belowBaseline(baseline, baseline)).toEqual([])
  })

  it('computes precision and recall of duplicate flags at each threshold', () => {
    const rows = thresholdSweep([
      { duplicate: true, score: 0.9 },
      { duplicate: true, score: 0.7 },
      { duplicate: false, score: 0.8 },
      { duplicate: false, score: null },
    ], [0.75, 0.95])
    expect(rows).toEqual([
      {
        threshold: 0.75,
        flagged: 2,
        precision: 0.5,
        recall: 0.5,
      },
      {
        threshold: 0.95,
        flagged: 0,
        precision: null,
        recall: 0,
      },
    ])
  })
})

describe('eval fixtures', () => {
  const paths = new Set(corpus.map(note => note.path))
  const superseded = new Set(corpus.flatMap(note => note.supersedes ?? []))

  it('gives every corpus note a unique path and supersedes only an earlier note', () => {
    expect(paths.size).toBe(corpus.length)
    corpus.forEach((note, index) => {
      if (note.supersedes)
        expect(corpus.slice(0, index).map(earlier => earlier.path)).toContain(note.supersedes)
    })
  })

  it('expects only active corpus notes, and none for a negative query', () => {
    expect(new Set(queries.map(q => q.id)).size).toBe(queries.length)
    for (const { id, kind, relevant } of queries) {
      expect(relevant.length === 0, id).toBe(kind === 'negative')
      for (const path of relevant) {
        expect(paths.has(path), `${id}: ${path}`).toBe(true)
        expect(superseded.has(path), `${id}: ${path} is superseded`).toBe(false)
      }
    }
  })

  it('uses two-character queries for the short Japanese and short Chinese kinds', () => {
    for (const q of queries.filter(q => q.kind === 'short_ja' || q.kind === 'short_zh'))
      expect([...q.query], q.id).toHaveLength(2)
  })

  it('uses a Chinese query with no verbatim match in its note for the variant kind', () => {
    for (const q of queries.filter(q => q.kind === 'variant_zh')) {
      const note = corpus.find(note => note.path === q.relevant[0])!
      expect(`${note.title}\n${note.body}`.includes(q.query), q.id).toBe(false)
    }
  })

  it('compares each dedup probe with an active corpus note', () => {
    for (const probe of dedupProbes) {
      expect(paths.has(probe.existing), probe.id).toBe(true)
      expect(superseded.has(probe.existing), probe.id).toBe(false)
    }
  })
})
