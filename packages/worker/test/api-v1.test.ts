import type { Dashboard } from './fixtures/session'
import { env } from 'cloudflare:workers'
import { generateSignedCookie } from 'hono/cookie'
import { describe, expect, it, vi } from 'vitest'
import { isClientRevoked } from '../src/auth/revoked'
import { vaultStub } from '../src/vault/stub'
import { Browser } from './fixtures/http'
import { call, oauthConnection, origin, owner, patConnection, rpc, testEnv, tool } from './fixtures/mcp'
import { indexVectors, storeVectors, vectorOf } from './fixtures/semantic'
import { api, dashboard, sessionBrowser } from './fixtures/session'
import { actor, captureJobs, created, holdJobs, note, openVault } from './fixtures/vault'
import { readZip } from './fixtures/zip'

const zeroId = '01J00000000000000000000000'

function unique(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 12)
}

function hex64(): string {
  return crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
}

async function createNote(session: Dashboard, title: string, body: string, extra: Record<string, unknown> = {}): Promise<{ id: string, version: number, path: string }> {
  const response = await api(session, `/notes`, {
    method: 'POST',
    body: {
      title,
      body,
      type: 'fact',
      on_duplicate: 'create',
      ...extra,
    },
  })
  const written = await response.json<{ status: string, id: string, version: number, path: string }>()
  expect(written.status).toBe('created')
  return written
}

async function edit(session: Dashboard, id: string, ifVersion: number, text: string): Promise<any> {
  const response = await api(session, `/notes/${id}`, {
    method: 'PATCH',
    body: {
      if_version: ifVersion,
      ops: [
        { op: 'append', text },
      ],
    },
  })
  expect(response.status).toBe(200)
  return response.json()
}

async function apiError(response: Response, status: number, error: string): Promise<string> {
  expect(response.status).toBe(status)
  expect(response.headers.get('Content-Type')).toMatch(/^application\/json/)
  const body = await response.json<{ error: string, message: string }>()
  expect(body.error).toBe(error)
  expect(body.message).toBeTruthy()
  return body.message
}

const id = zeroId
const readRoutes = [
  '/session',
  `/notes`,
  `/folders`,
  `/search?q=anything`,
  `/graph`,
  `/notes/${id}`,
  `/notes/${id}/versions`,
  `/notes/${id}/versions/1`,
  `/audit`,
  `/status`,
  `/export`,
  '/tokens',
  '/clients',
]
const writeRoutes: [string, string, unknown][] = [
  [
    'POST',
    `/notes`,
    { title: 'A', body: 'B', type: 'fact' },
  ],
  [
    'PATCH',
    `/notes/${id}`,
    {
      if_version: 1,
      ops: [
        { op: 'append', text: 'x' },
      ],
    },
  ],
  [
    'POST',
    `/notes/${id}/restore`,
    { version: 1, if_version: 1 },
  ],
  [
    'POST',
    `/notes/${id}/unarchive`,
    { if_version: 1 },
  ],
  [
    'POST',
    `/notes/${id}/forget`,
    { mode: 'archive', reason: 'test' },
  ],
  [
    'POST',
    '/tokens',
    {
      name: 'n',
      scopes: ['memory:read'],
    },
  ],
  ['DELETE', `/tokens/${crypto.randomUUID()}`, undefined],
  ['POST', '/session/sign-out', undefined],
  ['DELETE', `/clients/${encodeURIComponent('https://example.com/client')}`, undefined],
]

