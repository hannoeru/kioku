import type { GithubIdentity } from '../auth/github'
import { z } from 'zod'
import { randomToken, sha256Hex } from '../auth/crypto'
import { memoryScopes } from '../auth/scopes'

const tokenPrefix = 'kioku_pat_'
export const expiryDays = [7, 30, 90, 365] as const

const kvPrefix = 'kioku-pat:'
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
  if (new TextEncoder().encode(JSON.stringify(record)).byteLength > metadataMaxBytes)
    throw new TokenTooLargeError()
  await kv.put(await keyFor(token), JSON.stringify(record), {
    expiration: record.expiresAt,
    metadata: record,
  })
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

export async function listTokens(kv: KVNamespace): Promise<TokenRecord[]> {
  const entries = await listEntries(kv)
  return entries.map(entry => entry.record).sort((a, b) => b.createdAt - a.createdAt)
}

export async function revokeToken(kv: KVNamespace, id: string): Promise<boolean> {
  const entry = (await listEntries(kv)).find(entry => entry.record.id === id)
  if (!entry)
    return false
  await kv.delete(entry.key)
  return true
}

async function listEntries(kv: KVNamespace): Promise<{ key: string, record: TokenRecord }[]> {
  const now = Math.floor(Date.now() / 1000)
  const entries: { key: string, record: TokenRecord }[] = []
  let cursor: string | undefined
  do {
    const page = await kv.list({ prefix: kvPrefix, cursor })
    for (const key of page.keys) {
      const record = recordSchema.safeParse(key.metadata)
      if (record.success && record.data.expiresAt > now)
        entries.push({ key: key.name, record: record.data })
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  return entries
}

async function keyFor(token: string): Promise<string> {
  return kvPrefix + await sha256Hex(token)
}
