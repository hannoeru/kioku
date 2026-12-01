import type { Context } from 'hono'
import type { SignInConfig } from './config'
import type { GithubIdentity } from './github'
import { deleteCookie, generateSignedCookie, getCookie, getSignedCookie } from 'hono/cookie'
import { z } from 'zod'
import { hmac, randomToken } from './crypto'

const cookieName = 'kioku_session'
const SESSION_SECONDS = 14 * 24 * 60 * 60
const SESSION_REFRESH_THRESHOLD_SECONDS = 7 * 24 * 60 * 60
const BREAK_GLASS_SESSION_SECONDS = 12 * 60 * 60
export const breakGlassLogin = 'break-glass'

const sessionSchema = z.object({
  sid: z.string().min(1),
  githubId: z.number().int().positive(),
  login: z.string().min(1),
  expiresAt: z.number().int(),
  kind: z.enum(['github', 'break-glass']).default('github'),
})

export type Session = Omit<z.infer<typeof sessionSchema>, 'sid'>

export function sessionCookie(config: SignInConfig, identity: GithubIdentity, kind: Session['kind'] = 'github'): Promise<string> {
  const sessionSeconds = kind === 'github'
    ? SESSION_SECONDS
    : BREAK_GLASS_SESSION_SECONDS
  const expiresAt = Math.floor(Date.now() / 1000) + sessionSeconds
  const value = JSON.stringify({
    sid: randomToken(),
    githubId: identity.githubId,
    login: identity.login,
    expiresAt,
    kind,
  })
  return generateSignedCookie(cookieName, value, config.cookieSecret, {
    prefix: 'host',
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: sessionSeconds,
  })
}

export function clearSession(c: Context): void {
  deleteCookie(c, cookieName, { prefix: 'host', httpOnly: true, sameSite: 'Lax' })
}

export async function sessionCsrfToken(c: Context, config: SignInConfig, setCookie?: string): Promise<string | undefined> {
  // Hono percent-encodes the signed value on write and decodes it on read.
  const session = setCookie
    ? decodeURIComponent(setCookie.slice(setCookie.indexOf('=') + 1, setCookie.indexOf(';')))
    : getCookie(c, cookieName, 'host')
  return session
    ? hmac(config.cookieSecret, `kioku-csrf:${session}`)
    : undefined
}

export async function refreshSession(c: Context, config: SignInConfig, session: Session): Promise<string | undefined> {
  if (c.req.method !== 'GET' || session.kind !== 'github'
    || session.expiresAt - Math.floor(Date.now() / 1000) > SESSION_REFRESH_THRESHOLD_SECONDS) {
    return undefined
  }

  const cookie = await sessionCookie(config, session)
  c.header('Set-Cookie', cookie, { append: true })
  return cookie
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
  if (!session.success || session.data.expiresAt <= Math.floor(Date.now() / 1000))
    return undefined
  if (!config.allowedGithubIds.has(session.data.githubId))
    return undefined
  const { githubId, login, expiresAt, kind } = session.data
  // Cookies issued by recovery before `kind` was added only carry the recovery login.
  if (login === breakGlassLogin && typeof json === 'object' && json !== null && !('kind' in json)) {
    return {
      githubId,
      login,
      expiresAt,
      kind: 'break-glass',
    }
  }
  return { githubId, login, expiresAt, kind }
}
