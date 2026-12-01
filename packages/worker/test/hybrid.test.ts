import type { IndexJob } from '../src/vault/model'
import type { Connection } from './fixtures/mcp'
import { createMessageBatch, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { handleIndexBatch, indexerDeps } from '../src/indexer/consumer'
import { SEMANTIC_TIMEOUT_MS } from '../src/search/semantic'
import { chunkBody } from '../src/semantic/chunk'
import { SIMILAR_MEANING_HINT_MIN, SIMILAR_MEANING_MIN } from '../src/vault/store'
import { vaultStub } from '../src/vault/stub'
import { patConnection, text, tool } from './fixtures/mcp'
import { indexVectors, storeVectors, vectorOf, withAi } from './fixtures/semantic'
import { actor, created, holdJobs, note, openVault, rejection } from './fixtures/vault'

// withAi changes env.AI for the whole isolate. A Queue consumer that indexed a write in the background at that time would call the
// changed binding, and one that never answers hangs it. So the vault holds its index jobs, and a test drains them itself.
const held = new WeakMap<Connection, IndexJob[]>()

async function writer(): Promise<Connection> {
  const connection = await patConnection(['memory:write'])
  held.set(connection, await holdJobs(vaultStub(env)))
  return connection
}

async function drain(connection: Connection): Promise<void> {
  const jobs = held.get(connection)!.splice(0)
  const batch = createMessageBatch('kioku-index', jobs.map((body, i) => ({
    id: `m${i}`,
    timestamp: new Date(),
    attempts: 1,
    body,
  })))
  await handleIndexBatch(batch, indexerDeps(env))
}

interface Written { id: string, path: string, url: string }

async function write(connection: Connection, title: string, body: string, extra: Record<string, unknown> = {}): Promise<Written> {
  const result = await tool(connection, 'memory_write', {
    title,
    body,
    type: 'fact',
    on_duplicate: 'create',
    ...extra,
  })
  expect(result.structuredContent?.status, text(result)).toBe('created')
  return result.structuredContent as Written
}

function ids(result: { structuredContent?: any }): string[] {
  return result.structuredContent.results.map((hit: { id: string }) => hit.id)
}

const failingAi = {
  run: () => Promise.reject(new Error('AI is down')),
}

function recordingAi(): { ai: { run: (model: string, input: { text: string[] }) => Promise<unknown> }, calls: string[][] } {
  const calls: string[][] = []
  const real = env.AI
  return {
    calls,
    ai: {
      run: async (model, input) => {
        calls.push(input.text)
        return real.run(model as keyof AiModels, input as never)
      },
    },
  }
}

// About 500 tokens, so that the next heading starts a second chunk.
const FILLER = 'Plain words fill this paragraph to reach the size. '.repeat(40).trim()

// Stores the real chunks of the note body, each with the vector of one embedded text.
async function indexChunks(note: Written, embedded: string[]): Promise<void> {
  const body = await runInDurableObject(vaultStub(env), async (_instance, state) =>
    state.storage.sql.exec<{ body: string }>('SELECT body FROM notes WHERE id = ?', note.id).one().body)
  const texts = chunkBody(body).map(chunk => chunk.text)
  expect(texts).toHaveLength(embedded.length)
  await indexVectors(note, embedded, texts)
}

async function releaseNotes(connection: Connection) {
  const both = await write(connection, 'Release steps for the CLI', 'Tag, build, publish.')
  const keywordOnly = await write(connection, 'Where the docs live', 'The release steps live in RELEASING.md.')
  const vectorOnly = await write(connection, 'Publishing a new version', `${FILLER}\n\n## Publishing\n\nBump the version, tag it and push the tag.\nThen write the notes.`)
  await indexVectors(both, ['Release steps for the CLI\nTag, build, publish.'])
  await indexChunks(vectorOnly, ['unrelated words', 'release steps'])
  return { both, keywordOnly, vectorOnly }
}

describe('memory_search with a plain query', () => {
  it('fuses keyword and vector hits: both lists first, then the top vector-only hit, then keyword only', async () => {
    const connection = await writer()
    const { both, keywordOnly, vectorOnly } = await releaseNotes(connection)
    const result = await tool(connection, 'memory_search', { query: 'release steps' })
    // both: rank 1 in the two BM25 lists (weight 1) and rank 2 in the vector list (weight 4), with k = 3.
    // vectorOnly: rank 1 in the vector list only, 4/4, beats keywordOnly: rank 2 in the two BM25 lists, 2/5.
    expect(ids(result)).toEqual([both.id, vectorOnly.id, keywordOnly.id])
    expect(result.structuredContent.notice, 'keywordOnly has no vectors').toBe('1 note has no vectors yet, so search by meaning can miss it.')
  })

  it('scales the keyword score of a note that gets no vectors by the share of the keyword lists, so a task can beat a vector-only hit', async () => {
    const connection = await writer()
    const both = await write(connection, 'Release steps for the CLI', 'Tag, build, publish.')
    const task = await write(connection, 'Where the docs live', 'The release steps live in RELEASING.md.', { type: 'task' })
    const vectorOnly = await write(connection, 'Publishing a new version', `${FILLER}\n\n## Publishing\n\nBump the version, tag it and push the tag.\nThen write the notes.`)
    await indexVectors(both, ['Release steps for the CLI\nTag, build, publish.'])
    await indexChunks(vectorOnly, ['unrelated words', 'release steps'])
    const result = await tool(connection, 'memory_search', { query: 'release steps' })
    // task: rank 2 in the two BM25 lists, 2/5, times (2.5 + 4) / 2.5 for the keyword weights 1, 1 and 0.5 and the vector weight 4, beats vectorOnly: 4/4.
    expect(ids(result)).toEqual([both.id, task.id, vectorOnly.id])
  })

  it('takes the snippet of a vector-only hit from the body lines of its best chunk, with their line', async () => {
    const connection = await writer()
    const { vectorOnly, keywordOnly } = await releaseNotes(connection)
    const result = await tool(connection, 'memory_search', { query: 'release steps' })
    const byId = new Map<string, { line: number, snippet: string[] }>(result.structuredContent.results.map((hit: { id: string }) => [hit.id, hit]))
    expect(byId.get(vectorOnly.id)).toMatchObject({
      line: 3,
      snippet: ['## Publishing'],
    })
    expect(byId.get(keywordOnly.id)).toMatchObject({
      line: 1,
      snippet: ['The release steps live in RELEASING.md.'],
    })
  })

  it('takes the line of a vector-only hit from the position of its chunk, also when an earlier section starts with the same heading', async () => {
    const connection = await writer()
    const log = await write(connection, 'Work log', `### Decisions\n\n${FILLER}\n\n### Decisions\n\n- Ship the CLI first.`)
    await indexChunks(log, ['unrelated words', 'release order'])
    const result = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'release order' },
      ],
    })
    expect(result.structuredContent.results).toEqual([
      expect.objectContaining({
        id: log.id,
        line: 5,
        snippet: ['### Decisions'],
      }),
    ])
  })

  it('uses the whole body when the best chunk of a vector-only hit has no text or is not in the body', async () => {
    const connection = await writer()
    const empty = await write(connection, 'Publishing a new version', 'First body line.')
    const stale = await write(connection, 'Shipping a version', 'New first line.')
    await indexVectors(empty, ['release steps'], [''])
    await indexVectors(stale, ['release steps'], ['A line from an older version.'])
    const result = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'release steps' },
      ],
    })
    const byId = new Map<string, { line: number, snippet: string[] }>(result.structuredContent.results.map((hit: { id: string }) => [hit.id, hit]))
    expect(byId.get(empty.id)).toMatchObject({
      line: 1,
      snippet: ['First body line.'],
    })
    expect(byId.get(stale.id)).toMatchObject({
      line: 1,
      snippet: ['New first line.'],
    })
  })

  it('falls back to keyword search with a notice when the AI binding throws', async () => {
    const connection = await writer()
    const { both, keywordOnly } = await releaseNotes(connection)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await withAi(failingAi, () => tool(connection, 'memory_search', { query: 'release steps' }))
    expect(result.isError).toBeUndefined()
    expect(result.structuredContent.notice).toBe('Semantic search failed (AI is down), so this used keyword search.')
    expect(text(result)).toContain('Semantic search failed (AI is down)')
    expect(ids(result)).toEqual([both.id, keywordOnly.id])
    expect(error).toHaveBeenCalledWith('semantic search failed; using keyword only', expect.anything())
    error.mockRestore()
  })

  it('falls back to keyword search when Workers AI does not answer in time', async () => {
    const connection = await writer()
    const { both } = await releaseNotes(connection)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let started!: () => void
    const embedding = new Promise<void>(resolve => started = resolve)
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const search = withAi({
      run: () => {
        started()
        return new Promise(() => {})
      },
    }, () =>
      tool(connection, 'memory_search', { query: 'release steps' }))
    await embedding
    await vi.advanceTimersByTimeAsync(SEMANTIC_TIMEOUT_MS - 1)
    expect(vi.getTimerCount(), 'the search waits until the timeout').toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    vi.useRealTimers()
    const result = await search
    error.mockRestore()
    expect(result.structuredContent.notice).toContain(`more than ${SEMANTIC_TIMEOUT_MS} ms`)
    expect(ids(result)[0]).toBe(both.id)
  })
})

