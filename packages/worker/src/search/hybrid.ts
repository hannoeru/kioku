import type { WriteResult } from '../vault'
import type { SearchInput, searchModes, searchModesUsed, WriteInput } from '../vault/inputs'
import type { Actor } from '../vault/model'
import type { SearchResult } from '../vault/recall'
import { env } from 'cloudflare:workers'
import { vaultStub } from '../vault/stub'
import { dedupText, embedQuery } from './semantic'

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

async function embedOrError(vault: string, text: string, purpose: string): Promise<number[] | Error> {
  try {
    return await embedQuery(env.AI, text)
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
    : await embedOrError(vault, query, 'search')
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

export async function topicVector(vault: string, topic: string): Promise<number[] | undefined> {
  const found = await embedOrError(vault, topic, 'topic search')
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
  const found = await embedOrError(vault, dedupText(input.title, input.body), 'duplicate check')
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
