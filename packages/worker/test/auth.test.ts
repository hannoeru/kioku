import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listClients } from '../src/api/v1/clients'
import worker from '../src/index'
import { vaultRegistry } from '../src/vault/registry'
import { Browser, s256 } from './fixtures/http'

const origin = env.PUBLIC_ORIGIN
const resource = `${origin}/mcp`
const claudeCallback = 'https://claude.ai/api/mcp/auth_callback'
const githubToken = 'ghu_never_leaks_0123456789'
const owner = { id: 1001, login: 'owner' }

const testEnv = {
  ...env,
  GITHUB_CLIENT_ID: 'Iv1.test-client',
  GITHUB_CLIENT_SECRET: 'github-client-secret',
  COOKIE_SECRET: 'a-cookie-secret-that-is-long-enough-for-hmac',
  ALLOWED_GITHUB_IDS: '',
}

let githubUser: { id: number, login: string } = owner
let githubChallenges = new Map<string, string>()
const seen: string[] = []

async function call(input: string, init?: RequestInit): Promise<Response> {
  const ctx = createExecutionContext()
  const response = await worker.fetch(new Request(input, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  const body = await response.clone().text()
  seen.push(body, JSON.stringify([...response.headers]))
  return response
}

function mockOutboundFetch(cimdDocuments: Record<string, unknown> = {}) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.href === 'https://github.com/login/oauth/access_token') {
      const form = await request.formData()
      const challenge = githubChallenges.get(String(form.get('code') ?? ''))
      const verifier = String(form.get('code_verifier') ?? '')
      if (form.get('client_secret') !== testEnv.GITHUB_CLIENT_SECRET || !challenge || challenge !== await s256(verifier))
        return Response.json({ error: 'bad_verification_code' })
      return Response.json({ access_token: githubToken, token_type: 'bearer' })
    }
    if (url.href === 'https://api.github.com/user') {
      if (request.headers.get('Authorization') !== `Bearer ${githubToken}` || !request.headers.get('User-Agent'))
        return new Response('Unauthorized', { status: 401 })
      return Response.json(githubUser)
    }
    const document = cimdDocuments[url.href]
    if (document) {
      return Response.json(document, {
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    throw new Error(`Unexpected outbound fetch to ${url.href}`)
  })
}

async function clearKv() {
  const { keys } = await env.OAUTH_KV.list()
  await Promise.all(keys.map(key => env.OAUTH_KV.delete(key.name)))
}

async function allKvValues(): Promise<string[]> {
  const { keys } = await env.OAUTH_KV.list()
  return Promise.all(keys.map(async key => `${key.name}=${await env.OAUTH_KV.get(key.name)}`))
}

async function registerClient(redirectUri = claudeCallback, clientName = 'Test <b>client</b>'): Promise<string> {
  const response = await call(`${origin}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  })
  expect(response.status).toBe(201)
  const body = await response.json<{ client_id: string }>()
  return body.client_id
}

interface Authorization {
  clientId: string
  redirectUri: string
  verifier: string
  state: string
}

async function startAuthorization(browser: Browser, clientId: string, redirectUri = claudeCallback, scope = 'memory:read memory:write'): Promise<{ response: Response, authorization: Authorization }> {
  const verifier = crypto.randomUUID() + crypto.randomUUID()
  const state = crypto.randomUUID()
  const url = new URL(`${origin}/authorize`)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state,
    code_challenge: await s256(verifier),
    code_challenge_method: 'S256',
    resource,
  }).toString()
  const response = await browser.fetch(url.href)
  return {
    response,
    authorization: {
      clientId,
      redirectUri,
      verifier,
      state,
    },
  }
}

function consentHandle(page: string): string {
  const handle = /name="handle" value="([^"]+)"/.exec(page)?.[1]
  if (!handle)
    throw new Error('consent page has no handle')
  return handle
}

function tickedVaults(page: string): string[] {
  return [
    ...page.matchAll(/name="vault" value="([^"]+)" checked/g),
  ].map(match => match[1]!)
}

async function submitConsent(browser: Browser, page: string, decision: 'approve' | 'deny', scopes = ['memory:read', 'memory:write'], vaults = tickedVaults(page)): Promise<Response> {
  const form = new URLSearchParams({
    handle: consentHandle(page),
    decision,
  })
  for (const scope of scopes)
    form.append('scope', scope)
  for (const vault of vaults)
    form.append('vault', vault)
  return browser.fetch(`${origin}/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  })
}