describe('session auth', () => {
  const daySeconds = 24 * 60 * 60
  const sessionUrl = `${origin}/api/v1/session`
  const sessionCookieName = '__Host-kioku_session'

  async function browserWithSession({ login = owner.login, expiresAt, kind, issuedAt }: {
    login?: string
    expiresAt: number
    kind?: 'github'
    issuedAt?: number
  }): Promise<Browser> {
    const cookie = await generateSignedCookie('kioku_session', JSON.stringify({
      sid: crypto.randomUUID(),
      githubId: owner.githubId,
      login,
      expiresAt,
      kind,
      issuedAt,
    }), testEnv.COOKIE_SECRET, { prefix: 'host' })
    const browser = new Browser(call)
    browser.cookies.set(sessionCookieName, cookie.slice(sessionCookieName.length + 1, cookie.indexOf(';')))
    return browser
  }

  it('answers 401 ApiError without a session on every route, and never redirects', async () => {
    for (const path of readRoutes)
      await apiError(await call(`${origin}/api/v1${path}`), 401, 'unauthorized')
    for (const [method, path, body] of writeRoutes) {
      await apiError(await call(`${origin}/api/v1${path}`, {
        method,
        headers: { 'Origin': origin, 'Content-Type': 'application/json' },
        ...(body !== undefined && {
          body: JSON.stringify(body),
        }),
      }), 401, 'unauthorized')
    }
  })

  it('answers 401 for a signed session of a GitHub ID that is not on the allowlist', async () => {
    const browser = await sessionBrowser({ githubId: 42, login: 'stranger' })
    await apiError(await browser.fetch(`${origin}/api/v1/session`), 401, 'unauthorized')
  })

  it('returns the signed-in owner and a CSRF token bound to the session', async () => {
    const browser = await sessionBrowser()
    const response = await browser.fetch(`${origin}/api/v1/session`)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.getSetCookie()).toEqual([])
    const session = await response.json<{ csrfToken: string }>()
    expect(session).toEqual({
      login: owner.login,
      githubId: owner.githubId,
      csrfToken: expect.stringMatching(/^[\w-]{43}$/),
    })
    const other = await dashboard()
    expect(other.csrf).not.toBe(session.csrfToken)
  })

  it.each([
    {
      behavior: 'keeps a GitHub session with more than 7 days left',
      kind: 'github' as const,
      remaining: 604_801,
      refresh: false,
    },
    {
      behavior: 'renews a GitHub session with exactly 7 days left on GET',
      kind: 'github' as const,
      remaining: 604_800,
      refresh: true,
    },
    {
      behavior: 'renews a legacy GitHub session with one hour left on GET',
      remaining: 3600,
      refresh: true,
    },
    {
      behavior: 'keeps a legacy break-glass session with one hour left',
      login: 'break-glass',
      remaining: 3600,
      refresh: false,
    },
  ])('$behavior and never renews on HEAD', async ({ kind, login, remaining, refresh }) => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const browser = await browserWithSession({
        login,
        expiresAt: Math.floor(now / 1000) + remaining,
        kind,
      })
      const value = browser.cookies.get(sessionCookieName)

      const head = await browser.fetch(sessionUrl, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(head.headers.getSetCookie()).toEqual([])

      const response = await browser.fetch(sessionUrl)
      expect(response.status).toBe(200)
      expect(response.headers.getSetCookie()).toEqual(refresh
        ? [
            expect.stringMatching(/^__Host-kioku_session=.+; Max-Age=1209600; Path=\/; HttpOnly; Secure; SameSite=Lax$/),
          ]
        : [])
      expect(browser.cookies.get(sessionCookieName) === value).toBe(!refresh)
      const { csrfToken } = await response.json<{ csrfToken: string }>()
      expect((await api({ browser, csrf: csrfToken }, '/session/sign-out', { method: 'POST' })).status).toBe(204)
      expect(browser.cookies.has(sessionCookieName)).toBe(false)
    }
    finally {
      clock.mockRestore()
    }
  })

  it('limits renewal near day 30 and rejects the old CSRF token with the renewed cookie', async () => {
    const now = Math.floor(Date.now() / 1000)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now * 1000)
    try {
      const browser = await browserWithSession({
        kind: 'github',
        issuedAt: now - 20 * daySeconds,
        expiresAt: now + 8 * daySeconds,
      })
      const initial = await browser.fetch(sessionUrl)
      expect(initial.headers.getSetCookie()).toEqual([])
      const { csrfToken: oldCsrf } = await initial.json<{ csrfToken: string }>()

      clock.mockReturnValue((now + 6 * daySeconds) * 1000)
      const renewed = await browser.fetch(sessionUrl)
      expect(renewed.status).toBe(200)
      expect(renewed.headers.getSetCookie()[0]).toMatch(/; Max-Age=345600;/)
      const { csrfToken } = await renewed.json<{ csrfToken: string }>()
      expect(csrfToken).not.toBe(oldCsrf)
      await apiError(await api({ browser, csrf: oldCsrf }, '/session/sign-out', { method: 'POST' }), 403, 'forbidden')
      expect((await api({ browser, csrf: csrfToken }, '/session/sign-out', { method: 'POST' })).status).toBe(204)
    }
    finally {
      clock.mockRestore()
    }
  })

  it.each(['current', 'legacy'])('stops weekly renewals of a %s GitHub session at the 30-day cap', async (format) => {
    const issuedAt = Math.floor(Date.now() / 1000)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(issuedAt * 1000)
    try {
      const browser = format === 'legacy'
        ? await browserWithSession({ expiresAt: issuedAt + 14 * daySeconds })
        : await sessionBrowser()

      for (const [day, maxAgeDays] of [
        [7, 14],
        [14, 14],
        [21, 9],
      ] as const) {
        clock.mockReturnValue((issuedAt + day * daySeconds) * 1000)
        const response = await browser.fetch(sessionUrl)
        expect(response.status).toBe(200)
        expect(response.headers.getSetCookie()[0]).toContain(`; Max-Age=${maxAgeDays * daySeconds};`)
      }

      clock.mockReturnValue((issuedAt + 28 * daySeconds) * 1000)
      const capped = await browser.fetch(sessionUrl)
      expect(capped.status).toBe(200)
      expect(capped.headers.getSetCookie()).toEqual([])

      clock.mockReturnValue((issuedAt + 30 * daySeconds) * 1000)
      await apiError(await browser.fetch(sessionUrl), 401, 'unauthorized')
    }
    finally {
      clock.mockRestore()
    }
  })

  it('enforces the GitHub session cap when the cookie expiry is later', async () => {
    const now = Math.floor(Date.now() / 1000)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now * 1000)
    try {
      const browser = await browserWithSession({
        kind: 'github',
        issuedAt: now - 29 * daySeconds,
        expiresAt: now + 2 * daySeconds,
      })
      const response = await browser.fetch(sessionUrl)
      expect(response.status).toBe(200)
      expect(response.headers.getSetCookie()).toEqual([])

      clock.mockReturnValue((now + daySeconds) * 1000)
      await apiError(await browser.fetch(sessionUrl), 401, 'unauthorized')
    }
    finally {
      clock.mockRestore()
    }
  })

  it('signs out with 204 and an expired session cookie, so the browser has no session afterwards', async () => {
    const session = await dashboard()
    const response = await api(session, '/session/sign-out', { method: 'POST' })
    expect(response.status).toBe(204)
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^__Host-kioku_session=; Max-Age=0; Path=\/; HttpOnly; Secure; SameSite=Lax$/),
    ])
    expect(session.browser.cookies.has('__Host-kioku_session')).toBe(false)
    await apiError(await api(session, '/session'), 401, 'unauthorized')
  })

  it('answers 403 on every state-changing route without the CSRF header, with a foreign token or from a foreign Origin', async () => {
    const session = await dashboard()
    const other = await dashboard()
    for (const [method, path, body] of writeRoutes) {
      await apiError(await api(session, path, {
        method,
        body,
        headers: { 'X-Kioku-CSRF': '' },
      }), 403, 'forbidden')
      await apiError(await api(session, path, {
        method,
        body,
        headers: { 'X-Kioku-CSRF': other.csrf },
      }), 403, 'forbidden')
      await apiError(await api(session, path, {
        method,
        body,
        headers: { Origin: 'https://evil.example' },
      }), 403, 'forbidden')
    }
  })

  it('answers 404 ApiError for an unknown API route', async () => {
    await apiError(await api(await dashboard(), '/nothing-here'), 404, 'not_found')
  })
})

