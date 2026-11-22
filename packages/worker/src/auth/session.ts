import type { Context } from 'hono'
import type { SignInConfig } from './config'
import type { GithubIdentity } from './github'
import { deleteCookie, generateSignedCookie, getCookie, getSignedCookie } from 'hono/cookie'
import { z } from 'zod'
import { hmac, randomToken } from './crypto'

const cookieName = 'kioku_session'
const sessionSeconds = 12 * 60 * 60

const sessionSchema = z.object({
  sid: z.string().min(1),
  githubId: z.number().int().positive(),
  login: z.string().min(1),
  expiresAt: z.number().int(),
})

export function sessionCookie(config: SignInConfig, identity: GithubIdentity): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + sessionSeconds
  const value = JSON.stringify({
    sid: randomToken(),
    githubId: identity.githubId,
    login: identity.login,
    expiresAt,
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

export async function sessionCsrfToken(c: Context, config: SignInConfig): Promise<string | undefined> {
  const session = getCookie(c, cookieName, 'host')
  return session
    ? hmac(config.cookieSecret, `kioku-csrf:${session}`)
    : undefined
}

export async function readSession(c: Context, config: SignInConfig): Promise<GithubIdentity | undefined> {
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
  return { githubId: session.data.githubId, login: session.data.login }
}
