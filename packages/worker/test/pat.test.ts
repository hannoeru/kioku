import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import worker from '../src/index'
import { Browser, s256 } from './fixtures/http'

const origin = env.PUBLIC_ORIGIN
const resource = `${origin}/mcp`
const githubToken = 'gho_dashboard-test-token'
const owner = { id: 1001, login: 'owner' }
const tokenPattern = /kioku_pat_[\w-]{43}/
const daySeconds = 24 * 60 * 60

const testEnv = {
  ...env,
  GITHUB_CLIENT_ID: 'Iv1.test-client',
  GITHUB_CLIENT_SECRET: 'test-client-secret',
  COOKIE_SECRET: 'test-cookie-secret-0123456789abcdef0123456789',
  ALLOWED_GITHUB_IDS: `${owner.id}`,
}

let githubUser = owner
let githubChallenges = new Map<string, string>()
const seen: string[] = []

async function call(input: string, init?: RequestInit): Promise<Response> {
  const ctx = createExecutionContext()
  const response = await worker.fetch(new Request(input, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  seen.push(await response.clone().text(), JSON.stringify([...response.headers]))
  return response
}

function mockGithub() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    if (request.url === 'https://github.com/login/oauth/access_token') {
      const form = await request.formData()
      const challenge = githubChallenges.get(String(form.get('code') ?? ''))
      if (form.get('redirect_uri') !== `${origin}/oauth/github/callback` || !challenge || challenge !== await s256(String(form.get('code_verifier') ?? '')))
        return Response.json({ error: 'bad_verification_code' })
      return Response.json({ access_token: githubToken, token_type: 'bearer' })
    }
    if (request.url === 'https://api.github.com/user') {
      if (request.headers.get('Authorization') !== `Bearer ${githubToken}`)
        return new Response('Unauthorized', { status: 401 })
      return Response.json(githubUser)
    }
    throw new Error(`Unexpected outbound fetch to ${request.url}`)
  })
}

async function kvDump(): Promise<string> {
  const { keys } = await env.OAUTH_KV.list()
  const entries = await Promise.all(keys.map(async key => `${key.name}=${JSON.stringify(key.metadata)}=${await env.OAUTH_KV.get(key.name)}`))
  return entries.join('\n')
}

async function startLogin(browser: Browser, returnTo?: string): Promise<string> {
  const query = returnTo === undefined
    ? ''
    : `?return_to=${encodeURIComponent(returnTo)}`
  const response = await browser.fetch(`${origin}/login${query}`)
  expect(response.status).toBe(302)
  const github = new URL(response.headers.get('Location') ?? '')
  expect(github.origin + github.pathname).toBe('https://github.com/login/oauth/authorize')
  const code = `github-code-${crypto.randomUUID()}`
  githubChallenges.set(code, github.searchParams.get('code_challenge') ?? '')
  return `${origin}/oauth/github/callback?code=${code}&state=${encodeURIComponent(github.searchParams.get('state') ?? '')}`
}

async function signIn(browser = new Browser(call)): Promise<Browser> {
  const callback = await browser.fetch(await startLogin(browser))
  expect(callback.status).toBe(302)
  expect(callback.headers.get('Location')).toBe('/')
  return browser
}

interface CreateOptions {
  name?: string
  scopes?: string[]
  expires_in_days?: number
}

