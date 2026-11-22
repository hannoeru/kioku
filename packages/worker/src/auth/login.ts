import type { Context } from 'hono'
import type { SignInConfig } from './config'
import type { GithubIdentity } from './github'
import type { AuthBindings } from './routes'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { randomToken, sameSecret, sha256Hex } from './crypto'
import { createPkcePair, fetchGithubIdentity, githubAuthorizeUrl } from './github'

const statePrefix = 'kioku-login.'
const kvPrefix = 'kioku-login:'
const cookieName = 'kioku_login'
const stateSeconds = 10 * 60

const recordSchema = z.object({
  verifier: z.string().min(1),
  returnTo: z.string().startsWith('/'),
  expiresAt: z.number().int(),
})

export class LoginError extends Error {
  constructor(message: string, readonly status: 400 | 403 = 400) {
    super(message)
  }
}

export function isLoginState(state: string): boolean {
  return state.startsWith(statePrefix)
}

export function parseReturnTo(value: string | undefined, publicOrigin: string): string | undefined {
  if (value === undefined)
    return '/'
  if (!value.startsWith('/'))
    return undefined
  let url: URL
  try {
    url = new URL(value, publicOrigin)
  }
  catch {
    return undefined
  }
  if (url.origin !== publicOrigin || url.pathname.startsWith('//') || url.pathname.includes('\\'))
    return undefined
  return url.pathname + url.search
}

export async function beginLogin(c: Context<{ Bindings: AuthBindings }>, config: SignInConfig, redirectUri: string, returnTo: string): Promise<string> {
  const state = statePrefix + randomToken()
  const pkce = await createPkcePair()
  const record: z.infer<typeof recordSchema> = {
    verifier: pkce.verifier,
    returnTo,
    expiresAt: Math.floor(Date.now() / 1000) + stateSeconds,
  }
  await c.env.OAUTH_KV.put(kvPrefix + await sha256Hex(state), JSON.stringify(record), { expirationTtl: stateSeconds })
  setCookie(c, cookieName, state, {
    prefix: 'host',
    httpOnly: true,
    sameSite: 'Lax',
    maxAge: stateSeconds,
  })
  return githubAuthorizeUrl(config, redirectUri, state, pkce.challenge)
}

export async function finishLogin(c: Context<{ Bindings: AuthBindings }>, config: SignInConfig, redirectUri: string): Promise<{ identity: GithubIdentity, returnTo: string }> {
  const state = c.req.query('state') ?? ''
  const bound = getCookie(c, cookieName, 'host')
  deleteCookie(c, cookieName, { prefix: 'host', httpOnly: true, sameSite: 'Lax' })
  if (!bound || !await sameSecret(bound, state))
    throw new LoginError('This sign-in was not started in this browser.')

  const key = kvPrefix + await sha256Hex(state)
  const record = recordSchema.safeParse(await c.env.OAUTH_KV.get(key, 'json'))
  if (!record.success || record.data.expiresAt <= Math.floor(Date.now() / 1000))
    throw new LoginError('This sign-in expired or was already used. Start again.')
  await c.env.OAUTH_KV.delete(key)

  const code = c.req.query('code')
  if (c.req.query('error') || !code)
    throw new LoginError('GitHub sign-in was cancelled.', 403)
  const identity = await fetchGithubIdentity(config, redirectUri, code, record.data.verifier)
  if (!config.allowedGithubIds.has(identity.githubId))
    throw new LoginError('This GitHub account may not use this server.', 403)
  return { identity, returnTo: record.data.returnTo }
}
