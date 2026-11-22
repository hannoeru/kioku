import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { EMBEDDING_DIMENSIONS, embedTexts } from '../src/semantic/embed'
import { pathPrefix, prefixRange, vectorId } from '../src/semantic/vectors'

describe('semantic test services', () => {
  it('embeds through the AI binding with bge-m3 dimensions, one vector per text', async () => {
    const vectors = await embedTexts(env.AI, ['東京の天気', 'Tokyo weather'])
    expect(vectors).toHaveLength(2)
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS)
  })

  it('queries the Vectorize binding within one namespace and metadata filter', async () => {
    const [a, b] = await embedTexts(env.AI, ['Durable Object per vault', 'Durable Object per vault, serialized writes'])
    await env.VECTORIZE.upsert([
      {
        id: vectorId('personal', 'A', 0),
        values: a!,
        namespace: 'personal',
        metadata: { status: 'active', path_prefix: 'projects/kioku/' },
      },
      {
        id: vectorId('work', 'B', 0),
        values: b!,
        namespace: 'work',
        metadata: { status: 'active', path_prefix: 'projects/kioku/' },
      },
      {
        id: vectorId('personal', 'C', 0),
        values: b!,
        namespace: 'personal',
        metadata: { status: 'archived', path_prefix: 'notes/' },
      },
    ])
    const result = await env.VECTORIZE.query(a!, {
      namespace: 'personal',
      topK: 5,
      filter: {
        status: 'active',
        path_prefix: prefixRange('projects/'),
      },
    })
    expect(result.matches.map(match => match.id)).toEqual(['personal:A:0'])
  })

  it('derives the metadata path prefix from the folder of a note path', () => {
    expect(pathPrefix('projects/kioku/decision')).toBe('projects/kioku/')
    expect(pathPrefix('decision')).toBe('')
  })
})
