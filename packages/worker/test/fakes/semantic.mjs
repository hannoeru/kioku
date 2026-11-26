import { WorkerEntrypoint } from 'cloudflare:workers'

const DIMENSIONS = 1024

function features(text) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const out = normalized.match(/[\p{L}\p{N}]+/gu) ?? []
  const chars = [
    ...normalized.replace(/\s+/gu, ' '),
  ]
  for (let i = 0; i + 3 <= chars.length; i++)
    out.push(chars.slice(i, i + 3).join(''))
  return out
}

function hash(feature) {
  let h = 2166136261
  for (const unit of feature) {
    h ^= unit.codePointAt(0)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function fakeEmbedding(text) {
  const vector = Array.from({ length: DIMENSIONS }).fill(0)
  for (const feature of features(text)) {
    const h = hash(feature)
    vector[h % DIMENSIONS] += (h & 1) === 0
      ? 1
      : -1
  }
  const norm = Math.hypot(...vector) || 1
  return vector.map(value => value / norm)
}

export async function textKey(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [
    ...new Uint8Array(digest),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export function decodeVector(base64) {
  const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
  const view = new DataView(bytes.buffer)
  return Array.from({ length: bytes.length / 4 }, (_, index) => view.getFloat32(index * 4, true))
}

let cache = null

async function cachedEmbedding(text) {
  const key = await textKey(text)
  cache.used.add(key)
  const stored = cache.vectors[key]
  if (stored !== undefined)
    return decodeVector(stored)
  cache.missing.add(text)
  return fakeEmbedding(text)
}

export class FakeAi extends WorkerEntrypoint {
  async run(model, input) {
    if (model !== '@cf/baai/bge-m3')
      throw new Error(`fake AI does not know ${model}`)
    const texts = Array.isArray(input.text)
      ? input.text
      : [input.text]
    return {
      shape: [texts.length, DIMENSIONS],
      data: cache
        ? await Promise.all(texts.map(cachedEmbedding))
        : texts.map(fakeEmbedding),
      pooling: 'cls',
    }
  }

  async useEmbeddingCache(vectors) {
    cache = {
      vectors,
      used: new Set(),
      missing: new Set(),
    }
  }

  async embeddingCacheReport() {
    if (!cache)
      throw new Error('no embedding cache is loaded')
    return {
      used: [...cache.used].sort(),
      missing: [...cache.missing],
    }
  }
}

export default {
  fetch: () => new Response('fake semantic services'),
}
