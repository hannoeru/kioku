import { describe, expect, it } from 'vitest'
import { ApiFailure, createApi, signInUrl } from '../src/api/client'
import { CSRF_HEADER } from '../src/api/types'
import { note, session } from './fixtures'
import { FakeServer } from './harness'

function apiFor(server: FakeServer) {
  const signIns: string[] = []
  const navigations: string[] = []
  const api = createApi({
    fetch: server.fetch,
    signIn: path => signIns.push(path),
    navigate: url => navigations.push(url),
    currentPath: () => '/search?q=記憶',
  })
  return { api, signIns, navigations }
}

describe('the API client', () => {
  it('sends the browser to sign in with the current path when the session ends', async () => {
    const server = new FakeServer().on('GET /api/v1/notes', { error: 'unauthorized', message: 'Sign in first.' }, 401)
    const { api, signIns } = apiFor(server)
    await expect(api.listNotes({})).rejects.toMatchObject({ status: 401 })
    expect(signIns).toEqual(['/search?q=記憶'])
    expect(signInUrl(signIns[0]!)).toBe(`/login?return_to=${encodeURIComponent('/search?q=記憶')}`)
  })

  it('keeps the page when a mutation gets 401, so the owner can sign in again in a new tab', async () => {
    const server = new FakeServer().on(`PATCH /api/v1/notes/${note().id}`, { error: 'unauthorized', message: 'Sign in first.' }, 401)
    const { api, signIns } = apiFor(server)
    await expect(api.editNote(note().id, {
      if_version: 2,
      ops: [
        { op: 'append', text: 'x' },
      ],
    }))
      .rejects
      .toMatchObject({ status: 401, message: 'Your session ended. Sign in again.' })
    expect(signIns).toEqual([])
  })

  it('loads a new CSRF token once and sends the mutation again after a 403 forbidden', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/session', { ...session, csrfToken: 'csrf-after-new-sign-in' })
      .on(`PATCH /api/v1/notes/${note().id}`, { error: 'forbidden', message: 'Send the CSRF header.' }, 403)
      .on(`PATCH /api/v1/notes/${note().id}`, {
        status: 'updated',
        id: note().id,
        version: 3,
        path: note().path,
      })
    const { api } = apiFor(server)
    await api.session()
    await expect(api.editNote(note().id, {
      if_version: 2,
      ops: [
        { op: 'append', text: 'x' },
      ],
    }))
      .resolves
      .toMatchObject({ status: 'updated', version: 3 })
    const patches = server.callsTo(`PATCH /api/v1/notes/${note().id}`)
    expect(patches.map(patch => patch.headers.get(CSRF_HEADER))).toEqual([session.csrfToken, 'csrf-after-new-sign-in'])
  })

  it('gives up after one CSRF refresh when the server still answers 403', async () => {
    const server = new FakeServer().on('POST /api/v1/tokens', { error: 'forbidden', message: 'This request must come from this server.' }, 403)
    const { api } = apiFor(server)
    await expect(api.createToken({
      name: 'x',
      scopes: ['memory:read'],
      expires_in_days: 90,
    }))
      .rejects
      .toMatchObject({ status: 403, code: 'forbidden' })
    expect(server.callsTo('POST /api/v1/tokens')).toHaveLength(2)
    expect(server.callsTo('GET /api/v1/session')).toHaveLength(1)
  })

  it.each([204, 401])('clears the CSRF token and opens the signed-out page after sign-out returns %s', async (status) => {
    const server = new FakeServer().on('POST /api/v1/session/sign-out', null, status)
    const { api, signIns, navigations } = apiFor(server)
    await api.session()
    await api.signOut()
    await api.signOut()
    expect(server.callsTo('POST /api/v1/session/sign-out').map(call => call.headers.get(CSRF_HEADER))).toEqual([session.csrfToken, ''])
    expect(signIns).toEqual([])
    expect(navigations).toEqual(['/sign-in?signed_out=1', '/sign-in?signed_out=1'])
  })

  it.each([200, 401])('handles a session lookup returning %s during a sign-out retry without redirecting to GitHub', async (status) => {
    const server = new FakeServer()
      .on('GET /api/v1/session', { ...session, csrfToken: 'rotated' }, status)
      .on('POST /api/v1/session/sign-out', { error: 'forbidden', message: 'Send the CSRF header.' }, 403)
      .on('POST /api/v1/session/sign-out', null, 204)
    const { api, signIns, navigations } = apiFor(server)
    await api.session()
    await api.signOut()
    expect(server.callsTo('POST /api/v1/session/sign-out').map(call => call.headers.get(CSRF_HEADER))).toEqual(status === 200
      ? [session.csrfToken, 'rotated']
      : [session.csrfToken])
    expect(signIns).toEqual([])
    expect(navigations).toEqual(['/sign-in?signed_out=1'])
  })

  it('sends the session CSRF token and JSON on a state-changing request', async () => {
    const server = new FakeServer().on(`PATCH /api/v1/notes/${note().id}`, {
      status: 'updated',
      id: note().id,
      version: 3,
      path: note().path,
    })
    const { api } = apiFor(server)
    await api.session()
    await api.editNote(note().id, {
      if_version: 2,
      ops: [
        { op: 'append', text: 'x' },
      ],
    })
    const [patch] = server.callsTo(`PATCH /api/v1/notes/${note().id}`)
    expect(patch!.headers.get('X-Kioku-CSRF')).toBe(session.csrfToken)
    expect(patch!.headers.get('Content-Type')).toBe('application/json')
    expect(patch!.body).toEqual({
      if_version: 2,
      ops: [
        { op: 'append', text: 'x' },
      ],
    })
  })

  it('returns an edit conflict as a result, not as an error', async () => {
    const current = note({ version: 5 })
    const server = new FakeServer().on(`PATCH /api/v1/notes/${current.id}`, { status: 'conflict', current })
    const { api } = apiFor(server)
    await expect(api.editNote(current.id, {
      if_version: 2,
      ops: [
        { op: 'append', text: 'x' },
      ],
    })).resolves.toEqual({ status: 'conflict', current })
  })

  it('turns an ApiError body into an ApiFailure with its code and message', async () => {
    const server = new FakeServer().on(`PATCH /api/v1/notes/${note().id}`, { error: 'conflict', message: 'path is in use' }, 409)
    const { api } = apiFor(server)
    const failure = await api.editNote(note().id, {
      if_version: 2,
      ops: [
        { op: 'append', text: 'x' },
      ],
    }).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ApiFailure)
    expect(failure).toMatchObject({ status: 409, code: 'conflict', message: 'path is in use' })
  })

  it('joins search tags with commas and leaves out empty filters', async () => {
    const server = new FakeServer().on('GET /api/v1/search', { results: [] })
    const { api } = apiFor(server)
    await api.searchNotes({
      q: 'store',
      tags: ['a', 'b'],
      path_prefix: undefined,
    })
    const [search] = server.callsTo('GET /api/v1/search')
    expect(Object.fromEntries(search!.query)).toEqual({ q: 'store', tags: 'a,b' })
  })

  it('requests /folders with the active filter query and omits undefined fields', async () => {
    const server = new FakeServer().on('GET /api/v1/folders', {
      items: [],
      collections: [],
      total: 0,
      truncated: false,
    })
    const { api } = apiFor(server)
    await api.folders({
      type: 'project',
      status: 'archived',
      path_prefix: 'projects/',
      sort: 'title',
    })
    const [call] = server.callsTo('GET /api/v1/folders')
    expect(Object.fromEntries(call!.query)).toEqual({
      type: 'project',
      status: 'archived',
      path_prefix: 'projects/',
      sort: 'title',
    })
  })
})
