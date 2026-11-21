import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../src/index'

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

class Browser {
  cookies = new Map<string, string>()

  async fetch(input: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookies.size > 0)
      headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '))
    const response = await call(input, { ...init, headers })
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = cookie.split(';').map(part => part.trim())
      const separator = pair.indexOf('=')
      const name = pair.slice(0, separator)
      if (attributes.some(attribute => attribute.toLowerCase() === 'max-age=0'))
        this.cookies.delete(name)
      else
        this.cookies.set(name, pair.slice(separator + 1))
    }
    return response
  }
}

async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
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

async function startLogin(browser: Browser, returnTo = '/tokens'): Promise<string> {
  const response = await browser.fetch(`${origin}/login?return_to=${encodeURIComponent(returnTo)}`)
  expect(response.status).toBe(302)
  const github = new URL(response.headers.get('Location') ?? '')
  expect(github.origin + github.pathname).toBe('https://github.com/login/oauth/authorize')
  const code = `github-code-${crypto.randomUUID()}`
  githubChallenges.set(code, github.searchParams.get('code_challenge') ?? '')
  return `${origin}/oauth/github/callback?code=${code}&state=${encodeURIComponent(github.searchParams.get('state') ?? '')}`
}

async function signIn(browser = new Browser()): Promise<Browser> {
  const callback = await browser.fetch(await startLogin(browser))
  expect(callback.status).toBe(302)
  expect(callback.headers.get('Location')).toBe('/tokens')
  return browser
}

function csrfFrom(page: string): string {
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1]
  if (!csrf)
    throw new Error('page has no CSRF token')
  return csrf
}

async function postForm(browser: Browser, path: string, fields: [string, string][], headers: Record<string, string> = { Origin: origin }): Promise<Response> {
  return browser.fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields),
  })
}

interface CreateOptions {
  name?: string
  scopes?: string[]
  vaults?: string[]
  days?: string
}

async function submitCreate(browser: Browser, { name = 'hooks', scopes = ['memory:read', 'memory:write'], vaults = ['personal'], days }: CreateOptions = {}): Promise<Response> {
  const csrf = csrfFrom(await (await browser.fetch(`${origin}/tokens`)).text())
  const fields: [string, string][] = [
    ['csrf', csrf],
    ['name', name],
  ]
  for (const scope of scopes)
    fields.push(['scope', scope])
  for (const vault of vaults)
    fields.push(['vault', vault])
  if (days)
    fields.push(['expires_in_days', days])
  return postForm(browser, '/tokens', fields)
}