describe('memory_search with typed searches', () => {
  it('never calls Workers AI for lex items only', async () => {
    const connection = await writer()
    const { both, keywordOnly } = await releaseNotes(connection)
    let calls = 0
    const count = () => {
      calls++
      throw new Error('lex items must not call this binding')
    }
    const result = await withAi({ run: count }, () =>
      tool(connection, 'memory_search', {
        searches: [
          { type: 'lex', query: 'release steps' },
        ],
      }))
    expect(result.structuredContent.notice).toBeUndefined()
    expect(ids(result)).toEqual([both.id, keywordOnly.id])
    expect(calls).toBe(0)
  })

  it('returns vector hits only for vec items, in vector order', async () => {
    const connection = await writer()
    const { both, vectorOnly } = await releaseNotes(connection)
    const result = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'release steps' },
      ],
    })
    expect(ids(result)).toEqual([vectorOnly.id, both.id])
  })

  it('leaves out the old chunk vectors of a note that became a task before the Queue removed them', async () => {
    const connection = await writer()
    const { both, vectorOnly } = await releaseNotes(connection)
    const task = await write(connection, 'Release steps as a task', 'Do the release.', { type: 'task' })
    await indexVectors(task, ['release steps'])
    const result = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'release steps' },
      ],
    })
    expect(ids(result)).toEqual([vectorOnly.id, both.id])
  })

  it('embeds every vec and hyde text in one Workers AI call', async () => {
    const connection = await writer()
    const { ai, calls } = recordingAi()
    const result = await withAi(ai, () => tool(connection, 'memory_search', {
      searches: [
        { type: 'lex', query: 'release' },
        { type: 'vec', query: 'how do I ship a version' },
        { type: 'hyde', query: 'Tag the commit, build, then publish.' },
        { type: 'vec', query: 'release steps' },
      ],
    }))
    expect(result.structuredContent.notice).toBeUndefined()
    expect(calls).toEqual([
      ['how do I ship a version', 'Tag the commit, build, then publish.', 'release steps'],
    ])
  })

  it('gives the lists of the first item double weight', async () => {
    const connection = await writer()
    const alpha = await write(connection, 'Alpha', 'x')
    const beta = await write(connection, 'Beta', 'y')
    await storeVectors(alpha.id, [
      vectorOf(1),
    ])
    await storeVectors(beta.id, [
      vectorOf(0, 1),
    ])
    const ai = {
      run: async (_model: string, input: { text: string[] }) => ({
        data: input.text.map(query => query === 'first letter'
          ? vectorOf(0.9, Math.sqrt(0.19))
          : vectorOf(Math.sqrt(0.19), 0.9)),
      }),
    }
    const search = (order: string[]) => withAi(ai, () => tool(connection, 'memory_search', {
      searches: order.map(query => ({ type: 'vec', query })),
    }))
    // Each vec list ranks its own note first and the other second, so only the position weight decides.
    expect(ids(await search(['first letter', 'second letter']))).toEqual([alpha.id, beta.id])
    expect(ids(await search(['second letter', 'first letter']))).toEqual([beta.id, alpha.id])
  })

  it('searches the text of each vec and hyde item by keyword when the embedding fails', async () => {
    const connection = await writer()
    const { both, keywordOnly } = await releaseNotes(connection)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await withAi(failingAi, () => tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'release steps' },
        { type: 'hyde', query: 'RELEASING.md' },
      ],
    }))
    error.mockRestore()
    expect(result.structuredContent.notice).toBe('Semantic search failed (AI is down), so this used keyword search.')
    expect(ids(result)).toEqual([keywordOnly.id, both.id])
  })

  it('takes the snippet of a hyde keyword hit from its matching line when the embedding fails', async () => {
    const connection = await writer()
    const found = await write(connection, 'Shipping', 'Intro line.\n\nThe changelog lives in RELEASING.md.')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await withAi(failingAi, () => tool(connection, 'memory_search', {
      searches: [
        { type: 'hyde', query: 'RELEASING.md' },
      ],
    }))
    error.mockRestore()
    expect(result.structuredContent.results).toEqual([
      expect.objectContaining({
        id: found.id,
        line: 3,
        snippet: ['The changelog lives in RELEASING.md.'],
      }),
    ])
  })

  it('applies phrase, negation and prefix syntax in lex items, and keeps them literal in a plain query', async () => {
    const connection = await writer()
    const pool = await write(connection, 'Connection pool limit', 'The connection pool has 20 connections. Redis is not involved.')
    const redis = await write(connection, 'Redis pool', 'The Redis connection pool is separate.')
    const words = await write(connection, 'Pool of connections', 'A pool shared by every connection.')
    const lex = (query: string) => tool(connection, 'memory_search', {
      searches: [
        { type: 'lex', query },
      ],
    })
    expect(ids(await lex('"connection pool"')).sort()).toEqual([pool.id, redis.id].sort())
    expect(ids(await lex('"connection pool" -redis'))).toEqual([])
    expect(ids(await lex('pool -"redis connection"')).sort()).toEqual([pool.id, words.id].sort())
    expect(ids(await lex('conn*')).sort()).toEqual([pool.id, redis.id, words.id].sort())
    expect(ids(await tool(connection, 'memory_search', { query: '-redis' }))).toEqual(expect.arrayContaining([pool.id, redis.id]))
  })

  it('removes the notes that contain a negated lex term shorter than 3 code points inside a longer word', async () => {
    const connection = await writer()
    const tokyo = await write(connection, 'Trip notes', '東京に行った')
    const osaka = await write(connection, 'Trip plan', '大阪の話')
    const jsx = await write(connection, 'Trip JSX', 'A jsx component for the trip page')
    const lex = (query: string) => tool(connection, 'memory_search', {
      searches: [
        { type: 'lex', query },
      ],
    })
    expect(ids(await lex('trip')).sort()).toEqual([tokyo.id, osaka.id, jsx.id].sort())
    expect(ids(await lex('trip -東京')).sort()).toEqual([osaka.id, jsx.id].sort())
    expect(ids(await lex('trip -JS')).sort()).toEqual([tokyo.id, osaka.id].sort())
  })
})