describe('notes', () => {
  it('creates a note as the dashboard, then reads it, lists it and finds it', async () => {
    const session = await dashboard()
    const word = unique()
    const written = await createNote(session, `Dashboard note ${word}`, `The body has ${word}.`, {
      path: `dash/${word}/one`,
      tags: ['ui'],
    })

    const read = await (await api(session, `/notes/${written.id}`)).json<any>()
    expect(read.note).toMatchObject({
      id: written.id,
      title: `Dashboard note ${word}`,
      tags: ['ui'],
      version: 1,
      source: { client: 'dashboard', client_name: 'Kioku dashboard' },
      links: { outgoing: [], incoming: [] },
      lang: null,
    })

    const list = await (await api(session, `/notes?path_prefix=dash/${word}/&limit=5`)).json<any>()
    expect(list.items.map((item: { id: string, lang: string | null }) => [item.id, item.lang])).toEqual([
      [written.id, null],
    ])
    expect(list.next_cursor).toBeNull()

    const found = await (await api(session, `/search?q=${word}&tags=ui`)).json<any>()
    expect(found.notice, 'the note has no vectors').toBe('1 note has no vectors yet, so search by meaning can miss it.')
    expect(found.results.map((hit: { id: string, lang: string | null }) => [hit.id, hit.lang])).toEqual([
      [written.id, null],
    ])
    expect((await api(session, `/search?q=${word}&mode=keyword`)).status).toBe(400)
  })

  it('gives zh-Hant as the language of a Traditional Chinese note when it reads, lists and finds it', async () => {
    const session = await dashboard()
    const word = unique()
    const written = await createNote(session, `臺北天氣 ${word}`, '今天台北會下雨，記得帶傘。', {
      path: `zh/${word}/weather`,
    })

    const read = await (await api(session, `/notes/${written.id}`)).json<any>()
    expect(read.note).toMatchObject({ id: written.id, lang: 'zh-Hant' })

    const list = await (await api(session, `/notes?path_prefix=zh/${word}/&limit=5`)).json<any>()
    expect(list.items.map((item: { id: string, lang: string | null }) => [item.id, item.lang])).toEqual([
      [written.id, 'zh-Hant'],
    ])

    const found = await (await api(session, `/search?q=${word}`)).json<any>()
    expect(found.results.map((hit: { id: string, lang: string | null }) => [hit.id, hit.lang])).toEqual([
      [written.id, 'zh-Hant'],
    ])
  })

  it('returns duplicates instead of writing when on_duplicate is "return"', async () => {
    const session = await dashboard()
    const title = `Duplicate check ${unique()}`
    await createNote(session, title, 'First.')
    const response = await api(session, `/notes`, {
      method: 'POST',
      body: { title, body: 'Second.', type: 'fact' },
    })
    const result = await response.json<any>()
    expect(result.status).toBe('duplicates')
    expect(result.duplicates[0]).toMatchObject({ title, reason: 'title' })
  })

  it('returns status rejected for a body with a secret', async () => {
    const session = await dashboard()
    const response = await api(session, `/notes`, {
      method: 'POST',
      body: { title: `Key ${unique()}`, body: `aws configure set aws_access_key_id AKIA${'Q7RT2MXK4WZP3HNB'}`, type: 'fact' },
    })
    expect(await response.json()).toMatchObject({
      status: 'rejected',
      rules: expect.arrayContaining([
        expect.any(String),
      ]),
    })
  })

  it('edits a note and returns conflict with the current note for a stale if_version', async () => {
    const session = await dashboard()
    const written = await createNote(session, `Edit me ${unique()}`, 'Line one.')
    expect(await edit(session, written.id, 1, 'Line two.')).toMatchObject({ status: 'updated', version: 2 })
    const stale = await edit(session, written.id, 1, 'Line three.')
    expect(stale.status).toBe('conflict')
    expect(stale.current).toMatchObject({ id: written.id, version: 2, body: 'Line one.\nLine two.' })
  })

  it('answers 404 for a note that does not exist, and 400 for an ID that is not a ULID', async () => {
    const session = await dashboard()
    await apiError(await api(session, `/notes/${zeroId}`), 404, 'not_found')
    await apiError(await api(session, `/notes/${zeroId}`, {
      method: 'PATCH',
      body: {
        if_version: 1,
        ops: [
          { op: 'append', text: 'x' },
        ],
      },
    }), 404, 'not_found')
    await apiError(await api(session, `/notes/not-a-ulid`), 400, 'invalid_request')
  })

  it('answers 409 when an edit moves a note to a path in use', async () => {
    const session = await dashboard()
    const word = unique()
    const first = await createNote(session, `First ${word}`, 'One.', { path: `dash/${word}/first` })
    const second = await createNote(session, `Second ${word}`, 'Two.', { path: `dash/${word}/second` })
    const response = await api(session, `/notes/${second.id}`, {
      method: 'PATCH',
      body: {
        if_version: 1,
        ops: [
          { op: 'set_frontmatter', path: first.path },
        ],
      },
    })
    await apiError(response, 409, 'conflict')
  })

  it('answers 400 invalid_request for invalid bodies and queries', async () => {
    const session = await dashboard()
    const notes = `/notes`
    expect(await apiError(await api(session, notes, {
      method: 'POST',
      body: { title: '', body: 'x', type: 'fact' },
    }), 400, 'invalid_request')).toContain('title')
    expect(await apiError(await api(session, notes, {
      method: 'POST',
      body: {
        title: 'T',
        body: 'x',
        type: 'fact',
        confirm: true,
      },
    }), 400, 'invalid_request')).toContain('confirm')
    await apiError(await api(session, notes, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: undefined,
    }), 400, 'invalid_request')
    await apiError(await session.browser.fetch(`${origin}/api/v1${notes}`, {
      method: 'POST',
      headers: { 'Origin': origin, 'X-Kioku-CSRF': session.csrf, 'Content-Type': 'text/plain' },
      body: '{}',
    }), 400, 'invalid_request')
    await apiError(await session.browser.fetch(`${origin}/api/v1${notes}`, {
      method: 'POST',
      headers: { 'Origin': origin, 'X-Kioku-CSRF': session.csrf, 'Content-Type': 'application/json' },
      body: '{not json',
    }), 400, 'invalid_request')
    await apiError(await api(session, `${notes}?limit=500`), 400, 'invalid_request')
    await apiError(await api(session, `${notes}?cursor=bogus`), 400, 'invalid_request')
    await apiError(await api(session, `/search`), 400, 'invalid_request')
    await apiError(await api(session, `/audit?cursor=abc`), 400, 'invalid_request')
    await apiError(await api(session, `/notes/${zeroId}/versions/0`), 400, 'invalid_request')
  })
})

