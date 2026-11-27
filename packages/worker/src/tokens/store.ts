import type { GithubIdentity } from '../auth/github'
import { z } from 'zod'
import { randomToken, sha256Hex } from '../auth/crypto'
import { memoryScopes } from '../auth/scopes'

const tokenPrefix = 'kioku_pat_'
export const expiryDays = [7, 30, 90, 365] as const

const kvPrefix = 'kioku-pat:'
const historyPrefix = 'kioku-pat-record:'
const tokenPattern = /^kioku_pat_[\w-]{43}$/
const daySeconds = 24 * 60 * 60
const metadataMaxBytes = 1024

const recordSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(100),
  scopes: z.array(z.enum(memoryScopes)).min(1),
  vaults: z.array(z.string().min(1)).min(1),
  githubId: z.number().int().positive(),
  login: z.string().min(1),
  createdAt: z.number().int(),
  expiresAt: z.number().int(),
})

export type TokenRecord = z.infer<typeof recordSchema>

// The lookup key expires with the token and a revoke deletes it. The history entry stays, so the list keeps every token that was created.
const historySchema = recordSchema.extend({
  lookupKey: z.string().startsWith(kvPrefix),
  revokedAt: z.number().int().nullable(),
})

type TokenHistory = z.infer<typeof historySchema>

export type TokenStatus = 'active' | 'expired' | 'revoked'

export interface TokenEntry extends TokenRecord {
  status: TokenStatus
  revokedAt: number | null
}

export interface NewToken {
  name: string
  scopes: TokenRecord['scopes']
  vaults: string[]
  expiresInDays: typeof expiryDays[number]
  owner: GithubIdentity
}

export class TokenTooLargeError extends Error {
  constructor() {
    super(`The token name and vault list are too long: they must fit in ${metadataMaxBytes} bytes. Use a shorter name or fewer vaults.`)
  }
}

export async function createToken(kv: KVNamespace, input: NewToken): Promise<{ token: string, record: TokenRecord }> {
  const token = tokenPrefix + randomToken()
  const createdAt = Math.floor(Date.now() / 1000)
  const record: TokenRecord = {
    id: crypto.randomUUID(),
    name: input.name,
    scopes: input.scopes,
    vaults: input.vaults,
    githubId: input.owner.githubId,
    login: input.owner.login,
    createdAt,
    expiresAt: createdAt + input.expiresInDays * daySeconds,
  }
  const lookupKey = await keyFor(token)
  const history: TokenHistory = { ...record, lookupKey, revokedAt: null }
  if (new TextEncoder().encode(JSON.stringify(history)).byteLength > metadataMaxBytes)
    throw new TokenTooLargeError()
  await kv.put(lookupKey, JSON.stringify(record), {
    expiration: record.expiresAt,
    metadata: record,
  })
  await putHistory(kv, history)
  return { token, record }
}

export async function findToken(kv: KVNamespace, token: string): Promise<TokenRecord | undefined> {
  if (!tokenPattern.test(token))
    return undefined
  const record = recordSchema.safeParse(await kv.get(await keyFor(token), 'json'))
  if (!record.success || record.data.expiresAt <= Math.floor(Date.now() / 1000))
    return undefined
  return record.data
}

export async function listTokens(kv: KVNamespace): Promise<TokenEntry[]> {
  await recordUntracked(kv)
  const now = Math.floor(Date.now() / 1000)
  const entries: TokenEntry[] = []
  for (const key of await listKeys(kv, historyPrefix)) {
    const history = historySchema.safeParse(key.metadata)
    if (history.success)
      entries.push(entryOf(history.data, now))
  }
  return entries.sort((a, b) => b.createdAt - a.createdAt)
}

// Only an active token can be revoked. The history entry stays, with the time of the revoke.
export async function revokeToken(kv: KVNamespace, id: string): Promise<boolean> {
  let history = await getHistory(kv, id)
  if (!history) {
    await recordUntracked(kv)
    history = await getHistory(kv, id)
  }
  if (!history || entryOf(history, Math.floor(Date.now() / 1000)).status !== 'active')
    return false
  await kv.delete(history.lookupKey)
  await putHistory(kv, {
    ...history,
    revokedAt: Math.floor(Date.now() / 1000),
  })
  return true
}

function entryOf({ lookupKey: _key, ...history }: TokenHistory, now: number): TokenEntry {
  const status: TokenStatus = history.revokedAt !== null
    ? 'revoked'
    : history.expiresAt <= now
      ? 'expired'
      : 'active'
  return { ...history, status }
}

async function getHistory(kv: KVNamespace, id: string): Promise<TokenHistory | undefined> {
  const history = historySchema.safeParse(await kv.get(historyPrefix + id, 'json'))
  return history.success
    ? history.data
    : undefined
}

async function putHistory(kv: KVNamespace, history: TokenHistory): Promise<void> {
  await kv.put(historyPrefix + history.id, JSON.stringify(history), { metadata: history })
}

// Tokens created before the history existed have only a lookup key. Give each one a history entry, so the list shows it and keeps it after it ends.
async function recordUntracked(kv: KVNamespace): Promise<void> {
  const now = Math.floor(Date.now() / 1000)
  const tracked = new Set((await listKeys(kv, historyPrefix)).map(key => key.name.slice(historyPrefix.length)))
  for (const key of await listKeys(kv, kvPrefix)) {
    const record = recordSchema.safeParse(key.metadata)
    if (!record.success || record.data.expiresAt <= now || tracked.has(record.data.id))
      continue
    if (await kv.get(historyPrefix + record.data.id) !== null)
      continue
    await putHistory(kv, { ...record.data, lookupKey: key.name, revokedAt: null })
  }
}

async function listKeys(kv: KVNamespace, prefix: string): Promise<KVNamespaceListKey<unknown>[]> {
  const keys: KVNamespaceListKey<unknown>[] = []
  let cursor: string | undefined
  do {
    const page = await kv.list({ prefix, cursor })
    keys.push(...page.keys)
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return keys
}

async function keyFor(token: string): Promise<string> {
  return kvPrefix + await sha256Hex(token)
}
