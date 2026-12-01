import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import worker from '../src/index'
import { dailyCaps } from '../src/limits/daily'
import { vaultStub } from '../src/vault/stub'
import { Browser } from './fixtures/http'

const origin = env.PUBLIC_ORIGIN
const breakGlassToken = 'kioku-break-glass-test-token-0123456789abcdef'
const baseEnv = {
  ...env,
  GITHUB_CLIENT_ID: 'Iv1.test-client',
  GITHUB_CLIENT_SECRET: 'github-client-secret',
  COOKIE_SECRET: 'a-cookie-secret-that-is-long-enough-for-hmac',
  ALLOWED_GITHUB_IDS: '1001, 42',
}
const enabledEnv = { ...baseEnv, BREAK_GLASS_TOKEN: breakGlassToken }

const seen: string[] = []
let logs: string[] = []

async function call(input: string, init: RequestInit = {}, testEnv: Env = enabledEnv): Promise<Response> {
  const ctx = createExecutionContext()
  const response = await worker.fetch(new Request(input, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  seen.push(await response.clone().text(), JSON.stringify([...response.headers]))
  return response
}

const recoverUrl = `${origin}/api/recover`

function submit(token: string, headers: Record<string, string> = { Origin: origin }, testEnv: Env = enabledEnv): Promise<Response> {
  return call(recoverUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ token }),
  }, testEnv)
}

function address(): string {
  return `203.0.113.${Math.floor(Math.random() * 250)}-${crypto.randomUUID()}`
}

let lastAuditId = 0

async function auditRows() {
  const { items } = await vaultStub(env).audit({ limit: 100 })
  return items
}

async function breakGlassAudit() {
  return (await auditRows()).filter(item => item.id > lastAuditId && item.op === 'break_glass_sign_in')
}

beforeEach(async () => {
  lastAuditId = Math.max(0, ...(await auditRows()).map(item => item.id))
  logs = []
  for (const level of [
    'log',
    'info',
    'warn',
    'error',
    'debug',
  ] as const)
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(JSON.stringify(args)))
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const text of [
    ...seen,
    ...logs,
  ])
    expect(text).not.toContain(breakGlassToken)
  seen.length = 0
})

describe('break-glass sign-in at POST /api/recover', () => {
  it('answers 404 when BREAK_GLASS_TOKEN is not set', async () => {
    const response = await submit(breakGlassToken, { Origin: origin }, baseEnv)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'not_found', message: 'Break-glass sign-in is off on this server.' })
    expect(await breakGlassAudit()).toEqual([])
  })

  it('refuses a wrong token with an uncached 403, sets no session and logs the refusal', async () => {
    const response = await submit(`${breakGlassToken}x`)

    expect(response.status).toBe(403)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await response.json()).toEqual({ error: 'forbidden', message: 'Wrong token.' })
    expect(logs.some(line => line.includes('"result":"wrong_token"'))).toBe(true)
    expect(await breakGlassAudit()).toEqual([])
  })

  it('refuses the correct token in a body that is not JSON, so a cross-site form cannot post it', async () => {
    const response = await call(recoverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Origin': origin },
      body: new URLSearchParams({ token: breakGlassToken }),
    })

    expect(response.status).toBe(403)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await breakGlassAudit()).toEqual([])
  })

  it('refuses a POST from a foreign or missing Origin even with the correct token', async () => {
    for (const headers of <Record<string, string>[]>[
      { Origin: 'https://evil.example' },
      {},
    ]) {
      const response = await submit(breakGlassToken, headers)
      expect(response.status).toBe(403)
      expect(response.headers.getSetCookie()).toEqual([])
    }
    expect(logs.filter(line => line.includes('"result":"foreign_origin"'))).toHaveLength(2)
    expect(await breakGlassAudit()).toEqual([])
  })

  it('signs in the first allowlisted GitHub ID as break-glass, opens /api/v1/session and writes an audit row', async () => {
    const browser = new Browser((input, init) => call(input, init))
    const response = await browser.fetch(recoverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': origin },
      body: JSON.stringify({ token: breakGlassToken }),
    })

    expect(response.status).toBe(204)
    expect(response.headers.getSetCookie()[0]).toMatch(/^__Host-kioku_session=.+; Max-Age=43200; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
    const signedValue = decodeURIComponent(browser.cookies.get('__Host-kioku_session')!)
    expect(JSON.parse(signedValue.slice(0, signedValue.lastIndexOf('.')))).toMatchObject({ kind: 'break-glass' })

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60 * 60 * 1000)
    const session = await browser.fetch(`${origin}/api/v1/session`)
    expect(session.status).toBe(200)
    expect(session.headers.getSetCookie()).toEqual([])
    expect(await session.json()).toMatchObject({
      githubId: 1001,
      login: 'break-glass',
    })
    vi.mocked(Date.now).mockRestore()

    expect(await breakGlassAudit()).toEqual([
      expect.objectContaining({
        op: 'break_glass_sign_in',
        actor_client: 'break-glass',
        actor_name: 'Break-glass sign-in',
        note_id: null,
        summary: 'dashboard session for GitHub ID 1001 from /recover',
      }),
    ])
    expect(logs.some(line => line.includes('"result":"success"'))).toBe(true)
  })

  it('answers 429 after 10 attempts from one address in a minute', async () => {
    const ip = address()
    for (let index = 0; index < 10; index++)
      expect((await submit('wrong-token', { 'Origin': origin, 'CF-Connecting-IP': ip })).status).toBe(403)

    const limited = await submit(breakGlassToken, { 'Origin': origin, 'CF-Connecting-IP': ip })

    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('60')
    expect(await limited.json()).toEqual({ error: 'rate_limited', message: 'Too many requests from this address. Try again in a minute.' })
    expect(limited.headers.getSetCookie()).toEqual([])
  })

  it('accepts the correct token after strangers use up the daily sign-in cap, so recovery stays open', async () => {
    for (let index = 0; index < dailyCaps['sign-in']; index++)
      expect((await call(`${origin}/login`)).status).toBe(302)
    expect((await call(`${origin}/login`)).status).toBe(429)

    const accepted = await submit(breakGlassToken)

    expect(accepted.status).toBe(204)
    expect(accepted.headers.getSetCookie()[0]).toMatch(/^__Host-kioku_session=/)
    expect(await breakGlassAudit()).toHaveLength(1)
  })
})
