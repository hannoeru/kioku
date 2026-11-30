import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { EMBEDDING_DIMENSIONS, embedTexts } from '../src/semantic/embed'
import { unitVector, vectorBlob } from '../src/semantic/vectors'
import { vectorOf } from './fixtures/semantic'

describe('semantic test services', () => {
  it('embeds through the AI binding with bge-m3 dimensions, one vector per text', async () => {
    const vectors = await embedTexts(env.AI, ['東京の天気', 'Tokyo weather'])
    expect(vectors).toHaveLength(2)
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS)
  })
})

describe('chunk vectors', () => {
  it('stores a vector as 1,024 little-endian float32 values of unit length', () => {
    const blob = vectorBlob(vectorOf(3, 4))
    expect(blob.byteLength).toBe(4096)
    const view = new DataView(blob)
    expect(view.getFloat32(0, true)).toBeCloseTo(0.6, 6)
    expect(view.getFloat32(4, true)).toBeCloseTo(0.8, 6)
    expect(view.getFloat32(8, true)).toBe(0)
  })

  it('refuses a vector with another number of dimensions', () => {
    expect(() => unitVector([1, 2, 3])).toThrow('a vector has 1024 values, not 3')
  })
})