describe('memory_search filters', () => {
  it('scores only the chunks of notes that pass type, status, path and tags filters', async () => {
    const connection = await writer()
    const match = await write(connection, 'Spike result', 'x', {
      type: 'decision',
      path: 'projects/kioku/spikes/fts',
      tags: ['m2'],
    })
    const otherFolder = await write(connection, 'Other note', 'x', {
      type: 'decision',
      path: 'projects/kioku/other',
      tags: ['m2'],
    })
    const noTag = await write(connection, 'Spike without tag', 'x', { type: 'decision', path: 'projects/kioku/spikes/sync' })
    const otherType = await write(connection, 'Spike fact', 'x', {
      path: 'projects/kioku/spikes/fact',
      tags: ['m2'],
    })
    for (const note of [match, otherFolder, noTag, otherType])
      await indexVectors(note, ['vector filters'])
    const result = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'vector filters' },
      ],
      filters: {
        type: 'decision',
        status: ['active', 'superseded'],
        path_prefix: 'projects/kioku/spi',
        tags: ['m2'],
      },
    })
    expect(ids(result)).toEqual([match.id])
  })

  it('matches a long path_prefix on the full path', async () => {
    const connection = await writer()
    const folder = `${'深'.repeat(30)}/`
    const inside = await write(connection, 'Deep note', 'x', { path: `${folder}deep` })
    const sibling = await write(connection, 'Sibling note', 'x', { path: `${'深'.repeat(29)}浅/deep` })
    for (const note of [inside, sibling])
      await indexVectors(note, ['deep folder'])
    const result = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'deep folder' },
      ],
      filters: { path_prefix: folder },
    })
    expect(ids(result)).toEqual([inside.id])
  })

  it('keeps the best chunk of each note and drops chunks under the cosine floor', async () => {
    const connection = await writer()
    const body = `## Other part\n\n${FILLER}\n\n## Best part\n\nMore words.`
    const close = await write(connection, 'Close note', body)
    const far = await write(connection, 'Far note', 'x')
    await storeVectors(close.id, [
      vectorOf(0, 1),
      vectorOf(0.9, Math.sqrt(0.19)),
    ], chunkBody(body).map(chunk => chunk.text))
    await storeVectors(far.id, [
      vectorOf(0.3, Math.sqrt(0.91)),
    ])
    const result = await withAi({
      run: async () => ({
        data: [
          vectorOf(1),
        ],
      }),
    }, () =>
      tool(connection, 'memory_search', {
        searches: [
          { type: 'vec', query: 'anything' },
        ],
      }))
    expect(result.structuredContent.results).toEqual([
      expect.objectContaining({
        id: close.id,
        line: 5,
        snippet: ['## Best part'],
      }),
    ])
  })

  it('shows a superseded note only when filters.status asks for it', async () => {
    const connection = await writer()
    const old = await write(connection, 'Primary store is D1', 'D1.', { topic_key: 'kioku/store' })
    const current = await write(connection, 'Primary store is a Durable Object', 'DO.', { topic_key: 'kioku/store', supersede_topic: true })
    await indexVectors(current, ['where notes live'])
    await indexVectors(old, ['where notes live'])
    const active = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'where notes live' },
      ],
    })
    expect(ids(active)).toEqual([current.id])
    const history = await tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'where notes live' },
      ],
      filters: {
        status: ['active', 'superseded'],
      },
    })
    expect(ids(history).sort()).toEqual([old.id, current.id].sort())
  })
})

