import type { Connection } from './fixtures/mcp'
import { createMessageBatch, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { handleIndexBatch, indexerDeps } from '../src/indexer/consumer'
import { SEMANTIC_TIMEOUT_MS } from '../src/search/semantic'
import { SIMILAR_MEANING_MIN } from '../src/vault/store'
import { vaultStub } from '../src/vault/stub'
import { patConnection, text, tool } from './fixtures/mcp'
import { indexVectors, storeVectors, vectorOf, withAi } from './fixtures/semantic'
import { actor, created, holdJobs, note, openVault, rejection, testVaultName } from './fixtures/vault'

const writer = () => patConnection(['memory:write'])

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

async function releaseNotes(connection: Connection) {
  const vault = connection.vaults[0]!
  const both = await write(connection, 'Release steps for the CLI', 'Tag, build, publish.')
  const keywordOnly = await write(connection, 'Where the docs live', 'The release steps live in RELEASING.md.')
  const vectorOnly = await write(connection, 'Publishing a new version', 'Old first line.\nMore text.')
  await indexVectors(vault, both, ['Release steps for the CLI\nTag, build, publish.'])
  await indexVectors(vault, vectorOnly, ['release steps'], ['Bump the version, tag it and push the tag.\nThen write the notes.'])
  return { both, keywordOnly, vectorOnly }
}

describe('memory_search modes', () => {
  it('fuses keyword and vector hits in auto mode: both lists first, then the top vector-only hit, then keyword only', async () => {
    const connection = await writer()
    const { both, keywordOnly, vectorOnly } = await releaseNotes(connection)
    const result = await tool(connection, 'memory_search', { query: 'release steps' })
    expect(result.structuredContent.mode_used).toBe('hybrid')
    expect(result.structuredContent.notice).toBeUndefined()
    // both: rank 1 in the two BM25 lists (weight 1) and rank 2 in the vector list (weight 4), with k = 5.
    // vectorOnly: rank 1 in the vector list only, 4/6, beats keywordOnly: rank 2 in the two BM25 lists, 2/7.
    expect(ids(result)).toEqual([both.id, vectorOnly.id, keywordOnly.id])
    expect(text(result)).toContain('(hybrid search)')
  })

  it('takes the snippet of a vector-only hit from its best chunk', async () => {
    const connection = await writer()
    const { vectorOnly, keywordOnly } = await releaseNotes(connection)
    const result = await tool(connection, 'memory_search', { query: 'release steps' })
    const byId = new Map<string, { snippet: string[] }>(result.structuredContent.results.map((hit: { id: string }) => [hit.id, hit]))
    expect(byId.get(vectorOnly.id)!.snippet).toEqual(['Bump the version, tag it and push the tag.'])
    expect(byId.get(keywordOnly.id)!.snippet).toEqual(['The release steps live in RELEASING.md.'])
  })

  it('uses the body when the best chunk of a vector-only hit has no text', async () => {
    const connection = await writer()
    const vault = connection.vaults[0]!
    const note = await write(connection, 'Publishing a new version', 'First body line.')
    await indexVectors(vault, note, ['release steps'], [''])
    const result = await tool(connection, 'memory_search', { query: 'release steps', mode: 'semantic' })
    expect(result.structuredContent.results[0]).toMatchObject({
      id: note.id,
      snippet: ['First body line.'],
    })
  })

  it('returns vector hits only in semantic mode, in vector order', async () => {
    const connection = await writer()
    const { both, vectorOnly } = await releaseNotes(connection)
    const result = await tool(connection, 'memory_search', { query: 'release steps', mode: 'semantic' })
    expect(result.structuredContent.mode_used).toBe('semantic')
    expect(ids(result)).toEqual([vectorOnly.id, both.id])
  })

  it('never calls Workers AI in keyword mode', async () => {
    const connection = await writer()
    const { both, keywordOnly } = await releaseNotes(connection)
    let calls = 0
    const count = () => {
      calls++
      throw new Error('keyword mode must not call this binding')
    }
    const result = await withAi({ run: count }, () =>
      tool(connection, 'memory_search', { query: 'release steps', mode: 'keyword' }))
    expect(result.structuredContent).toMatchObject({ mode_used: 'keyword' })
    expect(result.structuredContent.notice).toBeUndefined()
    expect(ids(result)).toEqual([both.id, keywordOnly.id])
    expect(calls).toBe(0)
  })

  it('falls back to keyword search with a notice when the AI binding throws', async () => {
    const connection = await writer()
    const { both, keywordOnly } = await releaseNotes(connection)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const mode of ['auto', 'semantic']) {
      const result = await withAi(failingAi, () => tool(connection, 'memory_search', { query: 'release steps', mode }))
      expect(result.isError).toBeUndefined()
      expect(result.structuredContent.mode_used).toBe('keyword')
      expect(result.structuredContent.notice).toBe('Semantic search failed (AI is down), so this used keyword search.')
      expect(ids(result)).toEqual([both.id, keywordOnly.id])
    }
    expect(error).toHaveBeenCalledWith('semantic search failed; using keyword only', expect.anything())
    error.mockRestore()
  })

  it('falls back to keyword search when Workers AI does not answer in time', async () => {
    const connection = await writer()
    const { both } = await releaseNotes(connection)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const started = Date.now()
    const result = await withAi({
      run: () => new Promise(() => {}),
    }, () =>
      tool(connection, 'memory_search', { query: 'release steps' }))
    error.mockRestore()
    expect(Date.now() - started).toBeLessThan(SEMANTIC_TIMEOUT_MS + 1000)
    expect(result.structuredContent.mode_used).toBe('keyword')
    expect(result.structuredContent.notice).toContain(`more than ${SEMANTIC_TIMEOUT_MS} ms`)
    expect(ids(result)[0]).toBe(both.id)
  })
})