describe('history and restore', () => {
  it('lists versions newest first with actor and summary, and reads one old version', async () => {
    const session = await dashboard()
    const written = await createNote(session, `History ${unique()}`, 'First text.', {
      tags: ['a'],
    })
    await edit(session, written.id, 1, 'Second text.')

    const { versions } = await (await api(session, `/notes/${written.id}/versions`)).json<any>()
    expect(versions).toEqual([
      {
        version: 2,
        created_at: expect.any(String),
        actor: 'dashboard',
        actor_name: 'Kioku dashboard',
        summary: 'edit v2: append; changed body',
      },
      {
        version: 1,
        created_at: expect.any(String),
        actor: 'dashboard',
        actor_name: 'Kioku dashboard',
        summary: 'create v1 type=fact',
      },
    ])

    const old = await (await api(session, `/notes/${written.id}/versions/1`)).json<any>()
    expect(old.version).toEqual({
      version: 1,
      created_at: versions[1].created_at,
      title: expect.stringMatching(/^History /),
      type: 'fact',
      status: 'active',
      tags: ['a'],
      path: written.path,
      topic_key: null,
      body: 'First text.',
    })
    await apiError(await api(session, `/notes/${written.id}/versions/9`), 404, 'not_found')
    await apiError(await api(session, `/notes/${zeroId}/versions`), 404, 'not_found')
  })

  it('restores an old version as a new version, records audit and keeps the history', async () => {
    const session = await dashboard()
    const word = unique()
    const written = await createNote(session, `Restore ${word}`, 'Original.', {
      tags: ['old'],
      path: `dash/${word}/original`,
    })
    await api(session, `/notes/${written.id}`, {
      method: 'PATCH',
      body: {
        if_version: 1,
        ops: [
          { op: 'find_replace', find: 'Original.', replace: 'Changed.' },
          {
            op: 'set_frontmatter',
            title: `Renamed ${word}`,
            tags: ['new'],
            path: `dash/${word}/renamed`,
          },
        ],
      },
    })

    const response = await api(session, `/notes/${written.id}/restore`, {
      method: 'POST',
      body: { version: 1, if_version: 2 },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'updated',
      id: written.id,
      version: 3,
      path: `dash/${word}/original`,
    })

    const { note } = await (await api(session, `/notes/${written.id}`)).json<any>()
    expect(note).toMatchObject({
      version: 3,
      title: `Restore ${word}`,
      body: 'Original.',
      tags: ['old'],
      path: `dash/${word}/original`,
    })
    const { versions } = await (await api(session, `/notes/${written.id}/versions`)).json<any>()
    expect(versions.map((entry: { version: number }) => entry.version)).toEqual([3, 2, 1])
    expect(versions[0].summary).toBe('restore v3: from v1; changed title,tags,path,body')

    const audit = await (await api(session, `/audit?note_id=${written.id}`)).json<any>()
    expect(audit.items.map((entry: { op: string }) => entry.op)).toEqual(['restore', 'edit', 'create'])
    expect(audit.items[0]).toMatchObject({
      actor_client: 'dashboard',
      actor_name: 'Kioku dashboard',
      token_id: null,
      note_id: written.id,
    })
  })

  it('returns conflict for a stale if_version and unchanged when the content already matches', async () => {
    const session = await dashboard()
    const written = await createNote(session, `Restore conflict ${unique()}`, 'A.')
    await edit(session, written.id, 1, 'B.')
    const stale = await (await api(session, `/notes/${written.id}/restore`, {
      method: 'POST',
      body: { version: 1, if_version: 1 },
    })).json<any>()
    expect(stale.status).toBe('conflict')
    expect(stale.current).toMatchObject({ version: 2, body: 'A.\nB.' })
    const same = await (await api(session, `/notes/${written.id}/restore`, {
      method: 'POST',
      body: { version: 2, if_version: 2 },
    })).json<any>()
    expect(same).toMatchObject({ status: 'unchanged', version: 2 })
  })

  it('says that a hard-deleted note cannot be restored', async () => {
    const session = await dashboard()
    const written = await createNote(session, `Deleted ${unique()}`, 'Gone.')
    await api(session, `/notes/${written.id}/forget`, {
      method: 'POST',
      body: { mode: 'delete', reason: 'test' },
    })
    const message = await apiError(await api(session, `/notes/${written.id}/restore`, {
      method: 'POST',
      body: { version: 1, if_version: 1 },
    }), 404, 'not_found')
    expect(message).toContain('hard-deleted note cannot be restored')
  })

  it('sends one mirror job for the restored version, after the commit', async () => {
    const stub = vaultStub(env)
    const written = await stub.write(actor, {
      title: `Mirror restore ${unique()}`,
      body: 'One.',
      type: 'fact',
      on_duplicate: 'create',
    })
    if (written.status !== 'created')
      throw new Error(written.status)
    await stub.edit(actor, {
      id: written.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Two.' },
      ],
    })
    const { result, sent } = await captureJobs(stub, instance => instance.restore(actor, { id: written.id, version: 1, if_version: 2 }))
    expect(result).toMatchObject({ status: 'updated', version: 3 })
    expect(sent).toEqual([
      {
        job: {
          noteId: written.id,
          version: 3,
          op: 'upsert',
        },
        committedVersion: 3,
      },
    ])
  })
})

