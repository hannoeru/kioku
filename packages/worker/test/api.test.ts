import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RETRIEVED_NOTICE } from '../src/mcp/retrieved'
import { createToken } from '../src/tokens/store'
import { call, oauthConnection, origin, owner, patConnection } from './fixtures/mcp'
import { created, note, openVault, testVaultName } from './fixtures/vault'

function getContext(token: string | undefined, query: Record<string, string> = {}): Promise<Response> {
  const url = new URL(`${origin}/api/context`)
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value)
  return call(url.toString(), {
    headers: token === undefined
      ? {}
      : { Authorization: `Bearer ${token}` },
  })
}

const dayMs = 24 * 60 * 60 * 1000

async function seededVault(): Promise<string> {
  const name = testVaultName()
  const vault = openVault(name)
  await created(vault, note('Owner profile', 'The owner writes TypeScript and prefers short answers.', { type: 'preference', pinned: true }))
  await created(vault, note('Weekly review', 'The owner reviews open tasks on Fridays.', { type: 'event' }))
  vi.useFakeTimers({
    toFake: ['Date'],
  })
  vi.setSystemTime(Date.now() - 30 * dayMs)
  await created(vault, note('Kioku primary store', 'Kioku keeps notes in one Durable Object per vault.', { type: 'decision', topic_key: 'kioku/primary-store' }))
  vi.useRealTimers()
  return name
}

afterEach(() => {
  vi.useRealTimers()
})

describe('context endpoint for hooks and scripts', () => {
  it('returns the memory_context Markdown, with the retrieved-content notice, for a read token', async () => {
    const vault = await seededVault()
    const { token } = await patConnection(['memory:read'], [vault])

    const response = await getContext(token)
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(body).toMatch(new RegExp(`^Context from ${vault}: 1 pinned, 1 recent, 0 related\\.`))
    expect(body).toContain('## Pinned\n\n### Owner profile [preference]')
    expect(body).toContain('## Recent\n\n### Weekly review [event]')
    expect(body).not.toContain('Kioku primary store')
    expect(body).toContain(`<<< ${RETRIEVED_NOTICE}`)
    expect(body).toContain('The owner writes TypeScript and prefers short answers.')
    expect(body).toMatch(new RegExp(`id \\w{26} \\| memory://${vault}/preference/owner-profile \\| version 1 \\| updated `))
  })

  it('returns the structured form with format=json, and loads the topic notes as related', async () => {
    const vault = await seededVault()
    const { token } = await patConnection(['memory:read'], [vault])

    const response = await getContext(token, { topic: 'primary store', format: 'json' })
    const body = await response.json<any>()

    expect(response.status).toBe(200)
    expect(body.vaults).toEqual([vault])
    expect(body.pinned.map((item: any) => item.title)).toEqual(['Owner profile'])
    expect(body.related.map((item: any) => item.title)).toEqual(['Kioku primary store'])
    expect(body.related[0].content.notice).toBe(RETRIEVED_NOTICE)
    expect(body.related[0].content.provenance).toMatchObject({ vault, path: 'decision/kioku-primary-store', version: 1 })
  })

  it('treats an empty topic as no topic, so a hook without a project name still gets context', async () => {
    const vault = await seededVault()
    const { token } = await patConnection(['memory:read'], [vault])

    const response = await getContext(token, { topic: ' ', format: 'json' })

    expect(response.status).toBe(200)
    expect((await response.json<any>()).related).toEqual([])
  })

  it('keeps the result inside budget_tokens and counts what did not fit', async () => {
    const vault = testVaultName()
    for (const subject of [
      'Cloudflare Workers',
      'Durable Objects',
      'Queues',
      'Workers AI',
      'R2 storage',
    ])
      await created(openVault(vault), note(`${subject} notes`, `${subject}: ${'the owner reads the limits page before each deploy. '.repeat(20)}`, { on_duplicate: 'create' }))
    const { token } = await patConnection(['memory:read'], [vault])

    const response = await getContext(token, { budget_tokens: '300', format: 'json' })
    const body = await response.json<any>()

    expect(response.status).toBe(200)
    expect(body.budget_tokens).toBe(300)
    expect(body.used_tokens).toBeLessThanOrEqual(300)
    expect(body.omitted).toBeGreaterThan(0)
  })

  it('answers 400 with the tool error when budget_tokens is out of range', async () => {
    const vault = await seededVault()
    const { token } = await patConnection(['memory:read'], [vault])

    const response = await getContext(token, { budget_tokens: '5' })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'invalid_request',
      message: expect.stringContaining('budget_tokens'),
    })
  })

  it('uses the vault in the query when the token has it', async () => {
    const first = testVaultName()
    const second = await seededVault()
    const { token } = await patConnection(['memory:read'], [first, second])

    const response = await getContext(token, { vault: second, format: 'json' })

    expect(response.status).toBe(200)
    expect((await response.json<any>()).vaults).toEqual([second])
  })

  it('answers 403 for a vault that the token does not have', async () => {
    const { token } = await patConnection(['memory:read'], [
      testVaultName(),
    ])

    const response = await getContext(token, { vault: 'someone-else' })

    expect(response.status).toBe(403)
    expect((await response.json<{ message: string }>()).message).toContain('Vault "someone-else" is not available to this token')
  })

  it('answers 401 with no token, a malformed token or an unknown token', async () => {
    for (const token of [undefined, 'not-a-token', `kioku_pat_${'a'.repeat(43)}`]) {
      const response = await getContext(token)
      expect(response.status, String(token)).toBe(401)
      expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="kioku", error="invalid_token"')
    }
  })

  it('answers 401 for an expired token', async () => {
    const { token } = await createToken(env.OAUTH_KV, {
      name: 'expired',
      scopes: ['memory:read'],
      vaults: [
        testVaultName(),
      ],
      expiresInDays: 7,
      owner,
    })
    vi.useFakeTimers({
      toFake: ['Date'],
    })
    vi.setSystemTime(Date.now() + 8 * dayMs)

    expect((await getContext(token)).status).toBe(401)
  })

  it('answers 401 for an OAuth access token, because the route is for scripts and hooks', async () => {
    const { token } = await oauthConnection(['memory:read'])

    expect((await getContext(token)).status).toBe(401)
  })

  it('answers 401 for the token of a user who left the allowlist', async () => {
    const { token } = await createToken(env.OAUTH_KV, {
      name: 'former user',
      scopes: ['memory:read'],
      vaults: [
        testVaultName(),
      ],
      expiresInDays: 7,
      owner: { githubId: 999, login: 'former' },
    })

    expect((await getContext(token)).status).toBe(401)
  })
})
