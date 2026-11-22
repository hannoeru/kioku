import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'

export const MODEL = '@cf/baai/bge-m3'
export const DIMENSIONS = 1024
export const RERANK_MODEL = '@cf/baai/bge-reranker-base'

const cacheSchema = z.object({
  model: z.literal(MODEL),
  dimensions: z.literal(DIMENSIONS),
  vectors: z.record(z.string().regex(/^[0-9a-f]{64}$/), z.string()),
})

export type EmbeddingCache = z.infer<typeof cacheSchema>

export function textKey(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function encodeVector(vector: number[]): string {
  if (vector.length !== DIMENSIONS)
    throw new Error(`expected ${DIMENSIONS} dimensions, got ${vector.length}`)
  const view = new DataView(new ArrayBuffer(vector.length * 4))
  vector.forEach((value, index) => view.setFloat32(index * 4, value, true))
  return Buffer.from(view.buffer).toString('base64')
}

export function decodeVector(base64: string): number[] {
  const bytes = Buffer.from(base64, 'base64')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: bytes.byteLength / 4 }, (_, index) => view.getFloat32(index * 4, true))
}

export async function readCache(path: string): Promise<EmbeddingCache> {
  return cacheSchema.parse(JSON.parse(await readFile(path, 'utf8')))
}

export async function writeCache(path: string, cache: EmbeddingCache): Promise<void> {
  const vectors = Object.fromEntries(Object.entries(cache.vectors).sort(([a], [b]) => a.localeCompare(b)))
  await writeFile(path, `${JSON.stringify({ ...cache, vectors }, null, 2)}\n`)
}

export function keepOnly(cache: EmbeddingCache, keys: Iterable<string>): EmbeddingCache {
  const vectors: Record<string, string> = {}
  for (const key of keys) {
    const vector = cache.vectors[key]
    if (vector !== undefined)
      vectors[key] = vector
  }
  return { ...cache, vectors }
}

const rerankCacheSchema = z.object({
  model: z.literal(RERANK_MODEL),
  scores: z.record(z.string().regex(/^[0-9a-f]{64}$/), z.number()),
})

export type RerankCache = z.infer<typeof rerankCacheSchema>

export function pairKey(query: string, text: string): string {
  return textKey(JSON.stringify([query, text]))
}

export async function readRerankCache(path: string): Promise<RerankCache> {
  return rerankCacheSchema.parse(JSON.parse(await readFile(path, 'utf8')))
}

export async function writeRerankCache(path: string, cache: RerankCache, used: Iterable<string>): Promise<void> {
  const scores: Record<string, number> = {}
  for (const key of [...used].sort()) {
    const score = cache.scores[key]
    if (score !== undefined)
      scores[key] = score
  }
  await writeFile(path, `${JSON.stringify({ ...cache, scores }, null, 2)}\n`)
}
