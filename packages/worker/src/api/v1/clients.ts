import type { GrantSummary, OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import type { GithubIdentity } from '../../auth/github'
import type { GrantMetadata } from '../../auth/props'
import type { ClientSummary } from './contract'
import { z } from 'zod'
import { grantUserIdFor, normalizeClientName } from '../../auth/props'
import { markClientRevoked } from '../../auth/revoked'

const grantMetadataSchema = z.object({
  clientName: z.string().optional(),
  clientDomain: z.string().optional(),
}).catch({}) satisfies z.ZodType<GrantMetadata>

async function ownerGrants(oauth: OAuthHelpers, owner: GithubIdentity): Promise<GrantSummary[]> {
  const grants: GrantSummary[] = []
  let cursor: string | undefined
  do {
    const page = await oauth.listUserGrants(grantUserIdFor(owner), {
      limit: 1000,
      ...(cursor !== undefined && { cursor }),
    })
    grants.push(...page.items)
    cursor = page.cursor
  } while (cursor !== undefined)
  return grants
}

async function registeredName(oauth: OAuthHelpers, clientId: string): Promise<string | null> {
  try {
    const client = await oauth.lookupClient(clientId)
    return (client?.clientName && normalizeClientName(client.clientName)) ?? null
  }
  catch {
    return null
  }
}

export async function listClients(oauth: OAuthHelpers, owner: GithubIdentity): Promise<ClientSummary[]> {
  const byClient = Map.groupBy(await ownerGrants(oauth, owner), grant => grant.clientId)
  const clients = await Promise.all([...byClient].map(async ([clientId, grants]): Promise<ClientSummary> => {
    const newest = grants.toSorted((a, b) => b.createdAt - a.createdAt)
    const named = newest.map(grant => grantMetadataSchema.parse(grant.metadata))
    const clientName = named.find(meta => meta.clientName)?.clientName ?? await registeredName(oauth, clientId)
    return {
      clientId,
      clientName,
      clientDomain: named.find(meta => meta.clientDomain)?.clientDomain ?? null,
      grants: grants.length,
      scopes: [
        ...new Set(grants.flatMap(grant => grant.scope)),
      ].sort(),
      firstGrantAt: newest.at(-1)!.createdAt,
      lastGrantAt: newest[0]!.createdAt,
    }
  }))
  return clients.sort((a, b) => b.lastGrantAt - a.lastGrantAt || a.clientId.localeCompare(b.clientId))
}

export async function revokeClient(oauth: OAuthHelpers, kv: KVNamespace, owner: GithubIdentity, clientId: string): Promise<number> {
  const grants = (await ownerGrants(oauth, owner)).filter(grant => grant.clientId === clientId)
  await markClientRevoked(kv, clientId)
  for (const grant of grants)
    await oauth.revokeGrant(grant.id, grant.userId)
  return grants.length
}