async function createPat(browser: Browser, options?: CreateOptions): Promise<string> {
  const response = await submitCreate(browser, options)
  expect(response.status).toBe(200)
  const token = tokenPattern.exec(await response.text())?.[0]
  if (!token)
    throw new Error('the page shows no new token')
  return token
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

async function whoami(token: string): Promise<any> {
  const response = await mcpCall(token, 'tools/call', { name: 'whoami', arguments: {} })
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
  it('redirects /tokens to /login when there is no session', async () => {
    const response = await call(`${origin}/tokens`)
    expect(response.status).toBe(302)
    expect(response.headers.get('Location')).toBe('/login?return_to=/tokens')
  })

  it('signs in through GitHub with PKCE and a browser-bound state, then returns to return_to', async () => {
    const browser = new Browser()
    const login = await browser.fetch(`${origin}/login?return_to=${encodeURIComponent('/tokens?tab=all')}`)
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
    expect(callback.headers.get('Location')).toBe('/tokens?tab=all')
    expect(browser.cookies.has('__Host-kioku_session')).toBe(true)
    expect(browser.cookies.has('__Host-kioku_login')).toBe(false)
    expect((await env.OAUTH_KV.list({ prefix: 'kioku-login:' })).keys).toEqual([])

    expect(seen.join('\n')).not.toContain(githubToken)
    expect(await kvDump()).not.toContain(githubToken)
    const page = await browser.fetch(`${origin}/tokens`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Signed in as <strong>owner</strong>')
  })

  it('goes straight to return_to when a session exists', async () => {
    const browser = await signIn()
    vi.mocked(globalThis.fetch).mockClear()
    const response = await browser.fetch(`${origin}/login?return_to=/tokens`)
    expect(response.headers.get('Location')).toBe('/tokens')
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled()
  })

  it('accepts a state only once', async () => {
    const browser = new Browser()
    const callbackUrl = await startLogin(browser)
    const cookies = new Map(browser.cookies)
    expect((await browser.fetch(callbackUrl)).status).toBe(302)
    const replay = new Browser()
    replay.cookies = cookies
    const response = await replay.fetch(callbackUrl)
    expect(response.status).toBe(400)
    expect(response.headers.get('Location')).toBeNull()
    expect(replay.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('rejects a state after ten minutes', async () => {
    const browser = new Browser()
    const callbackUrl = await startLogin(browser)
    laterBy(601)
    const response = await browser.fetch(callbackUrl)
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('expired')
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('rejects a state from another browser', async () => {
    const callbackUrl = await startLogin(new Browser())
    const other = new Browser()
    const response = await other.fetch(callbackUrl)
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('not started in this browser')
    expect(other.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('denies a GitHub user whose numeric ID is not allowed, even with the owner login', async () => {
    githubUser = { id: 2002, login: owner.login }
    const browser = new Browser()
    const response = await browser.fetch(await startLogin(browser))
    expect(response.status).toBe(403)
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it('denies the sign-in when the user cancels at GitHub', async () => {
    const browser = new Browser()
    const callbackUrl = new URL(await startLogin(browser))
    callbackUrl.searchParams.delete('code')
    callbackUrl.searchParams.set('error', 'access_denied')
    const response = await browser.fetch(callbackUrl.href)
    expect(response.status).toBe(403)
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
  })

  it.each([
    'https://evil.example/tokens',
    '//evil.example/tokens',
    '/\\evil.example',
    '\\\\evil.example',
    '/\t/evil.example',
    'javascript:alert(1)',
    'tokens',
    '',
  ])('rejects return_to %j without redirecting', async (returnTo) => {
    const response = await call(`${origin}/login?return_to=${encodeURIComponent(returnTo)}`)
    expect(response.status).toBe(400)
    expect(response.headers.get('Location')).toBeNull()
    expect((await env.OAUTH_KV.list({ prefix: 'kioku-login:' })).keys).toEqual([])
  })
})

describe('tokens page', () => {
  it('is not cacheable or framable', async () => {
    const browser = await signIn()
    const response = await browser.fetch(`${origin}/tokens`)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Content-Security-Policy')).toContain('frame-ancestors \'none\'')
    expect(response.headers.get('Content-Type')).toContain('text/html')
  })

  it('shows a new token once and stores only its hash with the record and an expiry', async () => {
    const browser = await signIn()
    const response = await submitCreate(browser, { name: 'claude-code hooks', days: '30' })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const page = await response.text()
    const token = tokenPattern.exec(page)?.[0] ?? ''
    expect(token).toBeTruthy()
    expect(page).toContain('cannot show it again')

    const keys = await storedTokens()
    expect(keys).toHaveLength(1)
    const [key] = keys
    expect(key?.name).toMatch(/^kioku-pat:[0-9a-f]{64}$/)
    expect(key?.metadata).toMatchObject({
      name: 'claude-code hooks',
      scopes: ['memory:read', 'memory:write'],
      vaults: ['personal'],
    })
    const record = await env.OAUTH_KV.get<{ createdAt: number, expiresAt: number }>(key?.name ?? '', 'json')
    expect(record?.expiresAt).toBe((record?.createdAt ?? 0) + 30 * daySeconds)
    expect(key?.expiration).toBe(record?.expiresAt)
    expect(await kvDump()).not.toContain(token)
    expect(await kvDump()).not.toContain(token.slice('kioku_pat_'.length))

    const again = await (await browser.fetch(`${origin}/tokens`)).text()
    expect(again).toContain('claude-code hooks')
    expect(again).not.toContain(token)
  })

  it('defaults the expiry to 90 days', async () => {
    const browser = await signIn()
    await createPat(browser)
    const [key] = await storedTokens()
    const record = await env.OAUTH_KV.get<{ createdAt: number, expiresAt: number }>(key?.name ?? '', 'json')
    expect(record?.expiresAt).toBe((record?.createdAt ?? 0) + 90 * daySeconds)
  })

  it('escapes the token name', async () => {
    const browser = await signIn()
    await createPat(browser, { name: '<script>alert(1)</script>' })
    const page = await (await browser.fetch(`${origin}/tokens`)).text()
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(page).not.toContain('<script>')
  })

  it.each([
    [
      { scopes: [] },
      'Choose at least one scope.',
    ],
    [
      {
        scopes: ['memory:everything'],
      },
      '',
    ],
    [
      { vaults: [] },
      'Choose at least one vault.',
    ],
    [
      {
        vaults: ['work'],
      },
      'Choose only your own vaults.',
    ],
    [
      { days: '10' },
      '',
    ],
    [
      { name: '   ' },
      'Give the token a name.',
    ],
  ] satisfies [CreateOptions, string][])('refuses to create a token from %j', async (options, message) => {
    const browser = await signIn()
    const response = await submitCreate(browser, options)
    expect(response.status).toBe(400)
    const page = await response.text()
    expect(page).toContain(message)
    expect(page).not.toMatch(tokenPattern)
    expect(await storedTokens()).toEqual([])
  })

  it('refuses a form post without a session', async () => {
    const response = await call(`${origin}/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Origin': origin },
      body: new URLSearchParams({ name: 'x', scope: 'memory:read', vault: 'personal' }),
    })
    expect(response.status).toBe(401)
  })

  it.each([
    ['no Origin header', {}],
    [
      'another Origin',
      { Origin: 'https://evil.example' },
    ],
    [
      'the string null as Origin',
      { Origin: 'null' },
    ],
  ])('refuses a create with %s', async (_, headers: Record<string, string>) => {
    const browser = await signIn()
    const csrf = csrfFrom(await (await browser.fetch(`${origin}/tokens`)).text())
    const response = await postForm(browser, '/tokens', [
      ['csrf', csrf],
      ['name', 'x'],
      ['scope', 'memory:read'],
      ['vault', 'personal'],
    ], headers)
    expect(response.status).toBe(403)
    expect(await storedTokens()).toEqual([])
  })

  it('refuses a create without the CSRF token or with one from another session', async () => {
    const browser = await signIn()
    const otherCsrf = csrfFrom(await (await (await signIn()).fetch(`${origin}/tokens`)).text())
    const fields: [string, string][] = [
      ['name', 'x'],
      ['scope', 'memory:read'],
      ['vault', 'personal'],
    ]
    expect((await postForm(browser, '/tokens', fields)).status).toBe(403)
    expect((await postForm(browser, '/tokens', [
      ['csrf', otherCsrf],
      ...fields,
    ])).status).toBe(403)
    expect(await storedTokens()).toEqual([])
  })

  it('revokes a token so /mcp refuses it', async () => {
    const browser = await signIn()
    const token = await createPat(browser)
    expect((await mcpCall(token, 'tools/list')).status).toBe(200)
    const page = await (await browser.fetch(`${origin}/tokens`)).text()
    const id = /name="id" value="([^"]+)"/.exec(page)?.[1] ?? ''

    expect((await postForm(browser, '/tokens/revoke', [
      ['id', id],
    ])).status).toBe(403)
    expect(await storedTokens()).toHaveLength(1)

    const revoked = await postForm(browser, '/tokens/revoke', [
      [
        'csrf',
        csrfFrom(page),
      ],
      ['id', id],
    ])
    expect(revoked.status).toBe(303)
    expect(revoked.headers.get('Location')).toBe('/tokens')
    expect(await storedTokens()).toEqual([])
    expect((await mcpCall(token, 'tools/list')).status).toBe(401)
    expect(await (await browser.fetch(`${origin}/tokens`)).text()).toContain('No tokens.')
  })
})

describe('/mcp with a personal access token', () => {
  it('runs whoami with the token scopes, vaults and ID', async () => {
    const token = await createPat(await signIn(), {
      scopes: ['memory:write'],
    })
    const [key] = await storedTokens()
    expect(await whoami(token)).toEqual({
      githubId: owner.id,
      login: owner.login,
      scopes: ['memory:write'],
      vaults: ['personal'],
      clientId: `pat:${key?.metadata?.id}`,
    })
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
    const token = await createPat(await signIn(), { days: '7' })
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
    await whoami(token)
    await mcpCall(token, 'tools/list')
    expect(await kvDump()).toBe(before)
  })
})
