import type { TokenRecord } from '../tokens/store'
import { parseSignInConfig } from '../auth/config'
import { hasScopes } from '../auth/scopes'
import { findToken } from '../tokens/store'

export const noStore = { 'Cache-Control': 'no-store' }

export interface ReadAccess {
  token: string
  record: TokenRecord
}

export async function authenticatePat(env: Env, authorization: string | undefined): Promise<ReadAccess | Response> {
  const header = authorization ?? ''
  const token = header.startsWith('Bearer ')
    ? header.slice('Bearer '.length).trim()
    : ''
  const record = await findToken(env.OAUTH_KV, token)
  if (!record || !parseSignInConfig(env).allowedGithubIds.has(record.githubId)) {
    return plainText('Send a valid personal access token: Authorization: Bearer kioku_pat_...', 401, {
      'WWW-Authenticate': 'Bearer realm="kioku", error="invalid_token"',
    })
  }
  return { token, record }
}

export function refuseVaultRead(record: TokenRecord, vault: string): Response | undefined {
  if (!hasScopes(record.scopes, ['memory:read']))
    return plainText('This token does not have the memory:read scope.', 403)
  if (!record.vaults.includes(vault))
    return plainText(`Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)
  return undefined
}

export function plainText(message: string, status: 400 | 401 | 403, headers: Record<string, string> = {}): Response {
  return new Response(message, {
    status,
    headers: {
      ...noStore,
      ...headers,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  })
}
