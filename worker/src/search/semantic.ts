import type { NoteStatus, NoteType } from '../markdown/note'
import type { VectorHit } from './search'
import { embeddingText } from '../semantic/chunk'
import { embedTexts } from '../semantic/embed'
import { pathPrefix, prefixRange } from '../semantic/vectors'

export const SEMANTIC_TIMEOUT_MS = 2000
export const SEARCH_TOP_K = 100
export const DEDUP_TOP_K = 10
const INDEXED_BYTES = 64
const DEDUP_PARAGRAPH_CHARS = 2000
const VECTOR_ID = /^([0-9A-HJKMNP-TV-Z]{26}):(\d+)$/u

export interface SemanticBindings {
  AI: Ai
  VECTORIZE: VectorizeIndex
}

export interface VectorFilterInput {
  type?: NoteType | NoteType[]
  status?: NoteStatus | NoteStatus[]
  path_prefix?: string
}

function list<T>(value: T | T[]): T[] {
  return Array.isArray(value)
    ? value
    : [value]
}

function indexedPrefix(prefix: string): string {
  const encoder = new TextEncoder()
  let bytes = 0
  let out = ''
  for (const char of prefix) {
    bytes += encoder.encode(char).length
    if (bytes > INDEXED_BYTES)
      break
    out += char
  }
  return out
}

export function vectorFilter(filters: VectorFilterInput = {}): VectorizeVectorMetadataFilter {
  const filter: VectorizeVectorMetadataFilter = {
    status: {
      $in: list(filters.status ?? 'active'),
    },
  }
  if (filters.type) {
    filter.type = {
      $in: list(filters.type),
    }
  }
  const folder = filters.path_prefix
    ? indexedPrefix(pathPrefix(filters.path_prefix))
    : ''
  if (folder.length > 0)
    filter.path_prefix = prefixRange(folder)
  return filter
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`semantic lookup took more than ${ms} ms`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

function collapse(matches: VectorizeMatch[]): VectorHit[] {
  const best = new Map<string, VectorHit>()
  for (const match of matches) {
    const parsed = VECTOR_ID.exec(match.id)
    if (!parsed)
      continue
    const [, id, chunk] = parsed as unknown as [string, string, string]
    const known = best.get(id)
    if (!known || match.score > known.score) {
      best.set(id, {
        id,
        score: match.score,
        chunk: Number(chunk),
      })
    }
  }
  return [
    ...best.values(),
  ].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

export async function nearestNotes(bindings: SemanticBindings, vault: string, text: string, filter: VectorizeVectorMetadataFilter, topK: number): Promise<VectorHit[]> {
  return withTimeout((async () => {
    const [vector] = await embedTexts(bindings.AI, [text])
    const { matches } = await bindings.VECTORIZE.query(vector!, {
      topK,
      namespace: vault,
      returnMetadata: 'none',
      filter,
    })
    return collapse(matches)
  })(), SEMANTIC_TIMEOUT_MS)
}

export function dedupText(title: string, body: string): string {
  const paragraph = body.split(/\n\s*\n/u).map(part => part.trim()).find(part => part.length > 0) ?? ''
  return embeddingText(title, [
    ...paragraph,
  ].slice(0, DEDUP_PARAGRAPH_CHARS).join(''))
}
