import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { MemoryScope } from '../auth/scopes'
import type { TokenRecord } from '../tokens/store'
import type { Actor } from '../vault/model'
import type { ApiError } from './v1/contract'
import { parseSignInConfig } from '../auth/config'
import { normalizeClientName } from '../auth/props'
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

export function patActor(record: TokenRecord): Actor {
  return {
    clientId: `pat:${record.id}`,
    clientName: normalizeClientName(record.name) ?? `pat:${record.id}`,
    tokenId: record.id,
    githubId: record.githubId,
  }
}

export function refuseScope(record: TokenRecord, scope: MemoryScope): Response | undefined {
  return hasScopes(record.scopes, [scope])
    ? undefined
    : patError('forbidden', `This token does not have the ${scope} scope.`, 403)
}
