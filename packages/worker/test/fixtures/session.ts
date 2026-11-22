import type { GithubIdentity } from '../../src/auth/github'
import { parseSignInConfig } from '../../src/auth/config'
import { sessionCookie } from '../../src/auth/session'
import { Browser } from './http'
import { call, origin, owner, testEnv } from './mcp'

export interface Dashboard {
  browser: Browser
  csrf: string
}

export async function sessionBrowser(identity: GithubIdentity = owner): Promise<Browser> {
  const cookie = await sessionCookie(parseSignInConfig(testEnv), identity)
  const pair = cookie.split(';')[0]!
  const separator = pair.indexOf('=')
  const browser = new Browser(call)
  browser.cookies.set(pair.slice(0, separator), pair.slice(separator + 1))
  return browser
}

export async function dashboard(identity: GithubIdentity = owner): Promise<Dashboard> {
  const browser = await sessionBrowser(identity)
  const response = await browser.fetch(`${origin}/api/v1/session`)
  if (response.status !== 200)
    throw new Error(`GET /api/v1/session answered ${response.status}`)
  const { csrfToken } = await response.json<{ csrfToken: string }>()
  return { browser, csrf: csrfToken }
}

export interface ApiCall {
  method?: string
  body?: unknown
  headers?: Record<string, string>
}

export function api(session: Dashboard, path: string, { method = 'GET', body, headers = {} }: ApiCall = {}): Promise<Response> {
  return session.browser.fetch(`${origin}/api/v1${path}`, {
    method,
    headers: {
      ...(method !== 'GET' && {
        'Origin': origin,
        'X-Kioku-CSRF': session.csrf,
      }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  })
}
