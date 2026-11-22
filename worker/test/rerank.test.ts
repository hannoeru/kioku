import type { Connection } from './fixtures/mcp'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RANKING } from '../src/search/fuse'
import { relevanceScores, RERANK_MODEL } from '../src/search/rerank'
import { patConnection, tool } from './fixtures/mcp'
import { indexVectors, withBindings } from './fixtures/semantic'

interface Written { id: string, path: string }

const realAi = env.AI

async function write(connection: Connection, title: string, body: string): Promise<Written> {
  const result = await tool(connection, 'memory_write', {
    title,
    body,
    type: 'fact',
    on_duplicate: 'create',
  })
  return result.structuredContent as Written
}

async function threeNotes(connection: Connection): Promise<Written[]> {
  const vault = connection.vaults[0]!
  const notes = [
    await write(connection, 'Release steps for the CLI', 'Tag, build, publish.'),
    await write(connection, 'Where the docs live', 'The release steps live in RELEASING.md.'),
    await write(connection, 'Publishing a new version', 'Bump the version and push the tag.'),
  ]
  for (const note of notes)
    await indexVectors(vault, note, ['release steps'])
  return notes
}

function ids(result: { structuredContent?: any }): string[] {
  return result.structuredContent.results.map((hit: { id: string }) => hit.id)
}

interface RerankCall { query: string, contexts: { text: string }[], top_k: number }

function rerankingAi(score: (text: string) => number): { binding: Pick<Ai, 'run'>, calls: RerankCall[] } {
  const calls: RerankCall[] = []
  return {
    calls,
    binding: {
      run: (async (model: string, input: RerankCall) => {
        if (model !== RERANK_MODEL)
          return realAi.run(model as '@cf/baai/bge-m3', input as never)
        calls.push(input)
        return {
          response: input.contexts.map((context, id) => ({
            id,
            score: score(context.text),
          })).reverse(),
        }
      }) as Ai['run'],
    },
  }
}

afterEach(() => {
  RANKING.rerank.enabled = false
})

describe('rerank', () => {
  it('is off by default, so hybrid search makes no reranker call', async () => {
    const connection = await patConnection(['memory:write'])
    await threeNotes(connection)
    const ai = rerankingAi(() => 1)
    const result = await withBindings({ AI: ai.binding }, () => tool(connection, 'memory_search', { query: 'release steps' }))
    expect(result.structuredContent.mode_used).toBe('hybrid')
    expect(ai.calls).toEqual([])
  })

  it('orders the fused top N by the blend of the fused score and the reranker score, and sends title and snippet', async () => {
    const connection = await patConnection(['memory:write'])
    const notes = await threeNotes(connection)
    const fused = ids(await tool(connection, 'memory_search', { query: 'release steps', limit: 2 }))
    expect(fused).not.toContain(notes[2]!.id)

    RANKING.rerank.enabled = true
    const ai = rerankingAi(text => text.startsWith('Publishing a new version')
      ? 1
      : 0)
    const result = await withBindings({ AI: ai.binding }, () => tool(connection, 'memory_search', { query: 'release steps', limit: 2 }))

    expect(ai.calls).toHaveLength(1)
    expect(ai.calls[0]!.query).toBe('release steps')
    expect(ai.calls[0]!.contexts).toHaveLength(3)
    expect(ai.calls[0]!.contexts).toContainEqual({ text: 'Publishing a new version\nBump the version and push the tag.' })
    expect(ids(result)).toEqual([notes[2]!.id, fused[0]])
  })

  it('keeps the fused order when the reranker fails', async () => {
    const connection = await patConnection(['memory:write'])
    await threeNotes(connection)
    const fused = ids(await tool(connection, 'memory_search', { query: 'release steps' }))

    RANKING.rerank.enabled = true
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await withBindings({
      AI: {
        run: (model: string, input: unknown) => model === RERANK_MODEL
          ? Promise.reject(new Error('reranker is down'))
          : realAi.run(model as '@cf/baai/bge-m3', input as never),
      },
    }, () => tool(connection, 'memory_search', { query: 'release steps' }))

    expect(result.structuredContent.mode_used).toBe('hybrid')
    expect(ids(result)).toEqual(fused)
    expect(error).toHaveBeenCalledWith('rerank failed; using the fused order', expect.anything())
    error.mockRestore()
  })

  it('rejects a reranker response that leaves out a text', async () => {
    const ai = {
      run: async () => ({
        response: [
          { id: 0, score: 0.9 },
        ],
      }),
    } as unknown as Ai
    await expect(relevanceScores(ai, 'q', ['a', 'b'])).rejects.toThrow(`${RERANK_MODEL} returned 1 scores for 2 texts`)
  })
})
