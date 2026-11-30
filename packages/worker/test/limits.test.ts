import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { parseSignInConfig } from '../src/auth/config'
import { sessionCookie } from '../src/auth/session'
import { dailyCaps } from '../src/limits/daily'
import { s256 } from './fixtures/http'
import { call, oauthConnection, origin, owner, resource, rpc, testEnv } from './fixtures/mcp'

const dayMs = 24 * 60 * 60 * 1000
const callback = 'https://claude.ai/api/mcp/auth_callback'
let testDay = 0

function ip(): string {
  return `198.51.100.${Math.floor(Math.random() * 250)}-${crypto.randomUUID()}`
}

function register(address = ip()): Promise<Response> {
  return call(`${origin}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': address },
    body: JSON.stringify({
      client_name: 'Limits test',
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
    }),
  })
}

function login(address = ip(), cookie?: string): Promise<Response> {
  return call(`${origin}/login?return_to=%2Fsettings%2Ftokens`, {
    headers: {
      'CF-Connecting-IP': address,
      ...(cookie && { Cookie: cookie }),
    },
  })
}

async function authorize(clientId: string, address = ip()): Promise<Response> {
  const url = new URL(`${origin}/oauth/consent`)
  for (const [key, value] of Object.entries({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: callback,
    scope: 'memory:read',
    state: 'state',
    code_challenge: await s256(`verifier-${crypto.randomUUID()}-${crypto.randomUUID()}`),
    code_challenge_method: 'S256',
    resource,
  })) {
    url.searchParams.set(key, value)
  }
  return call(url.toString(), {
    headers: { 'CF-Connecting-IP': address },
  })
}

async function fillRegistrations(already = 0): Promise<void> {
  for (let index = already; index < dailyCaps.registration; index++)
    expect((await register()).status).toBe(201)
}

beforeEach(() => {
  testDay += 10
  vi.useFakeTimers({
    toFake: ['Date'],
  })
  vi.setSystemTime(Math.ceil(Date.now() / dayMs) * dayMs + testDay * dayMs + 60_000)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('burst limit per address and route', () => {
  it('answers 429 with Retry-After after 10 sign-in starts from one address in a minute', async () => {
    const address = ip()
    for (let index = 0; index < 10; index++)
      expect((await login(address)).status).toBe(302)

    const limited = await login(address)

    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    expect((await login()).status).toBe(302)
  })

  it('answers DCR bursts with the RFC 7591 error shape', async () => {
    const address = ip()
    for (let index = 0; index < 10; index++)
      expect((await register(address)).status).toBe(201)

    const limited = await register(address)

    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    expect(await limited.json()).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'Too many requests from this address. Try again in a minute.',
    })
  })

  it('never limits /oauth/token or /mcp', async () => {
    const address = ip()
    for (let index = 0; index < 15; index++) {
      const token = await call(`${origin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'CF-Connecting-IP': address },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'unknown', client_id: 'unknown' }),
      })
      const mcp = await call(resource, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': address },
      })
      expect(token.status).not.toBe(429)
      expect(mcp.status).toBe(401)
    }
  })
})

describe('daily cap on new client registrations', () => {
  it('refuses the 21st registration of a UTC day, and accepts registrations again the next day', async () => {
    await fillRegistrations()

    const refused = await register()

    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({
      error: 'temporarily_unavailable',
      error_description: 'This server accepts 20 new client registrations per UTC day. Try again after 00:00 UTC.',
    })

    vi.setSystemTime(Date.now() + dayMs)
    expect((await register()).status).toBe(201)
  })

  it('still lets an existing client authorize, exchange a code and call /mcp when the cap is reached', async () => {
    const { client_id } = await (await register()).json<{ client_id: string }>()
    await fillRegistrations(1)
    expect((await register()).status).toBe(429)

    const consent = await authorize(client_id)
    expect(consent.status).toBe(200)
    expect(await consent.json()).toMatchObject({
      kind: 'consent',
      client: { name: 'Limits test' },
    })

    const connection = await oauthConnection(['memory:read'])
    const status = await rpc(connection, 'tools/call', { name: 'memory_status', arguments: {} })
    expect(status.structuredContent.login).toBe(owner.login)
  })
})

describe('daily cap on sign-in starts', () => {
  it('refuses sign-in starts without a session after 100 in a UTC day, but not the signed-in owner', async () => {
    for (let index = 0; index < dailyCaps['sign-in']; index++)
      expect((await login()).status).toBe(302)

    const refused = await login()
    expect(refused.status).toBe(429)
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(Number(refused.headers.get('Retry-After'))).toBeLessThanOrEqual(24 * 60 * 60)
    expect(await refused.text()).toBe('This server accepts 100 new sign-in attempts per UTC day. Try again after 00:00 UTC.')

    const { client_id } = await (await register()).json<{ client_id: string }>()
    const consent = await authorize(client_id)
    expect(consent.status).toBe(429)
    expect(await consent.json()).toEqual({ error: 'rate_limited', message: 'This server accepts 100 new sign-in attempts per UTC day. Try again after 00:00 UTC.' })

    const session = (await sessionCookie(parseSignInConfig(testEnv), owner)).split(';')[0]
    const signedIn = await login(ip(), session)
    expect(signedIn.status).toBe(302)
    expect(signedIn.headers.get('Location')).toBe('/settings/tokens')

    vi.setSystemTime(Date.now() + dayMs)
    expect((await login()).status).toBe(302)
  })
})
