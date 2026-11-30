import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { EMBEDDING_DIMENSIONS, embedTexts } from '../../src/semantic/embed'

interface EmbeddingCache {
  useEmbeddingCache: (vectors: Record<string, string>) => Promise<void>
  embeddingCacheReport: () => Promise<{ used: string[], missing: string[] }>
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [
    ...new Uint8Array(digest),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function float32Base64(vector: number[]): string {
  const view = new DataView(new ArrayBuffer(vector.length * 4))
  vector.forEach((value, index) => view.setFloat32(index * 4, value, true))
  return btoa(String.fromCharCode(...new Uint8Array(view.buffer)))
}

it('returns the cached vector for a known text and reports an unknown text as missing', async () => {
  const ai = env.AI as unknown as EmbeddingCache
  const cached = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) => Math.fround(index / EMBEDDING_DIMENSIONS))
  await ai.useEmbeddingCache({
    [await sha256('記憶')]: float32Base64(cached),
  })

  const [known, unknown] = await embedTexts(env.AI, ['記憶', 'not cached'])

  expect(known).toEqual(cached)
  expect(unknown).toHaveLength(EMBEDDING_DIMENSIONS)
  expect(await ai.embeddingCacheReport()).toEqual({
    used: [await sha256('記憶'), await sha256('not cached')].sort(),
    missing: ['not cached'],
  })
})
