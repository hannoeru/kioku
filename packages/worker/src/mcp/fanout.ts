import type { HybridSearchInput, SearchModeUsed } from '../search/hybrid'
import type { ContextInput } from '../vault/inputs'
import type { Actor } from '../vault/model'
import type { ContextItem, ContextResult, SearchResult } from '../vault/recall'
import { env } from 'cloudflare:workers'
import { reciprocalRankFusion } from '../search/fuse'
import { hybridSearch, topicVector } from '../search/hybrid'
import { budgetTokensSchema } from '../vault/inputs'
import { vaultStub } from '../vault/stub'

export type VaultHit = SearchResult & { vault: string }

export interface FannedSearch {
  mode_used: SearchModeUsed
  notices: string[]
  results: VaultHit[]
}

function hitKey(vault: string, id: string): string {
  return `${vault}\u0000${id}`
}

// One vault keeps the scores of its own ranking. Several vaults have no common score scale, so their
// ranked lists are fused by rank alone with reciprocal rank fusion. The stable sort breaks a tie in the
// order the caller gave the vaults.
export async function searchVaults(vaults: readonly string[], actor: Actor, input: HybridSearchInput): Promise<FannedSearch> {
  const found = await Promise.all(vaults.map(async vault => ({
    vault,
    ...await hybridSearch(vault, actor, input),
  })))
  const notices = found.flatMap(({ vault, notice }) => notice === undefined
    ? []
    : [
        vaults.length === 1
          ? notice
          : `${vault}: ${notice}`,
      ])
  const modes = new Set(found.map(({ mode_used }) => mode_used))
  const mode_used = modes.size === 1
    ? found[0]!.mode_used
    : 'keyword'
  const hits = found.flatMap(({ vault, results }) => results.map(hit => ({ ...hit, vault })))
  if (vaults.length === 1)
    return { mode_used, notices, results: hits }

  const fused = reciprocalRankFusion(found.map(({ vault, results }) => ({
    ids: results.map(hit => hitKey(vault, hit.id)),
    weight: 1,
  })))
  const results = hits
    .map(hit => ({
      ...hit,
      score: fused.get(hitKey(hit.vault, hit.id))!,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, input.limit)
  return { mode_used, notices, results }
}

export type VaultContextItem = ContextItem & { vault: string }

export interface FannedContext extends Omit<ContextResult, 'pinned' | 'recent' | 'related'> {
  pinned: VaultContextItem[]
  recent: VaultContextItem[]
  related: VaultContextItem[]
}

type FannedContextInput = Omit<ContextInput, 'vector' | 'budget_tokens'> & { budget_tokens: number }

// Each vault gets an equal part of the token budget, so one large vault cannot push the others out.
export async function contextOfVaults(vaults: readonly string[], actor: Actor, input: FannedContextInput): Promise<FannedContext> {
  const share = Math.floor(input.budget_tokens / vaults.length)
  const least = budgetTokensSchema.minValue!
  if (share < least)
    throw new Error(`Refused: budget_tokens ${input.budget_tokens} gives each of ${vaults.length} vaults less than ${least} tokens. Raise budget_tokens to at least ${least * vaults.length} or ask for fewer vaults.`)
  const parts = await Promise.all(vaults.map(async (vault) => {
    const vector = input.topic
      ? await topicVector(vault, input.topic)
      : undefined
    const context = await vaultStub(env, vault).context(actor, {
      ...input,
      budget_tokens: share,
      ...(vector && { vector }),
    })
    const tag = (items: ContextItem[]) => items.map(item => ({ ...item, vault }))
    return {
      ...context,
      pinned: tag(context.pinned),
      recent: tag(context.recent),
      related: tag(context.related),
    }
  }))
  return {
    pinned: parts.flatMap(part => part.pinned),
    recent: parts.flatMap(part => part.recent),
    related: parts.flatMap(part => part.related),
    budget_tokens: input.budget_tokens,
    used_tokens: parts.reduce((sum, part) => sum + part.used_tokens, 0),
    omitted: parts.reduce((sum, part) => sum + part.omitted, 0),
    token_estimate: parts[0]!.token_estimate,
  }
}
