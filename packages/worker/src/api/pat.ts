import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { MemoryScope } from '../auth/scopes'
import type { TokenRecord } from '../tokens/store'
import type { ApiError } from './v1/contract'
import { parseSignInConfig } from '../auth/config'
import { hasScopes } from '../auth/scopes'
import { findToken } from '../tokens/store'

export const noStore = { 'Cache-Control': 'no-store' }

interface PatAccess {
  token: string
  record: TokenRecord
}

export function patError(code: ApiError['error'], message: string, status: ContentfulStatusCode, headers: Record<string, string> = {}): Response {
  return Response.json({ error: code, message } satisfies ApiError, {
    status,
    headers: {
      ...noStore,
      ...headers,
    },
  })
}

export async function authenticatePat(env: Env, authorization: string | undefined): Promise<PatAccess | Response> {
  const header = authorization ?? ''
  const token = header.startsWith('Bearer ')
    ? header.slice('Bearer '.length).trim()
    : ''
  const record = await findToken(env.OAUTH_KV, token)
  if (!record || !parseSignInConfig(env).allowedGithubIds.has(record.githubId)) {
    return patError('unauthorized', 'Send a valid personal access token: Authorization: Bearer kioku_pat_...', 401, {
      'WWW-Authenticate': 'Bearer realm="kioku", error="invalid_token"',
    })
  }
  return { token, record }
}

export function refuseVault(record: TokenRecord, scope: MemoryScope, vault: string): Response | undefined {
  if (!hasScopes(record.scopes, [scope]))
    return patError('forbidden', `This token does not have the ${scope} scope.`, 403)
  if (!record.vaults.includes(vault))
    return patError('forbidden', `Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)
  return undefined
}