describe('forget', () => {
  it('archives without a confirm field, and hard delete reports residual copies', async () => {
    const session = await dashboard()
    const archived = await createNote(session, `Archive ${unique()}`, 'Keep readable.')
    const archive = await (await api(session, `/notes/${archived.id}/forget`, {
      method: 'POST',
      body: { mode: 'archive', reason: 'old' },
    })).json<any>()
    expect(archive.results).toEqual([
      { id: archived.id, result: 'archived' },
    ])
    const { note } = await (await api(session, `/notes/${archived.id}`)).json<any>()
    expect(note.status).toBe('archived')

    const deleted = await createNote(session, `Delete ${unique()}`, 'Remove.')
    const response = await api(session, `/notes/${deleted.id}/forget`, {
      method: 'POST',
      body: { mode: 'delete', reason: 'mistake' },
    })
    const forgotten = await response.json<any>()
    expect(forgotten.results).toEqual([
      { id: deleted.id, result: 'deleted' },
    ])
    expect(forgotten.residual_copies).toEqual({
      do_point_in_time_recovery_until: expect.any(String),
      r2_snapshots_until: expect.any(String),
      github_backup_repository: null,
    })
    await apiError(await api(session, `/notes/${deleted.id}`), 404, 'not_found')
    await apiError(await api(session, `/notes/${deleted.id}/forget`, {
      method: 'POST',
      body: { mode: 'delete', reason: 'again' },
    }), 404, 'not_found')
    await apiError(await api(session, `/notes/${deleted.id}/forget`, {
      method: 'POST',
      body: { mode: 'delete', reason: 'x', confirm: true },
    }), 400, 'invalid_request')
  })
})

