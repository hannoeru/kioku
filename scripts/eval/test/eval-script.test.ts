import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { decodeVector, DIMENSIONS, encodeVector, keepOnly, MODEL, pairKey, RERANK_MODEL, textKey } from '../src/cache.ts'
import { replaceResults, RESULTS_END, RESULTS_START } from '../src/docs.ts'
import { parseEvalOutput } from '../src/markers.ts'
import { BATCH_SIZE, embedAll, parseEmbedOutput, parseRerankOutput, RERANK_BATCH_SIZE, rerankAll } from '../src/workers-ai.ts'

const vector = Array.from({ length: DIMENSIONS }, (_, index) => Math.fround(Math.sin(index)))

describe('embedding cache', () => {
  it('keys a text by the SHA-256 of its UTF-8 bytes', () => {
    expect(textKey('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('stores a vector as little-endian float32 and reads it back unchanged', () => {
    const encoded = encodeVector(vector)
    expect(Buffer.from(encoded, 'base64')).toHaveLength(DIMENSIONS * 4)
    expect(decodeVector(encoded)).toEqual(vector)
  })

  it('refuses a vector with the wrong dimensions', () => {
    expect(() => encodeVector([1, 2, 3])).toThrow(`expected ${DIMENSIONS} dimensions, got 3`)
  })

  it('keys a rerank pair by the SHA-256 of the JSON array of the query and the text', () => {
    expect(pairKey('q', 't')).toBe(textKey('["q","t"]'))
  })

  it('keeps only the vectors of the texts that the last run used', () => {
    const cache = {
      model: MODEL,
      dimensions: DIMENSIONS,
      vectors: { [textKey('a')]: 'A', [textKey('b')]: 'B' },
    } as const
    expect(keepOnly(cache, [
      textKey('b'),
      textKey('c'),
    ]).vectors).toEqual({ [textKey('b')]: 'B' })
  })
})

describe('eval output', () => {
  it('reads the used keys, every missing text and the report from vitest stdout', () => {
    const stdout = [
      'stdout | test/eval/eval.test.ts > hybrid search ...',
      'KIOKU_EVAL_USED ["k1","k2"]',
      'KIOKU_EVAL_MISSING "line one\\nline two"',
      'KIOKU_EVAL_MISSING "東京"',
      'KIOKU_EVAL_RERANK_USED ["p1"]',
      'KIOKU_EVAL_RERANK_MISSING ["東京","title\\nsnippet"]',
      'KIOKU_EVAL_REPORT {"modes":"| a |","negative":"| b |"}',
      ' ✓ test/eval/eval.test.ts',
    ].join('\n')
    expect(parseEvalOutput(stdout)).toEqual({
      used: ['k1', 'k2'],
      missing: ['line one\nline two', '東京'],
      rerankUsed: ['p1'],
      rerankMissing: [
        ['東京', 'title\nsnippet'],
      ],
      report: { modes: '| a |', negative: '| b |' },
    })
  })

  it('replaces only the results block of the doc', () => {
    const doc = `# Eval\n\nintro\n\n${RESULTS_START}\nold\n${RESULTS_END}\n\nrerun steps\n`
    expect(replaceResults(doc, { modes: '| m |', negative: '| n |' })).toBe(`# Eval\n\nintro\n\n${RESULTS_START}\n\n### Recall@5 and MRR by query kind\n\n| m |\n\n### Negative queries (no relevant note)\n\n| n |\n\n${RESULTS_END}\n\nrerun steps\n`)
  })
})

describe('workers AI output', () => {
  it('accepts one 1024-dimension vector per text', () => {
    expect(parseEmbedOutput(JSON.stringify({
      meta: {},
      data: [vector],
    }), 1)).toEqual([vector])
  })

  it('rejects a count that does not match the texts', () => {
    expect(() => parseEmbedOutput(JSON.stringify({
      data: [vector],
    }), 2)).toThrow(`${MODEL} returned 1 embeddings for 2 texts`)
  })

  it('sends the texts in batches the model accepts and keeps their order', async () => {
    const texts = Array.from({ length: BATCH_SIZE * 2 + 1 }, (_, index) => String(index))
    const sizes: number[] = []
    const vectors = await embedAll(texts, async (batch) => {
      sizes.push(batch.length)
      return batch.map(text => [
        Number(text),
      ])
    })
    expect(sizes).toEqual([BATCH_SIZE, BATCH_SIZE, 1])
    expect(vectors.map(([value]) => value)).toEqual(texts.map(Number))
  })
})

describe('workers AI rerank output', () => {
  it('puts each score back at the index of its text, whatever the response order', () => {
    expect(parseRerankOutput(JSON.stringify({
      meta: {},
      response: [
        { id: 1, score: 0.9 },
        { id: 0, score: 0.1 },
      ],
    }), 2)).toEqual([0.1, 0.9])
  })

  it('rejects a response that leaves out a text', () => {
    expect(() => parseRerankOutput(JSON.stringify({
      response: [
        { id: 0, score: 0.5 },
      ],
    }), 2)).toThrow(`${RERANK_MODEL} returned 1 scores for 2 texts`)
  })

  it('sends one call per query in batches and keeps the pair order', async () => {
    const pairs: [string, string][] = [
      ...Array.from({ length: RERANK_BATCH_SIZE + 1 }, (_, index): [string, string] => [
        'a',
        String(index),
      ]),
      ['b', '100'],
    ]
    const calls: [string, number][] = []
    const scores = await rerankAll(pairs, async (query, texts) => {
      calls.push([query, texts.length])
      return texts.map(Number)
    })
    expect(calls).toEqual([
      ['a', RERANK_BATCH_SIZE],
      ['a', 1],
      ['b', 1],
    ])
    expect(scores).toEqual(pairs.map(([, text]) => Number(text)))
  })
})
