import type { Mounted } from './harness'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { note, noteId, summary, versions } from './fixtures'
import { FakeServer, mountApp, settle } from './harness'

const notePath = `/api/v1/vaults/personal/notes/${noteId}`
let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
})

async function open(url: string, server: FakeServer) {
  mounted = await mountApp(url, server)
  return mounted
}

function button(app: Mounted, name: string | RegExp) {
  const found = app.wrapper.findAll('button').find(candidate => typeof name === 'string'
    ? candidate.text() === name
    : name.test(candidate.text()))
  if (!found)
    throw new Error(`no button ${String(name)} in:\n${app.wrapper.text()}`)
  return found
}

describe('dashboard journeys', () => {
  it('sends a visitor without a session to /login with the page they asked for', async () => {
    const server = new FakeServer({ signedIn: false })
    const app = await open('/vaults/personal/notes?type=fact', server)
    expect(app.signIns).toEqual(['/vaults/personal/notes?type=fact'])
  })

  it('lists notes with the filters from the address and loads the next page by cursor', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/vaults/personal/notes', {
        items: [
          summary(1),
          summary(2),
        ],
        next_cursor: 'c2',
      })
      .on('GET /api/v1/vaults/personal/notes', {
        items: [
          summary(3),
        ],
        next_cursor: null,
      })
    const app = await open('/vaults/personal/notes?type=fact&sort=title', server)
    expect(app.wrapper.text()).toContain('Note 1')
    const [first] = server.callsTo('GET /api/v1/vaults/personal/notes')
    expect(Object.fromEntries(first!.query)).toEqual({ type: 'fact', sort: 'title', limit: '50' })

    await button(app, 'Show more notes').trigger('click')
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Note 3'))
    expect(server.callsTo('GET /api/v1/vaults/personal/notes')[1]!.query.get('cursor')).toBe('c2')
    expect(app.wrapper.text()).toContain('Showing 3 notes')
    expect(app.wrapper.text()).not.toContain('Show more notes')
  })

  it('shows which search mode answered and the server notice', async () => {
    const server = new FakeServer().on('GET /api/v1/vaults/personal/search', {
      mode_used: 'keyword',
      notice: 'Meaning search is not available, so this used keyword search.',
      results: [
        {
          id: noteId,
          title: 'Primary store',
          type: 'decision',
          path: 'decisions/primary-store',
          status: 'active',
          updated_at: '2026-11-21T09:00:00.000Z',
          score: 1,
          snippet: ['Durable Objects hold the vault.'],
        },
      ],
    })
    const app = await open('/vaults/personal/search?q=保存先&mode=semantic', server)
    expect(server.callsTo('GET /api/v1/vaults/personal/search')[0]!.query.get('mode')).toBe('semantic')
    expect(app.wrapper.text()).toContain('found by keyword search')
    expect(app.wrapper.text()).toContain('Meaning search is not available')
    expect(app.wrapper.text()).toContain('Durable Objects hold the vault.')
  })

  it('shows the current text on an edit conflict and retries on the new version', async () => {
    const current = note({ version: 3, body: 'Someone else changed this.\n' })
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`PATCH ${notePath}`, { status: 'conflict', current })
      .on(`PATCH ${notePath}`, {
        status: 'updated',
        id: noteId,
        version: 4,
        path: current.path,
      })
    const app = await open(`/vaults/personal/notes/${noteId}/edit`, server)

    await app.wrapper.find('textarea').setValue('My new text.\n')
    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('This note changed while you were editing'))
    expect(app.wrapper.find('.current').text()).toBe('Someone else changed this.')
    expect(server.callsTo(`PATCH ${notePath}`)[0]!.body).toMatchObject({
      if_version: 2,
      ops: [
        { op: 'find_replace', find: 'Durable Objects hold the vault.\n', replace: 'My new text.\n' },
      ],
    })

    await button(app, 'Save my version over version 3').trigger('click')
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Saved. This is now version 4.'))
    expect(server.callsTo(`PATCH ${notePath}`)[1]!.body).toEqual({
      if_version: 3,
      ops: [
        { op: 'find_replace', find: 'Someone else changed this.\n', replace: 'My new text.\n' },
      ],
    })
  })

  it('diffs two versions and restores one after confirmation', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`GET ${notePath}/versions`, { versions })
      .on(`GET ${notePath}/versions/1`, {
        version: {
          ...note(),
          version: 1,
          title: 'Store',
          body: 'D1 holds the vault.\n',
        },
      })
      .on(`GET ${notePath}/versions/2`, {
        version: {
          ...note(),
          version: 2,
        },
      })
      .on(`POST ${notePath}/restore`, {
        status: 'updated',
        id: noteId,
        version: 3,
        path: note().path,
      })
    const app = await open(`/vaults/personal/notes/${noteId}/history`, server)

    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Version 1 compared with version 2'))
    await vi.waitFor(() => expect(app.wrapper.find('.line[data-kind="added"]').exists()).toBe(true))
    expect(app.wrapper.find('.line[data-kind="removed"]').text()).toContain('D1 holds the vault.')
    expect(app.wrapper.find('.line[data-kind="added"]').text()).toContain('Durable Objects hold the vault.')
    expect(app.wrapper.find('.changes').text()).toContain('Store')

    await button(app, 'Restore').trigger('click')
    const dialog = app.wrapper.find('dialog')
    expect((dialog.element as HTMLDialogElement).open).toBe(true)
    expect(dialog.text()).toContain('Restore version 1?')
    const element = dialog.element as HTMLDialogElement
    element.returnValue = 'confirm'
    element.close('confirm')
    await settle()
    await vi.waitFor(() => expect(server.callsTo(`POST ${notePath}/restore`)).toHaveLength(1))
    expect(server.callsTo(`POST ${notePath}/restore`)[0]!.body).toEqual({ version: 1, if_version: 2 })
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Restored. The note is now version 3.'))
  })

  it('deletes only after the typed confirmation and then shows until when copies remain', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`POST ${notePath}/forget`, {
        results: [
          { id: noteId, result: 'deleted' },
        ],
        residual_copies: { do_point_in_time_recovery_until: '2026-12-21T09:00:00.000Z', r2_snapshots_until: '2026-12-22T09:00:00.000Z' },
      })
    const app = await open(`/vaults/personal/notes/${noteId}/forget`, server)
    const remove = () => button(app, 'Delete this note')

    expect(remove().attributes('disabled')).toBeDefined()
    await app.wrapper.find('input[id$="-delete-reason"]').setValue('Wrong note')
    await app.wrapper.find('input[id$="-confirm"]').setValue('delet')
    expect(remove().attributes('disabled')).toBeDefined()
    await app.wrapper.find('input[id$="-confirm"]').setValue('delete')
    expect(remove().attributes('disabled')).toBeUndefined()

    await remove().element.closest('form')!.dispatchEvent(new Event('submit'))
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Note deleted'))
    expect(server.callsTo(`POST ${notePath}/forget`)[0]!.body).toEqual({ mode: 'delete', reason: 'Wrong note' })
    expect(app.router.currentRoute.value.name).toBe('deleted')
    expect(app.wrapper.findAll('time').map(time => time.attributes('datetime'))).toEqual(['2026-12-21T09:00:00.000Z', '2026-12-22T09:00:00.000Z'])
  })

  it('shows a new token once and forgets it after the owner dismisses it', async () => {
    const record = {
      id: 't1',
      name: 'laptop',
      scopes: ['memory:read', 'memory:write'],
      vaults: ['personal'],
      createdAt: 1_790_000_000,
      expiresAt: 1_797_776_000,
    }
    const server = new FakeServer()
      .on('GET /api/v1/tokens', { tokens: [] })
      .on('GET /api/v1/tokens', {
        tokens: [record],
      })
      .on('POST /api/v1/tokens', { token: 'kioku_pat_secret-value', record }, 201)
    const app = await open('/settings/tokens', server)

    await app.wrapper.find('input[placeholder="Claude Code on my laptop"]').setValue('laptop')
    await app.wrapper.find('form[aria-labelledby$="-title"]').trigger('submit')
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('kioku_pat_secret-value'))
    expect(server.callsTo('POST /api/v1/tokens')[0]!.body).toEqual({
      name: 'laptop',
      scopes: ['memory:read', 'memory:write'],
      vaults: ['personal'],
      expires_in_days: 90,
    })
    expect(server.callsTo('POST /api/v1/tokens')[0]!.headers.get('X-Kioku-CSRF')).toBe('csrf-token-1')

    await button(app, 'I saved the token').trigger('click')
    expect(app.wrapper.text()).not.toContain('kioku_pat_secret-value')
    await vi.waitFor(() => expect(app.wrapper.find('button[aria-label="Revoke laptop"]').exists()).toBe(true))
  })
})
