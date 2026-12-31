import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { json } from 'node:stream/consumers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { decodeVector, DIMENSIONS, encodeVector, keepOnly, textKey } from '../src/cache.ts'
import { replaceResults, RESULTS_END, RESULTS_START } from '../src/docs.ts'
import { parseEvalOutput } from '../src/markers.ts'
import { BATCH_SIZE, cfEmbed, embedAll, parseEmbedOutput } from '../src/workers-ai.ts'

const MODEL = '@cf/qwen/qwen3-embedding-0.6b'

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
  it('reports no used keys when the run printed no USED marker', () => {
    expect(parseEvalOutput('Error: workerd did not start\n').used).toBeNull()
  })

  it('reads the used keys, every missing text and the report from vitest stdout', () => {
    const stdout = [
      'stdout | test/eval/eval.test.ts > hybrid search ...',
      'KIOKU_EVAL_USED ["k1","k2"]',
      'KIOKU_EVAL_MISSING "line one\\nline two"',
      'KIOKU_EVAL_MISSING "東京"',
      'KIOKU_EVAL_REPORT {"modes":"| a |","negative":"| b |"}',
      'KIOKU_EVAL_BASELINE {"hybrid":{"overall":{"recallAt5":0.9,"mrr":0.8},"byKind":{"exact":{"recallAt5":1,"mrr":1}}}}',
      ' ✓ test/eval/eval.test.ts',
    ].join('\n')
    expect(parseEvalOutput(stdout)).toEqual({
      used: ['k1', 'k2'],
      missing: ['line one\nline two', '東京'],
      report: { modes: '| a |', negative: '| b |' },
      baseline: {
        hybrid: {
          overall: { recallAt5: 0.9, mrr: 0.8 },
          byKind: {
            exact: { recallAt5: 1, mrr: 1 },
          },
        },
      },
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
    }), 1, MODEL)).toEqual([vector])
  })

  it('rejects a count that does not match the texts, and names the model of the cache', () => {
    expect(() => parseEmbedOutput(JSON.stringify({
      data: [vector],
    }), 2, MODEL)).toThrow(`${MODEL} returned 1 embeddings for 2 texts`)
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

describe('embedding with the installed cf', () => {
  it('sends the texts to the model as the request body', async () => {
    const bodies: unknown[] = []
    const server = createServer(async (request, response) => {
      if (request.method === 'POST')
        bodies.push(await json(request))
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        success: true,
        errors: [],
        messages: [],
        result: {
          data: [vector, vector],
        },
      }))
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const home = await mkdtemp(join(tmpdir(), 'kioku-cf-home-'))
    onTestFinished(async () => {
      vi.unstubAllEnvs()
      server.close()
      await rm(home, { recursive: true, force: true })
    })
    const { port } = server.address() as AddressInfo
    for (const [name, value] of Object.entries({
      HOME: home,
      XDG_CONFIG_HOME: home,
      NO_PROXY: '127.0.0.1',
      CF_SEND_TELEMETRY: 'false',
      CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}`,
      CLOUDFLARE_API_TOKEN: 'test-credential',
      CLOUDFLARE_ACCOUNT_ID: 'acc123',
    }))
      vi.stubEnv(name, value)
    const texts = ['line "one"\nline $(two)', '東京']
    const cfBinary = resolve(import.meta.dirname, '../../worker/node_modules/.bin/cf')
    expect(await cfEmbed(cfBinary, MODEL)(texts)).toEqual([vector, vector])
    expect(bodies).toContainEqual(expect.objectContaining({
      input: { text: texts },
    }))
  })
})

describe('eval script', () => {
  it('leaves the embedding cache unchanged when the eval run prints no markers', async () => {
    const cachePath = resolve(import.meta.dirname, '../../worker/test/eval/embeddings.json')
    const before = await readFile(cachePath)
    const bin = await mkdtemp(join(tmpdir(), 'kioku-eval-'))
    try {
      await symlink(process.execPath, join(bin, 'node'))
      const run = spawnSync(join(bin, 'node'), ['src/main.ts'], {
        cwd: resolve(import.meta.dirname, '..'),
        encoding: 'utf8',
        env: { PATH: bin },
      })
      expect(run.status).toBe(1)
      expect(run.stderr).toContain('the cache is unchanged')
      expect((await readFile(cachePath)).equals(before)).toBe(true)
    }
    finally {
      await writeFile(cachePath, before)
      await rm(bin, { recursive: true, force: true })
    }
  })
})