describe('memory_context topic', () => {
  it('finds topic notes by meaning', async () => {
    const connection = await writer()
    const note = await write(connection, 'Publishing a new version', 'Bump, tag, push.')
    await runInDurableObject(vaultStub(env), async (_instance, state) => {
      state.storage.sql.exec(`UPDATE notes SET updated_at = '2020-01-01T00:00:00.000Z'`)
    })
    await indexVectors(note, ['release process'])
    const keyword = await withAi(failingAi, () => tool(connection, 'memory_context', { topic: 'release process', timeframe: '1h' }))
    expect(keyword.structuredContent.related).toEqual([])
    const hybrid = await tool(connection, 'memory_context', { topic: 'release process', timeframe: '1h' })
    expect(hybrid.structuredContent.related.map((item: { id: string }) => item.id)).toEqual([note.id])
  })
  it('embeds the topic once', async () => {
    const connection = await writer()
    const { ai, calls } = recordingAi()
    const result = await withAi(ai, () => tool(connection, 'memory_context', { topic: 'release process' }))
    expect(result.isError, text(result)).toBeFalsy()
    expect(calls).toEqual([
      ['release process'],
    ])
  })
})

describe('with the real indexer', () => {
  it('finds a note by its chunk with a vec item after the Queue job ran', async () => {
    const connection = await writer()
    const note = await write(connection, 'Kioku storage', '## Storage\n\nThe vault Durable Object keeps notes in SQLite.')
    const search = () => tool(connection, 'memory_search', {
      searches: [
        { type: 'vec', query: 'Kioku storage' },
      ],
    })
    const before = await search()
    expect(ids(before)).toEqual([])
    expect(before.structuredContent.notice).toBe('1 note has no vectors yet, so search by meaning can miss it.')
    await drain(connection)
    const after = await search()
    expect(after.structuredContent.notice).toBeUndefined()
    expect(after.structuredContent.results).toEqual([
      expect.objectContaining({
        id: note.id,
        line: 1,
        snippet: ['## Storage'],
      }),
    ])
  })
})