describe('audit', () => {
  it('pages through the audit log newest first with a keyset cursor', async () => {
    const session = await dashboard()
    const written = await createNote(session, `Audit ${unique()}`, 'One.')
    await edit(session, written.id, 1, 'Two.')
    await edit(session, written.id, 2, 'Three.')
    const first = await (await api(session, `/audit?note_id=${written.id}&limit=2`)).json<any>()
    expect(first.items.map((entry: { summary: string }) => entry.summary)).toEqual(['edit v3: append; changed body', 'edit v2: append; changed body'])
    expect(first.next_cursor).toBe(String(first.items[1].id))
    const second = await (await api(session, `/audit?note_id=${written.id}&limit=2&cursor=${first.next_cursor}`)).json<any>()
    expect(second.items.map((entry: { op: string }) => entry.op)).toEqual(['create'])
    expect(second.next_cursor).toBeNull()
  })
})

describe('hybrid search through REST and MCP', () => {
  it('gives the same order and scores for the same query', async () => {
    await holdJobs(openVault())
    const session = await dashboard()
    const word = unique()
    const both = await createNote(session, `Release steps ${word}`, 'Tag, build, publish.')
    await createNote(session, `Docs ${word}`, `The release steps ${word} live in RELEASING.md.`)
    const vectorOnly = await createNote(session, `Publishing a new version`, 'Bump, tag, push.')
    await indexVectors(both, [`release steps ${word}`])
    await indexVectors(vectorOnly, [`release steps ${word}`], ['Bump the version, tag it and push the tag.'])

    const rest = await (await api(session, `/search?q=${encodeURIComponent(`release steps ${word}`)}&limit=5`)).json<any>()
    const mcp = await tool(await patConnection(['memory:read']), 'memory_search', { query: `release steps ${word}`, limit: 5 })
    expect(rest.notice).toMatch(/^\d+ notes? ha(?:s|ve) no vectors yet/u)
    expect(mcp.structuredContent.notice).toBe(rest.notice)
    expect(rest.results.map((hit: { id: string }) => hit.id)).toEqual(mcp.structuredContent.results.map((hit: { id: string }) => hit.id))
    expect(rest.results.map((hit: { id: string }) => hit.id)).toContain(vectorOnly.id)
    expect(rest.results.map((hit: { score: number }) => hit.score)).toEqual(mcp.structuredContent.results.map((hit: { score: number }) => hit.score))
    expect(rest.results[0]).toHaveProperty('lang', null)
    expect(mcp.structuredContent.results[0], 'the MCP tools do not publish the note language').not.toHaveProperty('lang')
    const listed = await tool(await patConnection(['memory:read']), 'memory_list', {})
    expect(listed.structuredContent.items[0]).toHaveProperty('id')
    expect(listed.structuredContent.items[0], 'memory_list does not publish the note language').not.toHaveProperty('lang')
  })
})

