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
let rerankCache = null

export function pairKey(query, text) {
  return textKey(JSON.stringify([query, text]))
}

function fakeRelevance(query, text) {
  const wanted = new Set(features(query))
  if (wanted.size === 0)
    return 0
  const found = new Set(features(text))
  return [...wanted].filter(feature => found.has(feature)).length / wanted.size
}

async function relevance(query, text) {
  if (!rerankCache)
    return fakeRelevance(query, text)
  const key = await pairKey(query, text)
  rerankCache.used.add(key)
  const stored = rerankCache.scores[key]
  if (stored !== undefined)
    return stored
  rerankCache.missing.push([query, text])
  return fakeRelevance(query, text)
}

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
    if (model === '@cf/baai/bge-reranker-base') {
      const scores = await Promise.all(input.contexts.map(context => relevance(input.query, context.text)))
      return {
        response: scores
          .map((score, id) => ({ id, score }))
          .sort((a, b) => b.score - a.score)
          .slice(0, input.top_k ?? scores.length),
      }
    }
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

  async useRerankCache(scores) {
    rerankCache = {
      scores,
      used: new Set(),
      missing: [],
    }
  }

  async rerankCacheReport() {
    if (!rerankCache)
      throw new Error('no rerank cache is loaded')
    return {
      used: [...rerankCache.used].sort(),
      missing: rerankCache.missing,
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

const vectors = new Map()
let mutation = 0

function matches(metadata, filter = {}) {
  return Object.entries(filter).every(([key, condition]) => {
    const value = metadata?.[key]
    if (condition === null || typeof condition !== 'object')
      return value === condition
    return Object.entries(condition).every(([op, expected]) => {
      switch (op) {
        case '$eq': return value === expected
        case '$ne': return value !== expected
        case '$in': return expected.includes(value)
        case '$nin': return !expected.includes(value)
        case '$lt': return value < expected
        case '$lte': return value <= expected
        case '$gt': return value > expected
        case '$gte': return value >= expected
        default: throw new Error(`fake Vectorize does not support ${op}`)
      }
    })
  })
}

function cosine(a, b) {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return dot / (Math.sqrt(na * nb) || 1)
}

function stored(vector) {
  if (vector.values.length !== DIMENSIONS)
    throw new Error(`fake Vectorize expects ${DIMENSIONS} dimensions, got ${vector.values.length}`)
  return {
    id: vector.id,
    values: [...vector.values],
    namespace: vector.namespace,
    metadata: vector.metadata ?? {},
  }
}

export class FakeVectorize extends WorkerEntrypoint {
  async upsert(list) {
    for (const vector of list)
      vectors.set(vector.id, stored(vector))
    return {
      mutationId: String(++mutation),
    }
  }

  async insert(list) {
    for (const vector of list) {
      if (!vectors.has(vector.id))
        vectors.set(vector.id, stored(vector))
    }
    return {
      mutationId: String(++mutation),
    }
  }

  async deleteByIds(ids) {
    for (const id of ids)
      vectors.delete(id)
    return {
      mutationId: String(++mutation),
    }
  }

  async getByIds(ids) {
    return ids.filter(id => vectors.has(id)).map(id => vectors.get(id))
  }

  async query(values, options = {}) {
    const topK = options.topK ?? 5
    const found = [
      ...vectors.values(),
    ]
      .filter(vector => options.namespace === undefined || vector.namespace === options.namespace)
      .filter(vector => matches(vector.metadata, options.filter))
      .map(vector => ({
        vector,
        score: cosine(values, vector.values),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
    return {
      count: found.length,
      matches: found.map(({ vector, score }) => ({
        id: vector.id,
        score,
        namespace: vector.namespace,
        ...(options.returnMetadata && options.returnMetadata !== 'none' && { metadata: vector.metadata }),
        ...(options.returnValues && { values: vector.values }),
      })),
    }
  }

  async describe() {
    return {
      vectorCount: vectors.size,
      dimensions: DIMENSIONS,
      processedUpToMutation: String(mutation),
    }
  }

  async resetForTests() {
    vectors.clear()
  }
}

export default {
  fetch: () => new Response('fake semantic services'),
}