async function signInAtGithub(browser: Browser, githubRedirect: Response): Promise<Response> {
  const location = new URL(githubRedirect.headers.get('Location') ?? '')
  expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize')
  const code = `github-code-${crypto.randomUUID()}`
  githubChallenges.set(code, location.searchParams.get('code_challenge') ?? '')
  return browser.fetch(`${origin}/oauth/github/callback?code=${code}&state=${location.searchParams.get('state')}`)
}

function clientRedirect(response: Response, authorization: Authorization): URLSearchParams {
  expect(response.status).toBe(302)
  const location = new URL(response.headers.get('Location') ?? '')
  expect(location.origin + location.pathname).toBe(authorization.redirectUri)
  expect(location.searchParams.get('state')).toBe(authorization.state)
  return location.searchParams
}

async function exchangeCode(authorization: Authorization, code: string) {
  const response = await call(`${origin}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: authorization.redirectUri,
      client_id: authorization.clientId,
      code_verifier: authorization.verifier,
      resource,
    }),
  })
  return response
}

async function fullSignIn(browser: Browser, clientId: string, redirectUri = claudeCallback) {
  const { response: consent, authorization } = await startAuthorization(browser, clientId, redirectUri)
  expect(consent.status).toBe(200)
  const githubRedirect = await submitConsent(browser, await consent.text(), 'approve')
  const callback = await signInAtGithub(browser, githubRedirect)
  const code = clientRedirect(callback, authorization).get('code') ?? ''
  const tokens = await (await exchangeCode(authorization, code)).json<{ access_token: string, refresh_token: string, scope: string }>()
  return { authorization, tokens }
}

async function mcpCall(accessToken: string, method: string, params: unknown = {}): Promise<Response> {
  return call(resource, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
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

function oauthHelpers() {
  return getOAuthApi({
    apiRoute: '/mcp',
    apiHandler: {
      fetch: () => new Response(null),
    },
    defaultHandler: {
      fetch: () => new Response(null),
    },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
    },
  }, testEnv)
}

async function writeNote(accessToken: string, title: string, source?: Record<string, string>): Promise<any> {
  const written = await rpcResult(await mcpCall(accessToken, 'tools/call', {
    name: 'memory_write',
    arguments: {
      title,
      body: 'Body.',
      type: 'fact',
      on_duplicate: 'create',
      ...(source && { source }),
    },
  }))
  const id = written.result.structuredContent.id
  const read = await rpcResult(await mcpCall(accessToken, 'tools/call', {
    name: 'memory_read',
    arguments: {
      ids: [id],
    },
  }))
  return read.result.structuredContent.notes[0].source
}

async function rpcResult(response: Response): Promise<any> {
  const text = await response.text()
  const json = response.headers.get('Content-Type')?.includes('text/event-stream')
    ? text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).at(-1)
    : text
  return JSON.parse(json ?? 'null')
}

beforeEach(async () => {
  await clearKv()
  githubUser = owner
  githubChallenges = new Map()
  seen.length = 0
  testEnv.ALLOWED_GITHUB_IDS = `${owner.id}, 42`
  mockOutboundFetch()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('dynamic client registration flow', () => {
  it('registers, shows consent, signs in with GitHub, exchanges the code and calls memory_status', async () => {
    const clientId = await registerClient()
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, clientId)
    expect(consent.status).toBe(200)
    expect(consent.headers.get('X-Frame-Options')).toBe('DENY')
    const page = await consent.text()
    expect(page).toContain('Test &lt;b&gt;client&lt;/b&gt;')
    expect(page).not.toContain('<b>client</b>')
    expect(page).toContain('Not verified')
    expect(page).toContain('claude.ai')
    expect(page).toContain('memory:read')
    expect(page).toContain('memory:write')
    expect(page).toContain('personal')
    expect(page).not.toContain('Warning:')

    const githubRedirect = await submitConsent(browser, page, 'approve')
    expect(githubRedirect.status).toBe(302)
    const github = new URL(githubRedirect.headers.get('Location') ?? '')
    expect(github.searchParams.get('client_id')).toBe(testEnv.GITHUB_CLIENT_ID)
    expect(github.searchParams.get('redirect_uri')).toBe(`${origin}/oauth/github/callback`)
    expect(github.searchParams.get('state')).toMatch(/^[\w-]{40,}$/)
    expect(github.searchParams.get('code_challenge_method')).toBe('S256')

    const callback = await signInAtGithub(browser, githubRedirect)
    const params = clientRedirect(callback, authorization)
    expect(params.get('iss')).toBe(origin)
    expect(browser.cookies.has('__Host-kioku_session')).toBe(true)
    const sessionCookie = callback.headers.getSetCookie().find(cookie => cookie.startsWith('__Host-kioku_session='))
    expect(sessionCookie).toMatch(/Max-Age=43200/)
    expect(sessionCookie).toMatch(/Secure/)
    expect(sessionCookie).toMatch(/HttpOnly/)
    expect(sessionCookie).toMatch(/SameSite=Lax/)

    const tokenResponse = await exchangeCode(authorization, params.get('code') ?? '')
    expect(tokenResponse.status).toBe(200)
    const tokens = await tokenResponse.json<{ access_token: string, refresh_token: string, scope: string, resource: string }>()
    expect(tokens.scope).toBe('memory:read memory:write')
    expect(tokens.resource).toBe(resource)
    expect(tokens.refresh_token).toBeTruthy()

    const result = await rpcResult(await mcpCall(tokens.access_token, 'tools/call', { name: 'memory_status', arguments: {} }))
    expect(result.result.structuredContent).toEqual({
      githubId: owner.id,
      login: owner.login,
      scopes: ['memory:read', 'memory:write'],
      clientId,
      clientName: 'Test <b>client</b>',
      vaults: [
        {
          name: 'personal',
          description: '',
          notes: { active: 0, superseded: 0, archived: 0 },
          waiting_for_vectors: 0,
          collections: [],
        },
      ],
    })
    expect(result.result.content[0].text).toContain('owner')
    expect(result.result.content[0].text).toContain('Client: "Test <b>client</b>".')
  })

  it('advertises memory_status as a read-only tool with an output schema', async () => {
    const { tokens } = await fullSignIn(new Browser(call), await registerClient())
    const listed = await rpcResult(await mcpCall(tokens.access_token, 'tools/list'))
    const status = listed.result.tools.find((tool: { name: string }) => tool.name === 'memory_status')
    expect(status.annotations.readOnlyHint).toBe(true)
    expect(Object.keys(status.outputSchema.properties)).toEqual([
      'githubId',
      'login',
      'scopes',
      'clientId',
      'clientName',
      'clientDomain',
      'vaults',
    ])
  })

  it('lists input schemas that OpenAI function calling accepts: no \\p{} regex classes and no number bounds above 2^31 - 1', async () => {
    const { tokens } = await fullSignIn(new Browser(call), await registerClient())
    const listed = await rpcResult(await mcpCall(tokens.access_token, 'tools/list'))
    const problems: string[] = []
    const walk = (value: unknown, path: string): void => {
      if (Array.isArray(value))
        return value.forEach((item, index) => walk(item, `${path}[${index}]`))
      if (typeof value !== 'object' || value === null)
        return
      for (const [key, child] of Object.entries(value)) {
        if (key === 'pattern' && typeof child === 'string' && /\\p\{/i.test(child))
          problems.push(`${path}.${key}`)
        if (typeof child === 'number' && Math.abs(child) > 2_147_483_647)
          problems.push(`${path}.${key}`)
        walk(child, `${path}.${key}`)
      }
    }
    for (const tool of listed.result.tools as { name: string, inputSchema: unknown }[])
      walk(tool.inputSchema, tool.name)
    expect(problems).toEqual([])
  })

  it('rejects a code exchange without the right PKCE verifier', async () => {
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const callback = await signInAtGithub(browser, await submitConsent(browser, await consent.text(), 'approve'))
    const code = clientRedirect(callback, authorization).get('code') ?? ''
    const response = await exchangeCode({ ...authorization, verifier: 'wrong-verifier-wrong-verifier-wrong-verifier' }, code)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_grant' })
  })

  it('rotates refresh tokens and revokes access tokens', async () => {
    const clientId = await registerClient()
    const { tokens } = await fullSignIn(new Browser(call), clientId)
    const refresh = async (refreshToken: string) => call(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }),
    })
    const first = await (await refresh(tokens.refresh_token)).json<{ access_token: string, refresh_token: string }>()
    expect(first.refresh_token).not.toBe(tokens.refresh_token)
    const second = await (await refresh(first.refresh_token)).json<{ access_token: string, refresh_token: string }>()
    expect(second.refresh_token).toBeTruthy()
    expect((await refresh(tokens.refresh_token)).status).toBe(400)

    const revoked = await call(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: second.access_token, client_id: clientId }),
    })
    expect(revoked.status).toBe(200)
    expect((await mcpCall(second.access_token, 'tools/list')).status).toBe(401)
  })

  it('answers 401 invalid_token on /mcp, with the challenge of an unknown token, once the GitHub ID leaves the allowlist', async () => {
    const { tokens } = await fullSignIn(new Browser(call), await registerClient())
    expect((await mcpCall(tokens.access_token, 'tools/list')).status).toBe(200)
    const unknown = await mcpCall(`${tokens.access_token.split(':').slice(0, 2).join(':')}:forged`, 'tools/list')
    testEnv.ALLOWED_GITHUB_IDS = '42'
    const response = await mcpCall(tokens.access_token, 'tools/list')
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'invalid_token' })
    expect(response.headers.get('WWW-Authenticate')).toBe(unknown.headers.get('WWW-Authenticate'))
  })

  it('refuses a refresh with invalid_grant and revokes the grant once the GitHub ID leaves the allowlist', async () => {
    const clientId = await registerClient()
    const { tokens } = await fullSignIn(new Browser(call), clientId)
    const refresh = async () => call(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }),
    })
    testEnv.ALLOWED_GITHUB_IDS = '42'
    const refused = await refresh()
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ error: 'invalid_grant' })
    testEnv.ALLOWED_GITHUB_IDS = String(owner.id)
    expect((await refresh()).status).toBe(400)
    expect((await mcpCall(tokens.access_token, 'tools/list')).status).toBe(401)
  })

  it('answers a token without memory:read with insufficient_scope', async () => {
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const callback = await signInAtGithub(browser, await submitConsent(browser, await consent.text(), 'approve', []))
    const tokens = await (await exchangeCode(authorization, clientRedirect(callback, authorization).get('code') ?? '')).json<{ access_token: string }>()
    const response = await mcpCall(tokens.access_token, 'tools/list')
    expect(response.status).toBe(403)
    expect(response.headers.get('WWW-Authenticate')).toContain('error="insufficient_scope"')
    expect(response.headers.get('WWW-Authenticate')).toContain('scope="memory:read"')
  })

  it('accepts memory:admin as covering memory:read', async () => {
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient(), claudeCallback, 'memory:admin')
    const callback = await signInAtGithub(browser, await submitConsent(browser, await consent.text(), 'approve', ['memory:admin']))
    const tokens = await (await exchangeCode(authorization, clientRedirect(callback, authorization).get('code') ?? '')).json<{ access_token: string }>()
    expect((await mcpCall(tokens.access_token, 'tools/list')).status).toBe(200)
  })
})

describe('client names in provenance', () => {
  it('records the registered client name in the source of a written note, and ignores client keys the agent sends', async () => {
    const clientId = await registerClient(claudeCallback, 'Claude')
    const { tokens } = await fullSignIn(new Browser(call), clientId)
    expect(await writeNote(tokens.access_token, 'DCR provenance', {
      url: 'https://example.com',
      client: 'forged',
      client_name: 'Forged',
      client_domain: 'forged.example',
    })).toEqual({
      url: 'https://example.com',
      client: clientId,
      client_name: 'Claude',
    })
  })

  it('removes control characters, collapses whitespace and caps a hostile client name at 80 characters', async () => {
    const hostile = `\u0000 Evil\u0007\n\tApp\u202E\u200B ${'x'.repeat(500)}\r\n`
    const clientId = await registerClient(claudeCallback, hostile)
    const { tokens } = await fullSignIn(new Browser(call), clientId)
    const status = await rpcResult(await mcpCall(tokens.access_token, 'tools/call', { name: 'memory_status', arguments: {} }))
    const expected = `Evil App ${'x'.repeat(71)}`
    expect(expected).toHaveLength(80)
    expect(status.result.structuredContent.clientName).toBe(expected)
    expect((await writeNote(tokens.access_token, 'Hostile provenance')).client_name).toBe(expected)
  })

  it('falls back to the client ID for a grant that has no client name in its props', async () => {
    const clientId = await registerClient()
    const verifier = crypto.randomUUID() + crypto.randomUUID()
    const scope = ['memory:read', 'memory:write']
    const { redirectTo } = await oauthHelpers().completeAuthorization({
      request: {
        responseType: 'code',
        clientId,
        redirectUri: claudeCallback,
        scope,
        state: 'legacy',
        codeChallenge: await s256(verifier),
        codeChallengeMethod: 'S256',
        resource,
      },
      userId: encodeURIComponent(`github:${owner.id}`),
      metadata: {},
      scope,
      props: {
        githubId: owner.id,
        login: owner.login,
        scopes: scope,
        vaults: ['personal'],
      },
    })
    const code = new URL(redirectTo).searchParams.get('code') ?? ''
    const tokens = await (await exchangeCode({
      clientId,
      redirectUri: claudeCallback,
      verifier,
      state: 'legacy',
    }, code)).json<{ access_token: string }>()
    const status = await rpcResult(await mcpCall(tokens.access_token, 'tools/call', { name: 'memory_status', arguments: {} }))
    expect(status.result.structuredContent).toMatchObject({ clientId, clientName: clientId })
    expect(await writeNote(tokens.access_token, 'Legacy provenance')).toEqual({ client: clientId, client_name: clientId })
  })
})

describe('client ID metadata document flow', () => {
  it('resolves the client from its metadata document and shows its domain', async () => {
    const clientId = 'https://client.example/oauth/client-metadata.json'
    const redirectUri = 'https://client.example/callback'
    mockOutboundFetch({
      [clientId]: {
        client_id: clientId,
        client_name: 'Example CIMD client',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    })
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, clientId, redirectUri)
    expect(consent.status).toBe(200)
    const page = await consent.text()
    expect(page).toContain('Example CIMD client')
    expect(page).toContain('Client domain: <strong>client.example</strong>')
    expect(page).not.toContain('Not verified')

    const callback = await signInAtGithub(browser, await submitConsent(browser, page, 'approve'))
    const tokens = await (await exchangeCode(authorization, clientRedirect(callback, authorization).get('code') ?? '')).json<{ access_token: string }>()
    const result = await rpcResult(await mcpCall(tokens.access_token, 'tools/call', { name: 'memory_status', arguments: {} }))
    expect(result.result.structuredContent).toMatchObject({
      clientId,
      clientName: 'Example CIMD client',
      clientDomain: 'client.example',
    })
    expect(result.result.content[0].text).toContain('Client: "Example CIMD client" (verified domain client.example).')
    expect(await writeNote(tokens.access_token, 'CIMD provenance')).toEqual({
      client: clientId,
      client_name: 'Example CIMD client',
      client_domain: 'client.example',
    })
  })

  it('keeps the first device signed in when a second device authorizes the same CIMD client and redirect URI', async () => {
    const clientId = 'https://agent.example/client.json'
    const redirectUri = 'https://agent.example/callback'
    mockOutboundFetch({
      [clientId]: {
        client_id: clientId,
        client_name: 'Example agent',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      },
    })
    const first = await fullSignIn(new Browser(call), clientId, redirectUri)
    const second = await fullSignIn(new Browser(call), clientId, redirectUri)
    const refresh = async (refreshToken: string) => call(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        resource,
      }),
    })
    expect((await refresh(first.tokens.refresh_token)).status).toBe(200)
    expect((await refresh(second.tokens.refresh_token)).status).toBe(200)
    expect(await listClients(oauthHelpers(), { githubId: owner.id, login: owner.login })).toEqual([
      expect.objectContaining({
        clientId,
        clientName: 'Example agent',
        clientDomain: 'agent.example',
        grants: 2,
      }),
    ])
  })

  it('warns when a CIMD client sends access to a loopback host', async () => {
    const clientId = 'https://cli.example/client.json'
    const redirectUri = 'http://127.0.0.1/callback'
    mockOutboundFetch({
      [clientId]: {
        client_id: clientId,
        client_name: 'Local CLI',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      },
    })
    const { response } = await startAuthorization(new Browser(call), clientId, 'http://127.0.0.1:53111/callback')
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('Warning:')
  })
})

describe('allowlist', () => {
  it('denies a GitHub user whose numeric ID is not allowed, even with the owner login', async () => {
    githubUser = { id: 2002, login: owner.login }
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const callback = await signInAtGithub(browser, await submitConsent(browser, await consent.text(), 'approve'))
    const params = clientRedirect(callback, authorization)
    expect(params.get('error')).toBe('access_denied')
    expect(params.get('code')).toBeNull()
    expect(browser.cookies.has('__Host-kioku_session')).toBe(false)
    const { keys } = await env.OAUTH_KV.list({ prefix: 'grant:' })
    expect(keys).toEqual([])
  })

  it('admits nobody when the allowlist is empty', async () => {
    const previous = testEnv.ALLOWED_GITHUB_IDS
    testEnv.ALLOWED_GITHUB_IDS = ''
    try {
      const browser = new Browser(call)
      const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
      const callback = await signInAtGithub(browser, await submitConsent(browser, await consent.text(), 'approve'))
      expect(clientRedirect(callback, authorization).get('error')).toBe('access_denied')
    }
    finally {
      testEnv.ALLOWED_GITHUB_IDS = previous
    }
  })
})

describe('state and redirect URI checks', () => {
  async function approvedGithubRedirect(browser: Browser) {
    const { response: consent } = await startAuthorization(browser, await registerClient())
    const githubRedirect = await submitConsent(browser, await consent.text(), 'approve')
    const location = new URL(githubRedirect.headers.get('Location') ?? '')
    const code = `github-code-${crypto.randomUUID()}`
    githubChallenges.set(code, location.searchParams.get('code_challenge') ?? '')
    return `${origin}/oauth/github/callback?code=${code}&state=${location.searchParams.get('state')}`
  }

  it('rejects a replayed state', async () => {
    const browser = new Browser(call)
    const callbackUrl = await approvedGithubRedirect(browser)
    const cookies = new Map(browser.cookies)
    expect((await browser.fetch(callbackUrl)).status).toBe(302)
    browser.cookies = cookies
    const replay = await browser.fetch(callbackUrl)
    expect(replay.status).toBe(400)
    expect(replay.headers.get('Location')).toBeNull()
  })

  it('stores state for ten minutes and rejects it once expired', async () => {
    const browser = new Browser(call)
    const callbackUrl = await approvedGithubRedirect(browser)
    const { keys } = await env.OAUTH_KV.list({ prefix: 'transaction:' })
    expect(keys).toHaveLength(1)
    const ttl = (keys[0]?.expiration ?? 0) - Math.floor(Date.now() / 1000)
    expect(ttl).toBeGreaterThan(590)
    expect(ttl).toBeLessThanOrEqual(600)
    const upstreamCookie = [
      ...browser.cookies.keys(),
    ].find(name => name.startsWith('__Host-oauth-upstream-'))
    expect(upstreamCookie).toBeDefined()

    await env.OAUTH_KV.delete(keys[0]?.name ?? '')
    const expired = await browser.fetch(callbackUrl)
    expect(expired.status).toBe(400)
    expect(await expired.text()).toContain('expired')
  })

  it('rejects state from another browser', async () => {
    const callbackUrl = await approvedGithubRedirect(new Browser(call))
    const response = await new Browser(call).fetch(callbackUrl)
    expect(response.status).toBe(400)
    expect(await response.text()).toContain('not started in this browser')
  })

  it('rejects a redirect URI that differs by one character without redirecting', async () => {
    const clientId = await registerClient()
    const { response } = await startAuthorization(new Browser(call), clientId, `${claudeCallback.slice(0, -1)}K`)
    expect(response.status).toBe(400)
    expect(response.headers.get('Location')).toBeNull()
  })

  it('offers memory:read and memory:write on the consent page to a client that asks for no scope', async () => {
    const { response } = await startAuthorization(new Browser(call), await registerClient(), claudeCallback, '')
    const scopes = [
      ...(await response.text()).matchAll(/name="scope" value="([^"]+)" checked/g),
    ].map(match => match[1])
    expect(scopes).toEqual(['memory:read', 'memory:write'])
  })

  it('rejects a consent form posted from another browser', async () => {
    const { response: consent } = await startAuthorization(new Browser(call), await registerClient())
    const response = await submitConsent(new Browser(call), await consent.text(), 'approve')
    expect(response.status).toBe(400)
  })
})

describe('consent', () => {
  it('returns access_denied to the client when the user clicks Deny', async () => {
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const denied = await submitConsent(browser, await consent.text(), 'deny')
    const params = clientRedirect(denied, authorization)
    expect(params.get('error')).toBe('access_denied')
    expect(params.get('code')).toBeNull()
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled()
  })

  it('shows consent to a second client with a session, then skips it once approved', async () => {
    const browser = new Browser(call)
    await fullSignIn(browser, await registerClient())
    expect(browser.cookies.has('__Host-kioku_session')).toBe(true)

    const secondClient = await registerClient('https://chatgpt.com/connector/oauth/callback', 'Second client')
    const { response: consent, authorization } = await startAuthorization(browser, secondClient, 'https://chatgpt.com/connector/oauth/callback')
    expect(consent.status).toBe(200)
    const page = await consent.text()
    expect(page).toContain('Second client')
    expect(page).toContain('Signed in as <strong>owner</strong>')

    vi.mocked(globalThis.fetch).mockClear()
    const approved = await submitConsent(browser, page, 'approve')
    expect(clientRedirect(approved, authorization).get('code')).toBeTruthy()
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled()
    expect(browser.cookies.has('__Host-oauth-approvals')).toBe(true)

    const again = await startAuthorization(browser, secondClient, 'https://chatgpt.com/connector/oauth/callback', 'memory:read')
    expect(clientRedirect(again.response, again.authorization).get('code')).toBeTruthy()

    const wider = await startAuthorization(browser, secondClient, 'https://chatgpt.com/connector/oauth/callback', 'memory:read memory:admin')
    expect(wider.response.status).toBe(200)
  })

  it('shows consent again to a client that the owner revoked in the dashboard, and skips it again after a new approval', async () => {
    const browser = new Browser(call)
    const callbackUri = 'https://chatgpt.com/connector/oauth/callback'
    await fullSignIn(browser, await registerClient())
    const client = await registerClient(callbackUri, 'Revoked client')
    const first = await startAuthorization(browser, client, callbackUri)
    clientRedirect(await submitConsent(browser, await first.response.text(), 'approve'), first.authorization)
    const remembered = await startAuthorization(browser, client, callbackUri)
    expect(clientRedirect(remembered.response, remembered.authorization).get('code')).toBeTruthy()

    const session = await (await browser.fetch(`${origin}/api/v1/session`)).json<{ csrfToken: string }>()
    const revoked = await browser.fetch(`${origin}/api/v1/clients/${encodeURIComponent(client)}`, {
      method: 'DELETE',
      headers: { 'Origin': origin, 'X-Kioku-CSRF': session.csrfToken },
    })
    expect(revoked.status).toBe(204)
    expect(browser.cookies.has('__Host-oauth-approvals')).toBe(true)

    const again = await startAuthorization(browser, client, callbackUri)
    expect(again.response.status).toBe(200)
    const page = await again.response.text()
    expect(page).toContain('Revoked client')

    clientRedirect(await submitConsent(browser, page, 'approve'), again.authorization)
    const skipped = await startAuthorization(browser, client, callbackUri)
    expect(clientRedirect(skipped.response, skipped.authorization).get('code')).toBeTruthy()
  })

  it('names the client in the grant metadata, so the dashboard can list it', async () => {
    const browser = new Browser(call)
    const client = await registerClient(claudeCallback, 'Named client')
    await fullSignIn(browser, client)
    const { items } = await oauthHelpers().listUserGrants(encodeURIComponent(`github:${owner.id}`))
    expect(items.find(grant => grant.clientId === client)?.metadata).toEqual({ clientName: 'Named client' })
  })

  it('offers every registered vault with the default ticked, and grants exactly the ticked vaults with the first as the default', async () => {
    await vaultRegistry(env).create('work')
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const page = await consent.text()
    expect(page).toContain('name="vault" value="personal" checked> personal (default)')
    expect(page).toContain('name="vault" value="work"> work')

    const githubRedirect = await submitConsent(browser, page, 'approve', ['memory:read'], ['work', 'personal'])
    const callback = await signInAtGithub(browser, githubRedirect)
    const code = clientRedirect(callback, authorization).get('code') ?? ''
    const tokens = await (await exchangeCode(authorization, code)).json<{ access_token: string }>()

    const summary = await oauthHelpers().unwrapToken<{ vaults: string[] }>(tokens.access_token)
    expect(summary?.grant.props.vaults).toEqual(['personal', 'work'])
    const status = await rpcResult(await mcpCall(tokens.access_token, 'tools/call', { name: 'memory_status', arguments: {} }))
    expect(status.result.structuredContent.vaults.map((vault: { name: string }) => vault.name)).toEqual(['personal', 'work'])
  })

  it('gives a client that the owner allowed only work no access to personal', async () => {
    await vaultRegistry(env).create('work')
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const githubRedirect = await submitConsent(browser, await consent.text(), 'approve', ['memory:read'], ['work'])
    const code = clientRedirect(await signInAtGithub(browser, githubRedirect), authorization).get('code') ?? ''
    const { access_token } = await (await exchangeCode(authorization, code)).json<{ access_token: string }>()

    const personal = await rpcResult(await mcpCall(access_token, 'tools/call', {
      name: 'memory_list',
      arguments: { vault: 'personal' },
    }))
    expect(personal.result.isError).toBe(true)
    expect(personal.result.content[0].text).toContain('vault "personal" is not available')
    const work = await rpcResult(await mcpCall(access_token, 'tools/call', { name: 'memory_list', arguments: {} }))
    expect(work.result.structuredContent.vault).toBe('work')
  })

  it('refuses an approval with no vault ticked and keeps the consent page usable', async () => {
    const browser = new Browser(call)
    const { response: consent, authorization } = await startAuthorization(browser, await registerClient())
    const page = await consent.text()
    const refused = await submitConsent(browser, page, 'approve', ['memory:read'], [])
    expect(refused.status).toBe(400)
    expect(await refused.text()).toContain('Tick at least one vault')

    const githubRedirect = await submitConsent(browser, page, 'approve')
    expect(clientRedirect(await signInAtGithub(browser, githubRedirect), authorization).get('code')).toBeTruthy()
  })

  it('remembers an approval of the default vault alone, not of two vaults, and asks again after the default changes', async () => {
    await vaultRegistry(env).create('work')
    const browser = new Browser(call)
    await fullSignIn(browser, await registerClient())
    const callbackUri = 'https://chatgpt.com/connector/oauth/callback'
    const client = await registerClient(callbackUri, 'Vault client')

    const both = await startAuthorization(browser, client, callbackUri)
    clientRedirect(await submitConsent(browser, await both.response.text(), 'approve', undefined, ['personal', 'work']), both.authorization)
    const afterBoth = await startAuthorization(browser, client, callbackUri)
    expect(afterBoth.response.status, 'two vaults are not remembered').toBe(200)

    clientRedirect(await submitConsent(browser, await afterBoth.response.text(), 'approve', undefined, ['personal']), afterBoth.authorization)
    const remembered = await startAuthorization(browser, client, callbackUri)
    const code = clientRedirect(remembered.response, remembered.authorization).get('code') ?? ''
    const { access_token } = await (await exchangeCode(remembered.authorization, code)).json<{ access_token: string }>()
    expect((await oauthHelpers().unwrapToken<{ vaults: string[] }>(access_token))?.grant.props.vaults).toEqual(['personal'])

    await vaultRegistry(env).setDefault('work')
    const moved = await startAuthorization(browser, client, callbackUri)
    expect(moved.response.status, 'a new default vault shows consent again').toBe(200)
    expect(await moved.response.text()).toContain('name="vault" value="work" checked> work (default)')
  })

  it('ignores a session cookie signed with another secret', async () => {
    const browser = new Browser(call)
    await fullSignIn(browser, await registerClient())
    const previous = testEnv.COOKIE_SECRET
    testEnv.COOKIE_SECRET = 'another-cookie-secret-that-is-long-enough'
    try {
      const { response } = await startAuthorization(browser, await registerClient())
      expect(await response.text()).toContain('After you allow, you sign in with GitHub.')
    }
    finally {
      testEnv.COOKIE_SECRET = previous
    }
  })
})

describe('gitHub token handling', () => {
  it('never puts the GitHub token in a response, a prop or KV', async () => {
    const clientId = await registerClient()
    const browser = new Browser(call)
    const { tokens } = await fullSignIn(browser, clientId)
    await mcpCall(tokens.access_token, 'tools/call', { name: 'memory_status', arguments: {} })

    expect(seen.join('\n')).not.toContain(githubToken)
    expect((await allKvValues()).join('\n')).not.toContain(githubToken)
    expect([
      ...browser.cookies.values(),
    ].join('\n')).not.toContain(githubToken)

    const helpers = oauthHelpers()
    const summary = await helpers.unwrapToken(tokens.access_token)
    expect(summary?.userId).toBe(encodeURIComponent(`github:${owner.id}`))
    expect(summary?.grant.props).toEqual({
      githubId: owner.id,
      login: owner.login,
      scopes: ['memory:read', 'memory:write'],
      vaults: ['personal'],
      clientName: 'Test <b>client</b>',
    })
  })
})
