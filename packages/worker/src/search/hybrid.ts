import type { WriteResult } from '../vault'
import type { SearchInput, WriteInput } from '../vault/inputs'
import type { Actor } from '../vault/model'
import type { SearchResult } from '../vault/recall'
import type { SubSearch } from './search'
import { env } from 'cloudflare:workers'
import { semanticTexts } from '../vault/inputs'
import { vaultStub } from '../vault/stub'
import { dedupText, embedQueries, embedQuery } from './semantic'

export type SearchRequest = ({ query: string, searches?: undefined } | { query?: undefined, searches: SubSearch[] }) & {
  limit: number
  filters?: SearchInput['filters']
}

export interface EmbeddedSearch {
  vectors: number[][]
  notice?: string
}

export interface HybridSearchResult {
  notice?: string
  results: SearchResult[]
}

export interface DedupWriteResult {
  written: WriteResult
  meaningChecked: boolean
}

type Source = NonNullable<WriteInput['source']>

function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error(String(error))
}

async function embedOrError(vaults: readonly string[], text: string, purpose: string): Promise<number[] | Error> {
  try {
    return await embedQuery(env.AI, text)
  }
  catch (error) {
    console.error(`semantic ${purpose} failed; using keyword only`, { vaults, error })
    return asError(error)
  }
}

// The query vectors of a search, once for all its vaults.
export async function embedSearch(vaults: readonly string[], input: SearchRequest): Promise<EmbeddedSearch> {
  const texts = semanticTexts(input)
  if (texts.length === 0)
    return { vectors: [] }
  try {
    return { vectors: await embedQueries(env.AI, texts) }
  }
  catch (error) {
    console.error('semantic search failed; using keyword only', { vaults, error })
    return {
      vectors: [],
      notice: `Semantic search failed (${asError(error).message}), so this used keyword search.`,
    }
  }
}

export function searchVault(vault: string, actor: Actor, { query, searches, limit, filters }: SearchRequest, { vectors }: EmbeddedSearch): Promise<SearchResult[]> {
  return vaultStub(env, vault).search(actor, {
    ...(query === undefined
      ? { searches }
      : { query }),
    limit,
    vectors,
    ...(filters && { filters }),
  })
}

export async function hybridSearch(vault: string, actor: Actor, input: SearchRequest): Promise<HybridSearchResult> {
  const embedded = await embedSearch([vault], input)
  return {
    ...(embedded.notice && { notice: embedded.notice }),
    results: await searchVault(vault, actor, input, embedded),
  }
}

// The topic vector of a context call, once for all its vaults.
export async function topicVector(vaults: readonly string[], topic: string): Promise<number[] | undefined> {
  const found = await embedOrError(vaults, topic, 'topic search')
  return found instanceof Error
    ? undefined
    : found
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

export async function writeWithDedup(vault: string, actor: Actor, { source, ...input }: Omit<WriteInput, 'vector'>): Promise<DedupWriteResult> {
  const found = await embedOrError([vault], dedupText(input.title, input.body), 'duplicate check')
  const written = await vaultStub(env, vault).write(actor, {
    ...input,
    source: provenanceSource(source, actor),
    ...(!(found instanceof Error) && { vector: found }),
  })
  return {
    written,
    meaningChecked: !(found instanceof Error),
  }
}
