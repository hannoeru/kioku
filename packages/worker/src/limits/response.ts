import type { ApiError } from '../api/v1/contract'
import { CONSENT_PATH, RECOVER_PATH } from '../auth/contract'

const dashboardJsonPaths = new Set([CONSENT_PATH, RECOVER_PATH])

export function tooManyRequests(pathname: string, retryAfterSeconds: number, description: string): Response {
  const headers = {
    'Retry-After': String(retryAfterSeconds),
    'Cache-Control': 'no-store',
  }
  if (pathname === '/oauth/register')
    return Response.json({ error: 'temporarily_unavailable', error_description: description }, { status: 429, headers })
  if (dashboardJsonPaths.has(pathname))
    return Response.json({ error: 'rate_limited', message: description } satisfies ApiError, { status: 429, headers })
  return new Response(description, {
    status: 429,
    headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
  })
}