async function createPat(browser: Browser, { name = 'hooks', scopes = ['memory:read', 'memory:write'], expires_in_days }: CreateOptions = {}): Promise<string> {
  const session = await (await browser.fetch(`${origin}/api/v1/session`)).json<{ csrfToken: string }>()
  const response = await browser.fetch(`${origin}/api/v1/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Origin': origin, 'X-Kioku-CSRF': session.csrfToken },
    body: JSON.stringify({
      name,
      scopes,
      expires_in_days,
    }),
  })
  expect(response.status).toBe(201)
  return (await response.json<{ token: string }>()).token
}

async function storedTokens() {
  const { keys } = await env.OAUTH_KV.list<{ id: string, name: string }>({ prefix: 'kioku-pat:' })
  return keys
}

async function mcpCall(token: string, method: string, params: unknown = {}): Promise<Response> {
  return call(resource, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Host': new URL(origin).host,
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
  })
}

async function memoryStatus(token: string): Promise<any> {
  const response = await mcpCall(token, 'tools/call', { name: 'memory_status', arguments: {} })
  expect(response.status).toBe(200)
  const text = await response.text()
  const json = response.headers.get('Content-Type')?.includes('text/event-stream')
    ? text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).at(-1)
    : text
  return JSON.parse(json ?? 'null').result.structuredContent
}

function laterBy(seconds: number) {
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + seconds * 1000)
}

beforeEach(async () => {
  const { keys } = await env.OAUTH_KV.list()
  await Promise.all(keys.map(key => env.OAUTH_KV.delete(key.name)))
  githubUser = owner
  githubChallenges = new Map()
  seen.length = 0
  mockGithub()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('dashboard sign-in', () => {
  it('returns to the dashboard root when /login has no return_to', async () => {
    const browser = await signIn()
    const session = await browser.fetch(`${origin}/api/v1/session`)
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ login: owner.login, githubId: owner.id })
  })

  it('signs in through GitHub with PKCE and a browser-bound state, then returns to return_to', async () => {
    const browser = new Browser(call)
    const login = await browser.fetch(`${origin}/login?return_to=${encodeURIComponent('/settings/tokens?tab=all')}`)
    expect(login.status).toBe(302)
    expect(login.headers.get('Cache-Control')).toBe('no-store')
    const github = new URL(login.headers.get('Location') ?? '')
    expect(github.searchParams.get('client_id')).toBe(testEnv.GITHUB_CLIENT_ID)
    expect(github.searchParams.get('redirect_uri')).toBe(`${origin}/oauth/github/callback`)
    expect(github.searchParams.get('code_challenge_method')).toBe('S256')
    const state = github.searchParams.get('state') ?? ''
    expect(state).toMatch(/^kioku-login\.[\w-]{43}$/)
    const loginCookie = login.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-kioku_login='))
    expect(loginCookie).toMatch(/Max-Age=600/)
    expect(loginCookie).toMatch(/Secure/)
    expect(loginCookie).toMatch(/HttpOnly/)

    const { keys } = await env.OAUTH_KV.list({ prefix: 'kioku-login:' })
    expect(keys).toHaveLength(1)
    expect(keys[0]?.name).toMatch(/^kioku-login:[0-9a-f]{64}$/)
    expect(keys[0]?.name).not.toContain(state)
    const ttl = (keys[0]?.expiration ?? 0) - Math.floor(Date.now() / 1000)
    expect(ttl).toBeGreaterThan(590)
    expect(ttl).toBeLessThanOrEqual(600)

    const code = `github-code-${crypto.randomUUID()}`
    githubChallenges.set(code, github.searchParams.get('code_challenge') ?? '')
    const callback = await browser.fetch(`${origin}/oauth/github/callback?code=${code}&state=${state}`)
    expect(callback.status).toBe(302)
    expect(callback.headers.get('Location')).toBe('/settings/tokens?tab=all')
    expect(browser.cookies.has('__Host-kioku_session')).toBe(true)
    expect(browser.cookies.has('__Host-kioku_login')).toBe(false)
    expect((await env.OAUTH_KV.list({ prefix: 'kioku-login:' })).keys).toEqual([])

    expect(seen.join('\n')).not.toContain(githubToken)
    expect(await kvDump()).not.toContain(githubToken)
    const session = await browser.fetch(`${origin}/api/v1/session`)
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ login: owner.login })
  })

  it('goes straight to return_to when a session exists', async () => {
    const browser = await signIn()
    vi.mocked(globalThis.fetch).mockClear()
    const response = await browser.fetch(`${origin}/login?return_to=/settings/tokens`)
    expect(response.headers.get('Location')).toBe('/settings/tokens')
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled()
  })

  it('accepts a state only once', async () => {
    const browser = new Browser(call)
    const callbackUrl = await startLogin(browser)
    const cookies = new Map(browser.cookies)
    expect((await browser.fetch(callbackUrl)).status).toBe(302)
    const replay = new Browser(call)
    replay.cookies = cookies
    const response = await replay.fetch(callbackUrl)
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=expired')
    expect(replay.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('rejects a state after ten minutes', async () => {
    const browser = new Browser(call)
    const callbackUrl = await startLogin(browser)
    laterBy(601)
    const response = await browser.fetch(callbackUrl)
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=expired')
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('rejects a state from another browser', async () => {
    const callbackUrl = await startLogin(new Browser(call))
    const other = new Browser(call)
    const response = await other.fetch(callbackUrl)
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=other_browser')
    expect(other.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('denies a GitHub user whose numeric ID is not allowed, even with the owner login', async () => {
    githubUser = { id: 2002, login: owner.login }
    const browser = new Browser(call)
    const response = await browser.fetch(await startLogin(browser))
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=not_allowed')
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('denies the sign-in when the user cancels at GitHub', async () => {
    const browser = new Browser(call)
    const callbackUrl = new URL(await startLogin(browser))
    callbackUrl.searchParams.delete('code')
    callbackUrl.searchParams.set('error', 'access_denied')
    const response = await browser.fetch(callbackUrl.href)
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=cancelled')
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it.each([
    'https://evil.example/settings/tokens',
    '//evil.example/settings/tokens',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    '/.//evil.example',
    '/a/..//evil.example',
    '/%2e//evil.example',
    'javascript:alert(1)',
    'tokens',
    '',
  ])('rejects return_to %j with the sign-in error page instead of a redirect to it', async (returnTo) => {
    const response = await call(`${origin}/login?return_to=${encodeURIComponent(returnTo)}`)
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=return_to')
    expect((await env.OAUTH_KV.list({ prefix: 'kioku-login:' })).keys).toEqual([])
  })

  it('rejects a return_to that normalizes to another host for a signed-in browser too', async () => {
    const browser = await signIn()
    const response = await browser.fetch(`${origin}/login?return_to=${encodeURIComponent('/.//evil.example')}`)
    expect(response.headers.get('Location')).toBe('/sign-in-error?reason=return_to')
  })
})

describe('token storage', () => {
  it('stores only the hash of a new token, with the record and a KV expiry at expiresAt', async () => {
    const token = await createPat(await signIn(), { name: 'claude-code hooks', expires_in_days: 30 })
    expect(token).toMatch(tokenPattern)
    const keys = await storedTokens()
    expect(keys).toHaveLength(1)
    const [key] = keys
    expect(key?.name).toMatch(/^kioku-pat:[0-9a-f]{64}$/)
    expect(key?.metadata).toMatchObject({
      name: 'claude-code hooks',
      scopes: ['memory:read', 'memory:write'],
    })
    expect(key?.metadata).not.toHaveProperty('vaults')
    const record = await env.OAUTH_KV.get<{ createdAt: number, expiresAt: number }>(key?.name ?? '', 'json')
    expect(record?.expiresAt).toBe((record?.createdAt ?? 0) + 30 * daySeconds)
    expect(key?.expiration).toBe(record?.expiresAt)
    expect(await kvDump()).not.toContain(token)
    expect(await kvDump()).not.toContain(token.slice('kioku_pat_'.length))
  })

  it('defaults the expiry to 90 days', async () => {
    await createPat(await signIn())
    const [key] = await storedTokens()
    const record = await env.OAUTH_KV.get<{ createdAt: number, expiresAt: number }>(key?.name ?? '', 'json')
    expect(record?.expiresAt).toBe((record?.createdAt ?? 0) + 90 * daySeconds)
  })
})

describe('/mcp with a personal access token', () => {
  it('runs memory_status with the token scopes, ID and name', async () => {
    const token = await createPat(await signIn(), {
      name: 'Claude Code hook token',
      scopes: ['memory:write'],
    })
    const [key] = await storedTokens()
    expect(await memoryStatus(token)).toEqual({
      githubId: owner.id,
      login: owner.login,
      scopes: ['memory:write'],
      clientId: `pat:${key?.metadata?.id}`,
      clientName: 'Claude Code hook token',
      notes: { active: 0, superseded: 0, archived: 0 },
      waiting_for_vectors: 0,
      collections: [],
    })
  })

  it('accepts a token whose record is from before Kioku had one vault, with a vaults field', async () => {
    const token = await createPat(await signIn(), {
      scopes: ['memory:read'],
    })
    const [key] = await storedTokens()
    const record = await env.OAUTH_KV.get<{ id: string, expiresAt: number }>(key!.name, 'json')
    const old = {
      ...record!,
      vaults: ['personal'],
    }
    await env.OAUTH_KV.put(key!.name, JSON.stringify(old), { expiration: old.expiresAt, metadata: old })

    expect(await memoryStatus(token)).toMatchObject({
      clientId: `pat:${old.id}`,
      scopes: ['memory:read'],
    })
    const context = await call(`${origin}/api/context`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(context.status).toBe(200)
  })

  it.each([
    [
      'a tampered token',
      (token: string) => token.slice(0, -1) + (token.endsWith('A')
        ? 'B'
        : 'A'),
    ],
    [
      'a random token',
      () => `kioku_pat_${'x'.repeat(43)}`,
    ],
    [
      'the token without its prefix',
      (token: string) => token.slice('kioku_pat_'.length),
    ],
    [
      'the stored hash',
      (_: string, hash: string) => hash,
    ],
  ])('answers 401 with the normal challenge for %s', async (_, change: (token: string, hash: string) => string) => {
    const token = await createPat(await signIn())
    const [key] = await storedTokens()
    const response = await mcpCall(change(token, key?.name.slice('kioku-pat:'.length) ?? ''), 'tools/list')
    expect(response.status).toBe(401)
    const challenge = response.headers.get('WWW-Authenticate') ?? ''
    expect(challenge).toContain('error="invalid_token"')
    expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`)
  })

  it('answers 401 once the token has expired', async () => {
    const token = await createPat(await signIn(), { expires_in_days: 7 })
    laterBy(7 * daySeconds - 60)
    expect((await mcpCall(token, 'tools/list')).status).toBe(200)
    laterBy(7 * daySeconds + 1)
    expect((await mcpCall(token, 'tools/list')).status).toBe(401)
  })

  it('answers 401 once the owner leaves the allowlist', async () => {
    const token = await createPat(await signIn())
    const previous = testEnv.ALLOWED_GITHUB_IDS
    testEnv.ALLOWED_GITHUB_IDS = '42'
    try {
      expect((await mcpCall(token, 'tools/list')).status).toBe(401)
    }
    finally {
      testEnv.ALLOWED_GITHUB_IDS = previous
    }
  })

  it('writes nothing to KV when a token is used', async () => {
    const token = await createPat(await signIn())
    const before = await kvDump()
    await memoryStatus(token)
    await mcpCall(token, 'tools/list')
    expect(await kvDump()).toBe(before)
  })
})
