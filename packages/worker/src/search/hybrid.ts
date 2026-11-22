import type { WriteResult } from '../vault'
import type { SearchInput, searchModes, searchModesUsed, WriteInput } from '../vault/inputs'
import type { Actor } from '../vault/model'
import type { SearchResult } from '../vault/recall'
import type { VectorHit } from './search'
import { env } from 'cloudflare:workers'
import { vaultStub } from '../vault/stub'
import { DEDUP_TOP_K, dedupText, nearestNotes, SEARCH_TOP_K, vectorFilter } from './semantic'

export type SearchMode = typeof searchModes[number]
export type SearchModeUsed = typeof searchModesUsed[number]

export interface HybridSearchInput {
  query: string
  mode: SearchMode
  limit: number
  filters?: SearchInput['filters']
}

export interface HybridSearchResult {
  mode_used: SearchModeUsed
  notice?: string
  results: SearchResult[]
}

export interface DedupWriteResult {
  written: WriteResult
  meaningChecked: boolean
}

type Source = NonNullable<WriteInput['source']>

async function nearestOrError(vault: string, text: string, filter: VectorizeVectorMetadataFilter, topK: number, purpose: string): Promise<VectorHit[] | Error> {
  try {
    return await nearestNotes(env, vault, text, filter, topK)
  }
  catch (error) {
    console.error(`semantic ${purpose} failed; using keyword only`, { vault, error })
    return error instanceof Error
      ? error
      : new Error(String(error))
  }
}

export async function hybridSearch(vault: string, actor: Actor, { query, mode, limit, filters }: HybridSearchInput): Promise<HybridSearchResult> {
  const found = mode === 'keyword'
    ? undefined
    : await nearestOrError(vault, query, vectorFilter(filters), SEARCH_TOP_K, 'search')
  const vector = found instanceof Error
    ? undefined
    : found
  const notice = found instanceof Error
    ? `Semantic search failed (${found.message}), so this used keyword search.`
    : undefined
  const mode_used = vector === undefined
    ? 'keyword'
    : mode === 'semantic'
      ? 'semantic'
      : 'hybrid'
  const results = await vaultStub(env, vault).search(actor, {
    query,
    limit,
    mode: mode_used,
    ...(vector && { vector }),
    ...(filters && { filters }),
  })
  return {
    mode_used,
    ...(notice && { notice }),
    results,
  }
}

export async function topicHits(vault: string, topic: string): Promise<VectorHit[] | undefined> {
  const found = await nearestOrError(vault, topic, vectorFilter(), SEARCH_TOP_K, 'topic search')
  return Array.isArray(found)
    ? found
    : undefined
}

function provenanceSource(source: Source | undefined, actor: Actor): Source {
  const { client: _client, client_name: _name, client_domain: _domain, ...given } = source ?? {}
  return {
    ...given,
    client: actor.clientId,
    client_name: actor.clientName,
    ...(actor.clientDomain !== undefined && { client_domain: actor.clientDomain }),
  }
}

export async function writeWithDedup(vault: string, actor: Actor, { source, ...input }: Omit<WriteInput, 'similar'>): Promise<DedupWriteResult> {
  const found = await nearestOrError(vault, dedupText(input.title, input.body), vectorFilter(), DEDUP_TOP_K, 'duplicate check')
  const written = await vaultStub(env, vault).write(actor, {
    ...input,
    source: provenanceSource(source, actor),
    ...(Array.isArray(found) && {
      similar: found.map(({ id, score }) => ({ id, score })),
    }),
  })
  return {
    written,
    meaningChecked: Array.isArray(found),
  }
}