describe('memory_search filters', () => {
  it('scores only the chunks of notes that pass type, status, path and tags filters', async () => {
    const connection = await writer()
    const vault = connection.vaults[0]!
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
      await indexVectors(vault, note, ['vector filters'])
    const result = await tool(connection, 'memory_search', {
      query: 'vector filters',
      mode: 'semantic',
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
    const vault = connection.vaults[0]!
    const folder = `${'深'.repeat(30)}/`
    const inside = await write(connection, 'Deep note', 'x', { path: `${folder}deep` })
    const sibling = await write(connection, 'Sibling note', 'x', { path: `${'深'.repeat(29)}浅/deep` })
    for (const note of [inside, sibling])
      await indexVectors(vault, note, ['deep folder'])
    const result = await tool(connection, 'memory_search', {
      query: 'deep folder',
      mode: 'semantic',
      filters: { path_prefix: folder },
    })
    expect(ids(result)).toEqual([inside.id])
  })

  it('keeps the best chunk of each note and drops chunks under the cosine floor', async () => {
    const connection = await writer()
    const vault = connection.vaults[0]!
    const close = await write(connection, 'Close note', 'x')
    const far = await write(connection, 'Far note', 'x')
    await storeVectors(vault, close.id, [
      vectorOf(0, 1),
      vectorOf(0.9, Math.sqrt(0.19)),
    ], ['other part', 'best part'])
    await storeVectors(vault, far.id, [
      vectorOf(0.3, Math.sqrt(0.91)),
    ])
    const result = await withAi({
      run: async () => ({
        data: [
          vectorOf(1),
        ],
      }),
    }, () =>
      tool(connection, 'memory_search', { query: 'anything', mode: 'semantic' }))
    expect(result.structuredContent.results).toEqual([
      expect.objectContaining({
        id: close.id,
        snippet: ['best part'],
      }),
    ])
  })

  it('shows a superseded note only when filters.status asks for it', async () => {
    const connection = await writer()
    const vault = connection.vaults[0]!
    const old = await write(connection, 'Primary store is D1', 'D1.', { topic_key: 'kioku/store' })
    const current = await write(connection, 'Primary store is a Durable Object', 'DO.', { topic_key: 'kioku/store', supersede_topic: true })
    await indexVectors(vault, current, ['where notes live'])
    await indexVectors(vault, old, ['where notes live'])
    const active = await tool(connection, 'memory_search', { query: 'where notes live', mode: 'semantic' })
    expect(ids(active)).toEqual([current.id])
    const history = await tool(connection, 'memory_search', {
      query: 'where notes live',
      mode: 'semantic',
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
    const vault = connection.vaults[0]!
    const note = await write(connection, 'Publishing a new version', 'Bump, tag, push.')
    await runInDurableObject(vaultStub(env, vault), async (_instance, state) => {
      state.storage.sql.exec(`UPDATE notes SET updated_at = '2020-01-01T00:00:00.000Z'`)
    })
    await indexVectors(vault, note, ['release process'])
    const keyword = await withAi(failingAi, () => tool(connection, 'memory_context', { topic: 'release process', timeframe: '1h' }))
    expect(keyword.structuredContent.related).toEqual([])
    const hybrid = await tool(connection, 'memory_context', { topic: 'release process', timeframe: '1h' })
    expect(hybrid.structuredContent.related.map((item: { id: string }) => item.id)).toEqual([note.id])
  })
})

async function indexed(connection: Connection) {
  const jobs = await holdJobs(vaultStub(env, connection.vaults[0]!))
  return async () => {
    const batch = createMessageBatch('kioku-index', jobs.splice(0).map((body, i) => ({
      id: `m${i}`,
      timestamp: new Date(),
      attempts: 1,
      body,
    })))
    await handleIndexBatch(batch, indexerDeps(env))
  }
}

describe('with the real indexer', () => {
  it('finds a note by its chunk in semantic mode after the Queue job ran', async () => {
    const connection = await writer()
    const drain = await indexed(connection)
    const note = await write(connection, 'Kioku storage', '## Storage\n\nThe vault Durable Object keeps notes in SQLite.')
    const before = await tool(connection, 'memory_search', { query: 'Kioku storage', mode: 'semantic' })
    expect(ids(before)).toEqual([])
    await drain()
    const after = await tool(connection, 'memory_search', { query: 'Kioku storage', mode: 'semantic' })
    expect(after.structuredContent.results).toEqual([
      expect.objectContaining({
        id: note.id,
        snippet: ['## Storage'],
      }),
    ])
  })
})

describe('memory_write dedup by meaning', () => {
  it('returns similar_meaning candidates that keyword dedup misses and writes nothing', async () => {
    const connection = await writer()
    const drain = await indexed(connection)
    const body = '明日は晴れ。最高気温は20度。'
    const first = await write(connection, '東京の天気', body)
    await drain()
    const again = await tool(connection, 'memory_write', { title: '東京の天気予報', body, type: 'fact' })
    expect(again.structuredContent.status).toBe('duplicates')
    expect(again.structuredContent.duplicates).toEqual([
      expect.objectContaining({ id: first.id, reason: 'similar_meaning' }),
    ])
    expect(again.structuredContent.duplicates[0].score).toBeGreaterThanOrEqual(SIMILAR_MEANING_MIN)
    expect((await tool(connection, 'memory_list', {})).structuredContent.items).toHaveLength(1)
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
  it('lists an active note whose chunk scores at or above the threshold, and ignores weaker or inactive ones', async () => {
    const name = testVaultName()
    const vault = openVault(name)
    const strong = await created(vault, note('Alpha', 'a'))
    const weak = await created(vault, note('Beta', 'b'))
    const archived = await created(vault, note('Gamma', 'c'))
    await storeVectors(name, strong.id, [
      vectorOf(0.8, 0.6),
    ])
    await storeVectors(name, weak.id, [
      vectorOf(0.7, Math.sqrt(0.51)),
    ])
    await storeVectors(name, archived.id, [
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
    expect(SIMILAR_MEANING_MIN).toBeGreaterThan(0.7)
    expect(SIMILAR_MEANING_MIN).toBeLessThanOrEqual(0.8)
    expect(result).toEqual({
      status: 'duplicates',
      duplicates: [
        expect.objectContaining({ id: strong.id, reason: 'similar_meaning', score: 0.8 }),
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
