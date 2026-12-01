import type { Context } from 'hono'
import type { SignInConfig } from './config'
import type { GithubIdentity } from './github'
import { deleteCookie, generateSignedCookie, getSignedCookie } from 'hono/cookie'
import { z } from 'zod'
import { hmac, randomToken } from './crypto'

const cookieName = 'kioku_session'
const SESSION_SECONDS = 14 * 24 * 60 * 60
const SESSION_REFRESH_THRESHOLD_SECONDS = 7 * 24 * 60 * 60
const SESSION_MAX_SECONDS = 30 * 24 * 60 * 60
const BREAK_GLASS_SESSION_SECONDS = 12 * 60 * 60
export const breakGlassLogin = 'break-glass'

const sessionSchema = z.object({
  sid: z.string().min(1),
  githubId: z.number().int().positive(),
  login: z.string().min(1),
  expiresAt: z.number().int(),
  issuedAt: z.number().int().optional(),
  kind: z.enum(['github', 'break-glass']).default('github'),
})

export type Session = z.infer<typeof sessionSchema> & { issuedAt: number }

export function sessionCookie(config: SignInConfig, identity: GithubIdentity, kind: Session['kind'] = 'github'): Promise<string> {
  const sessionSeconds = kind === 'github'
    ? SESSION_SECONDS
    : BREAK_GLASS_SESSION_SECONDS
  const issuedAt = Math.floor(Date.now() / 1000)
  return serializeSession(config, {
    sid: randomToken(),
    githubId: identity.githubId,
    login: identity.login,
    issuedAt,
    expiresAt: issuedAt + sessionSeconds,
    kind,
  }, sessionSeconds)
}

function serializeSession(config: SignInConfig, session: Session, maxAge: number): Promise<string> {
  return generateSignedCookie(cookieName, JSON.stringify(session), config.cookieSecret, {
    prefix: 'host',
    httpOnly: true,
    sameSite: 'Lax',
    maxAge,
  })
}

export function clearSession(c: Context): void {
  deleteCookie(c, cookieName, { prefix: 'host', httpOnly: true, sameSite: 'Lax' })
}

export function sessionCsrfToken(config: SignInConfig, sid: string): Promise<string> {
  return hmac(config.cookieSecret, `kioku-csrf:${sid}`)
}

export async function refreshSession(c: Context, config: SignInConfig, session: Session): Promise<string | undefined> {
  const now = Math.floor(Date.now() / 1000)
  const maxExpiresAt = session.issuedAt + SESSION_MAX_SECONDS
  if (c.req.method !== 'GET' || session.kind !== 'github' || session.expiresAt <= now
    || session.expiresAt - now > SESSION_REFRESH_THRESHOLD_SECONDS || session.expiresAt >= maxExpiresAt) {
    return undefined
  }

  const sid = randomToken()
  const expiresAt = Math.min(now + SESSION_SECONDS, maxExpiresAt)
  const cookie = await serializeSession(config, { ...session, sid, expiresAt }, expiresAt - now)
  c.header('Set-Cookie', cookie, { append: true })
  return sid
}

export async function readSession(c: Context, config: SignInConfig): Promise<Session | undefined> {
  const value = await getSignedCookie(c, config.cookieSecret, cookieName, 'host')
  if (!value)
    return undefined
  let json: unknown
  try {
    json = JSON.parse(value)
  }
  catch {
    return undefined
  }
  const session = sessionSchema.safeParse(json)
  const now = Math.floor(Date.now() / 1000)
  if (!session.success || session.data.expiresAt <= now)
    return undefined
  if (!config.allowedGithubIds.has(session.data.githubId))
    return undefined
  const kind = session.data.login === breakGlassLogin && typeof json === 'object' && json !== null && !('kind' in json)
    ? 'break-glass'
    : session.data.kind
  const issuedAt = session.data.issuedAt ?? session.data.expiresAt - (kind === 'github'
    ? SESSION_SECONDS
    : BREAK_GLASS_SESSION_SECONDS)
  if (kind === 'github' && issuedAt + SESSION_MAX_SECONDS <= now)
    return undefined
  return { ...session.data, kind, issuedAt }
}