describe('memory_write dedup by meaning', () => {
  it('returns similar_meaning candidates that keyword dedup misses and writes nothing', async () => {
    const connection = await writer()
    const body = '明日は晴れ。最高気温は20度。'
    const first = await write(connection, '東京の天気', body)
    await drain(connection)
    const again = await tool(connection, 'memory_write', { title: '東京の天気予報', body, type: 'fact' })
    expect(again.structuredContent.status).toBe('duplicates')
    expect(again.structuredContent.duplicates).toEqual([
      expect.objectContaining({ id: first.id, reason: 'similar_meaning' }),
    ])
    expect(again.structuredContent.duplicates[0].score).toBeGreaterThanOrEqual(SIMILAR_MEANING_MIN)
    expect((await tool(connection, 'memory_list', {})).structuredContent.items).toHaveLength(1)
  })

  it('says that only keyword dedup ran when no note has vectors yet', async () => {
    const connection = await writer()
    const result = await tool(connection, 'memory_write', { title: 'Office hours', body: 'Ten to six.', type: 'fact' })
    expect(result.structuredContent.status).toBe('created')
    expect(result.structuredContent.message).toContain('No note has vectors yet, so only the keyword duplicate check ran.')
    await drain(connection)
    const next = await tool(connection, 'memory_write', { title: 'Lunch break', body: 'Noon to one.', type: 'fact' })
    expect(next.structuredContent.message).not.toContain('duplicate check')
  })

  it('still writes when the embedding fails, and says that only keyword dedup ran', async () => {
    const connection = await writer()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await withAi(failingAi, () => tool(connection, 'memory_write', { title: 'Office hours', body: 'Ten to six.', type: 'fact' }))
    error.mockRestore()
    expect(result.structuredContent.status).toBe('created')
    expect(result.structuredContent.message).toContain('only the keyword duplicate check ran')
  })
})