describe('export', () => {
  it('downloads the same zip layout as /api/export for the session owner', async () => {
    const session = await dashboard()
    const written = await createNote(session, `Export ${unique()}`, 'Exported.')
    const response = await api(session, `/export`)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/zip')
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment; filename="kioku-\d{4}-\d{2}-\d{2}\.zip"$/)
    const entries = readZip(new Uint8Array(await response.arrayBuffer()))
    expect(entries.map(entry => entry.name)).toContain(`notes/${written.path}.md`)
    const manifest = JSON.parse(new TextDecoder().decode(entries.find(entry => entry.name === 'manifest.json')!.data))
    expect(manifest).toMatchObject({ format: 1 })
    expect(manifest.notes).toContainEqual({
      id: written.id,
      path: written.path,
      version: 1,
      status: 'active',
    })
  })
})

describe('tokens', () => {
  it('creates a token that shows its plaintext only once, lists it and revokes it', async () => {
    const session = await dashboard()
    const name = `Hook ${unique()}`
    const response = await api(session, '/tokens', {
      method: 'POST',
      body: {
        name,
        scopes: ['memory:read'],
        expires_in_days: 7,
      },
    })
    expect(response.status).toBe(201)
    const created = await response.json<any>()
    expect(created.token).toMatch(/^kioku_pat_[\w-]{43}$/)
    expect(created.record).toEqual({
      id: expect.any(String),
      name,
      scopes: ['memory:read'],
      createdAt: expect.any(Number),
      expiresAt: created.record.createdAt + 7 * 86400,
      status: 'active',
      revokedAt: null,
    })

    const listed = await (await api(session, '/tokens')).json<any>()
    expect(listed.tokens).toContainEqual(created.record)
    expect(JSON.stringify(listed)).not.toContain(created.token)

    const context = await call(`${origin}/api/context`, {
      headers: { Authorization: `Bearer ${created.token}` },
    })
    expect(context.status).toBe(200)

    expect((await api(session, `/tokens/${created.record.id}`, { method: 'DELETE' })).status).toBe(204)
    expect((await call(`${origin}/api/context`, {
      headers: { Authorization: `Bearer ${created.token}` },
    })).status).toBe(401)
    await apiError(await api(session, `/tokens/${created.record.id}`, { method: 'DELETE' }), 404, 'not_found')

    const after = await (await api(session, '/tokens')).json<any>()
    expect(after.tokens).toContainEqual({
      ...created.record,
      status: 'revoked',
      revokedAt: expect.any(Number),
    })
  })

  it('keeps an expired token in the list with the status expired, and refuses to revoke it; the vaults field of an old record is dropped', async () => {
    const session = await dashboard()
    const id = crypto.randomUUID()
    const expiresAt = Math.floor(Date.now() / 1000) - 60
    const history = {
      id,
      name: `Old ${unique()}`,
      scopes: ['memory:read'],
      vaults: ['personal'],
      githubId: 1,
      login: 'owner',
      createdAt: expiresAt - 7 * 86_400,
      expiresAt,
      lookupKey: `kioku-pat:${hex64()}`,
      revokedAt: null,
    }
    await env.OAUTH_KV.put(`kioku-pat-record:${id}`, JSON.stringify(history), { metadata: history })

    const listed = await (await api(session, '/tokens')).json<any>()
    expect(listed.tokens).toContainEqual({
      id,
      name: history.name,
      scopes: history.scopes,
      createdAt: history.createdAt,
      expiresAt,
      status: 'expired',
      revokedAt: null,
    })
    await apiError(await api(session, `/tokens/${id}`, { method: 'DELETE' }), 404, 'not_found')
  })

  it('lists a token that was created before the token history existed, and keeps it after a revoke; the vaults field of an old record is dropped', async () => {
    const session = await dashboard()
    const id = crypto.randomUUID()
    const createdAt = Math.floor(Date.now() / 1000)
    const record = {
      id,
      name: `Legacy ${unique()}`,
      scopes: ['memory:read'],
      vaults: ['personal'],
      githubId: 1,
      login: 'owner',
      createdAt,
      expiresAt: createdAt + 86_400,
    }
    const lookupKey = `kioku-pat:${hex64()}`
    await env.OAUTH_KV.put(lookupKey, JSON.stringify(record), { expiration: record.expiresAt, metadata: record })

    const listed = await (await api(session, '/tokens')).json<any>()
    expect(listed.tokens).toContainEqual({
      id,
      name: record.name,
      scopes: record.scopes,
      createdAt,
      expiresAt: record.expiresAt,
      status: 'active',
      revokedAt: null,
    })

    expect((await api(session, `/tokens/${id}`, { method: 'DELETE' })).status).toBe(204)
    expect(await env.OAUTH_KV.get(lookupKey)).toBeNull()
    const after = await (await api(session, '/tokens')).json<any>()
    expect(after.tokens.find((token: { id: string }) => token.id === id)?.status).toBe('revoked')
  })

  it('rejects invalid scopes, an invalid expiry and a vaults field', async () => {
    const session = await dashboard()
    await apiError(await api(session, '/tokens', {
      method: 'POST',
      body: {
        name: 'x',
        scopes: ['memory:read'],
        vaults: ['personal'],
      },
    }), 400, 'invalid_request')
    await apiError(await api(session, '/tokens', {
      method: 'POST',
      body: {
        name: 'x',
        scopes: ['memory:everything'],
      },
    }), 400, 'invalid_request')
    await apiError(await api(session, '/tokens', {
      method: 'POST',
      body: {
        name: 'x',
        scopes: ['memory:read'],
        expires_in_days: 3,
      },
    }), 400, 'invalid_request')
  })
})