describe('vault write with a meaning vector', () => {
  it('returns an active note at or above SIMILAR_MEANING_MIN as similar_meaning and writes nothing, lists a note in the hint band as nearby_meaning, and ignores weaker or inactive ones', async () => {
    const vault = openVault()
    await holdJobs(vault)
    const strong = await created(vault, note('Alpha', 'a'))
    const nearby = await created(vault, note('Beta', 'b'))
    const weak = await created(vault, note('Epsilon', 'e'))
    const archived = await created(vault, note('Gamma', 'c'))
    await storeVectors(strong.id, [
      vectorOf(0.8, 0.6),
    ])
    await storeVectors(nearby.id, [
      vectorOf(0.72, Math.sqrt(1 - 0.72 ** 2)),
    ])
    await storeVectors(weak.id, [
      vectorOf(0.65, Math.sqrt(1 - 0.65 ** 2)),
    ])
    await storeVectors(archived.id, [
      vectorOf(1),
    ])
    await vault.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'old',
    })
    const result = await vault.write(actor, {
      title: 'Delta',
      body: 'd',
      type: 'fact',
      source: {},
      vector: vectorOf(1),
    })
    expect(SIMILAR_MEANING_MIN).toBeGreaterThan(0.72)
    expect(SIMILAR_MEANING_MIN).toBeLessThanOrEqual(0.8)
    expect(SIMILAR_MEANING_HINT_MIN).toBeGreaterThan(0.65)
    expect(SIMILAR_MEANING_HINT_MIN).toBeLessThanOrEqual(0.72)
    expect(result).toEqual({
      status: 'duplicates',
      meaning_checked: true,
      duplicates: [
        expect.objectContaining({ id: strong.id, reason: 'similar_meaning', score: 0.8 }),
        expect.objectContaining({ id: nearby.id, reason: 'nearby_meaning', score: 0.72 }),
      ],
    })
  })

  it('writes a note whose nearest note is in the hint band, and lists that note as nearby_meaning', async () => {
    const vault = openVault()
    await holdJobs(vault)
    const nearby = await created(vault, note('Beta', 'b'))
    await storeVectors(nearby.id, [
      vectorOf(0.72, Math.sqrt(1 - 0.72 ** 2)),
    ])
    const result = await vault.write(actor, {
      title: 'Delta',
      body: 'd',
      type: 'fact',
      source: {},
      vector: vectorOf(1),
    })
    expect(result).toMatchObject({
      status: 'created',
      duplicates: [
        expect.objectContaining({ id: nearby.id, reason: 'nearby_meaning', score: 0.72 }),
      ],
    })
  })

  it('keeps a keyword duplicate that blocks the write when the same note is also in the hint band', async () => {
    const vault = openVault()
    await holdJobs(vault)
    const similar = await created(vault, note('Office hours', 'Ten to six.'))
    await storeVectors(similar.id, [
      vectorOf(0.72, Math.sqrt(1 - 0.72 ** 2)),
    ])
    const result = await vault.write(actor, {
      title: 'Office hours weekly',
      body: 'd',
      type: 'fact',
      source: {},
      vector: vectorOf(1),
    })
    expect(result).toEqual({
      status: 'duplicates',
      meaning_checked: true,
      duplicates: [
        expect.objectContaining({ id: similar.id, reason: 'similar_title', score: 0.63 }),
      ],
    })
  })

  it('rejects a vector that does not have 1,024 numbers', async () => {
    const vault = openVault()
    expect(await rejection(vault.write(actor, {
      title: 'Delta',
      body: 'd',
      type: 'fact',
      source: {},
      vector: [1, 2],
    }))).toMatch(/1024/u)
  })
})