describe('vault status', () => {
  it('returns the memory_status data of the vault, with the files and the last change of each collection', async () => {
    const stub = openVault()
    await holdJobs(stub)
    const embedded = await created(stub, note('Embedded', 'Has a vector.'))
    await storeVectors(embedded.id, [
      vectorOf(1),
    ])
    await created(stub, note('Waiting', 'No vector yet.'))
    await stub.putCollection({ name: 'docs', description: 'Project docs', admin: true })
    await stub.uploadCollectionFiles(actor, {
      name: 'docs',
      files: [
        { path: 'a.md', content: 'Alpha.\n' },
        { path: 'b.md', content: 'Beta.\n' },
      ],
    })

    const response = await api(await dashboard(), `/status`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      notes: { active: 4, superseded: 0, archived: 0 },
      waiting_for_vectors: 3,
      collections: [
        {
          name: 'docs',
          description: 'Project docs',
          files: 2,
          updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        },
      ],
    })
  })
})

describe('clients', () => {
  it('lists OAuth grants grouped by client, and revoking a client ends its access and records it', async () => {
    const session = await dashboard()
    const connection = await oauthConnection(['memory:read'])
    expect((await rpc(connection, 'tools/list')).tools.length).toBeGreaterThan(0)

    const { clients } = await (await api(session, '/clients')).json<any>()
    expect(clients).toContainEqual({
      clientId: connection.clientId,
      clientName: 'Test client',
      clientDomain: null,
      grants: 1,
      scopes: ['memory:read'],
      firstGrantAt: expect.any(Number),
      lastGrantAt: expect.any(Number),
    })

    const revoked = await api(session, `/clients/${encodeURIComponent(connection.clientId)}`, { method: 'DELETE' })
    expect(revoked.status).toBe(204)
    expect(await isClientRevoked(env.OAUTH_KV, connection.clientId)).toBe(true)
    const after = await (await api(session, '/clients')).json<any>()
    expect(after.clients.map((client: { clientId: string }) => client.clientId)).not.toContain(connection.clientId)
    await expect(rpc(connection, 'tools/list')).rejects.toThrow(/401/)
  })
})
