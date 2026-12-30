import type { Mounted } from './harness'
import { onlineManager, useQueryClient } from '@tanstack/vue-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CSRF_HEADER } from '../src/api/types'
import { note, noteId, otherId, session, summary, versions } from './fixtures'
import { button, dialog, FakeServer, mountApp, pageText, settle } from './harness'

const notePath = `/api/v1/notes/${noteId}`
let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
})

async function open(url: string, server: FakeServer) {
  mounted = await mountApp(url, server)
  return mounted
}

async function type(selector: string, value: string) {
  const input = document.body.querySelector<HTMLInputElement>(selector)
  if (!input)
    throw new Error(`no input ${selector}`)
  input.value = value
  input.dispatchEvent(new Event('input'))
  await settle()
}

describe('dashboard journeys', () => {
  it('sends a visitor without a session to /login with the page they asked for', async () => {
    const server = new FakeServer({ signedIn: false })
    const app = await open('/notes?type=fact', server)
    expect(app.signIns).toEqual(['/notes?type=fact'])
  })

  it('lists notes with the filters from the address and loads the next page by cursor', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/notes', {
        items: [
          summary(1),
          summary(2),
        ],
        next_cursor: 'c2',
      })
      .on('GET /api/v1/notes', {
        items: [
          summary(3),
        ],
        next_cursor: null,
      })
    const app = await open('/notes?type=fact&sort=title', server)
    expect(app.wrapper.text()).toContain('Note 1')
    const [first] = server.callsTo('GET /api/v1/notes')
    expect(Object.fromEntries(first!.query)).toEqual({ type: 'fact', sort: 'title', limit: '50' })

    button('Show more notes').click()
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Note 3'))
    expect(server.callsTo('GET /api/v1/notes')[1]!.query.get('cursor')).toBe('c2')
    expect(app.wrapper.text()).toContain('Showing 3 notes')
    expect(app.wrapper.text()).not.toContain('Show more notes')
  })

  it('shows the result count and the server notice', async () => {
    const server = new FakeServer().on('GET /api/v1/search', {
      notice: 'Semantic search failed (timeout), so this used keyword search.',
      results: [
        {
          id: noteId,
          title: 'Primary store',
          type: 'decision',
          path: 'decisions/primary-store',
          status: 'active',
          updated_at: '2026-11-21T09:00:00.000Z',
          score: 1,
          line: 3,
          snippet: ['Durable Objects hold the vault.'],
        },
      ],
    })
    const app = await open('/search?q=保存先', server)
    expect(Object.fromEntries(server.callsTo('GET /api/v1/search')[0]!.query)).toEqual({ q: '保存先' })
    expect(app.wrapper.text()).toContain('1 result.')
    expect(app.wrapper.text()).toContain('Semantic search failed (timeout)')
    expect(app.wrapper.text()).toContain('Durable Objects hold the vault.')
  })

  it('marks the title and text of a note and a search snippet with the note language, so the browser picks the fonts of its script', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note({ title: '臺北天氣', body: '今天台北會下雨，記得帶傘。\n', lang: 'zh-Hant' }),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on('GET /api/v1/search', {
        results: [
          {
            id: otherId,
            title: '東京の天気',
            type: 'fact',
            path: 'facts/tokyo-weather',
            status: 'active',
            updated_at: '2026-11-21T09:00:00.000Z',
            score: 1,
            line: 1,
            snippet: ['明日の東京は晴れ。'],
            read_only: null,
            lang: 'ja',
          },
        ],
      })
    const app = await open(`/notes/${noteId}`, server)
    await vi.waitFor(() => expect(document.body.querySelector('.note-body')?.getAttribute('lang')).toBe('zh-Hant'))
    expect(document.body.querySelector('h1 [lang]')?.outerHTML).toBe('<span class="font-serif" lang="zh-Hant">臺北天氣</span>')
    app.wrapper.unmount()

    const search = await open('/search?q=天気', server)
    await vi.waitFor(() => expect(search.wrapper.text()).toContain('明日の東京は晴れ。'))
    const snippet = [
      ...document.body.querySelectorAll('span'),
    ].find(span => span.textContent === '明日の東京は晴れ。')
    expect(snippet?.closest('[lang]')?.getAttribute('lang')).toBe('ja')
    expect(document.body.querySelector('[lang=""]'), 'no element has an empty lang').toBeNull()
  })

  it('renders no lang attribute on the title and text of a note without a language, so the page language applies', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note({ title: 'Running shoes', body: 'Light shoes for running on wet roads.\n', lang: null }),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
    await open(`/notes/${noteId}`, server)
    await vi.waitFor(() => expect(document.body.querySelector('.note-body')).not.toBeNull())
    expect(document.body.querySelector('.note-body')!.hasAttribute('lang')).toBe(false)
    expect(document.body.querySelector('h1 span.font-serif')?.outerHTML).toBe('<span class="font-serif">Running shoes</span>')
  })

  it('finds notes from the search palette and links to the note and the full search', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on('GET /api/v1/search', {
        results: [
          {
            id: noteId,
            title: '主な保存先',
            type: 'decision',
            path: 'decisions/primary-store',
            status: 'active',
            updated_at: '2026-11-21T09:00:00.000Z',
            score: 1,
            line: 1,
            snippet: [],
          },
        ],
      })
    await open('/notes', server)
    button(/Search notes/).click()
    await vi.waitFor(() => expect(dialog().querySelector('input')).not.toBeNull())

    await type('[role="dialog"] input', '保存先')
    await vi.waitFor(() => expect(dialog().textContent).toContain('主な保存先'))
    expect(Object.fromEntries(server.callsTo('GET /api/v1/search')[0]!.query)).toEqual({ q: '保存先', limit: '8' })
    const links = [
      ...dialog().querySelectorAll('a'),
    ].map(link => link.getAttribute('href'))
    expect(links).toContain(`/notes/${noteId}`)
    expect(links).toContain(`/search?q=${encodeURIComponent('保存先')}`)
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
    const app = await open(`/notes/${noteId}/edit`, server)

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

    button('Save my version over version 3').click()
    await vi.waitFor(() => expect(pageText()).toContain('Saved. This is now version 4.'))
    expect(server.callsTo(`PATCH ${notePath}`)[1]!.body).toEqual({
      if_version: 3,
      ops: [
        { op: 'find_replace', find: 'Someone else changed this.\n', replace: 'My new text.\n' },
      ],
    })
  })

  it('says that an edit to deleted content was not saved', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`PATCH ${notePath}`, { status: 'tombstoned', deleted_at: '2026-11-01T00:00:00.000Z', reason: 'private' })
    const app = await open(`/notes/${noteId}/edit`, server)

    await app.wrapper.find('textarea').setValue('The deleted text.\n')
    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Not saved: you deleted this content on 2026-11-01T00:00:00.000Z (reason: private).'))
    expect(pageText()).not.toContain('Nothing changed')
  })

  it('keeps the edit base when a newer version arrives during an edit, so the save gets the conflict panel', async () => {
    const agent = note({
      version: 3,
      body: 'Durable Objects hold the vault.\nAgent added this line.\n',
      tags: ['kioku', 'agent'],
    })
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`GET ${notePath}`, { note: agent })
      .on(`PATCH ${notePath}`, { status: 'conflict', current: agent })
    const app = await open(`/notes/${noteId}/edit`, server)

    await app.wrapper.find('textarea').setValue('Durable Objects hold the vault. Edited.\n')
    onlineManager.setOnline(false)
    onlineManager.setOnline(true)
    await vi.waitFor(() => expect(server.callsTo(`GET ${notePath}`)).toHaveLength(2))
    await settle()
    expect((app.wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('Durable Objects hold the vault. Edited.\n')

    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(pageText()).toContain('This note changed while you were editing'))
    expect(server.callsTo(`PATCH ${notePath}`)[0]!.body).toEqual({
      if_version: 2,
      ops: [
        { op: 'find_replace', find: 'Durable Objects hold the vault.\n', replace: 'Durable Objects hold the vault. Edited.\n' },
      ],
    })
  })

  it('moves the edit base to the version of its own save, so a second save does not conflict', async () => {
    const saved = note({ version: 3, body: 'First edit.\n' })
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`GET ${notePath}`, { note: saved })
      .on(`PATCH ${notePath}`, {
        status: 'updated',
        id: noteId,
        version: 3,
        path: saved.path,
      })
      .on(`PATCH ${notePath}`, {
        status: 'updated',
        id: noteId,
        version: 4,
        path: saved.path,
      })
    const app = await open(`/notes/${noteId}/edit`, server)

    await app.wrapper.find('textarea').setValue('First edit.\n')
    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(server.callsTo(`GET ${notePath}`)).toHaveLength(2))
    await settle()

    await app.wrapper.find('textarea').setValue('Second edit.\n')
    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(server.callsTo(`PATCH ${notePath}`)).toHaveLength(2))
    expect(server.callsTo(`PATCH ${notePath}`).map(call => call.body)).toEqual([
      {
        if_version: 2,
        ops: [
          { op: 'find_replace', find: 'Durable Objects hold the vault.\n', replace: 'First edit.\n' },
        ],
      },
      {
        if_version: 3,
        ops: [
          { op: 'find_replace', find: 'First edit.\n', replace: 'Second edit.\n' },
        ],
      },
    ])
  })

  it('lists the changed fields on a conflict and saves only the owner\'s changes over the newer version', async () => {
    const current = note({
      version: 3,
      title: 'Primary store (agent)',
      tags: ['kioku', 'agent'],
      body: 'Someone else changed this.\n',
    })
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
    const app = await open(`/notes/${noteId}/edit`, server)

    await app.wrapper.find('textarea').setValue('My new text.\n')
    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(pageText()).toContain('Version 3 changed: title, tags, text.'))
    expect(pageText()).toContain('You changed: text.')

    button('Save my version over version 3').click()
    await vi.waitFor(() => expect(pageText()).toContain('Saved. This is now version 4.'))
    expect(server.callsTo(`PATCH ${notePath}`)[1]!.body).toEqual({
      if_version: 3,
      ops: [
        { op: 'find_replace', find: 'Someone else changed this.\n', replace: 'My new text.\n' },
      ],
    })
    expect((app.wrapper.find('input[maxlength="300"]').element as HTMLInputElement).value).toBe('Primary store (agent)')
  })

  it('ignores the list arrow keys on the edit page and asks before it leaves unsaved changes', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/notes', {
        items: [
          summary(1),
          summary(2),
        ],
        next_cursor: null,
      })
      .on(`GET ${notePath}`, {
        note: note(),
      })
    const app = await open(`/notes/${noteId}/edit`, server)
    await app.wrapper.find('textarea').setValue('Unsaved draft text.\n')

    button('Discard changes').focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await settle()
    expect(app.router.currentRoute.value.name).toBe('note-edit')

    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    await app.router.push({
      name: 'note',
      params: { id: otherId },
    })
    expect(confirm).toHaveBeenCalledWith('Leave the editor? Your changes are not saved.')
    expect(app.router.currentRoute.value.name).toBe('note-edit')

    confirm.mockReturnValue(true)
    await app.router.push({
      name: 'note',
      params: { id: otherId },
    })
    expect(app.router.currentRoute.value.params.id).toBe(otherId)
  })

  it('keeps the draft and offers sign-in in a new tab when the session ends before a save', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on(`PATCH ${notePath}`, { error: 'unauthorized', message: 'Sign in first.' }, 401)
    const app = await open(`/notes/${noteId}/edit`, server)

    await app.wrapper.find('textarea').setValue('Long edit.\n')
    await app.wrapper.find('form[aria-label="Edit note"]').trigger('submit')
    await vi.waitFor(() => expect(pageText()).toContain('Your session ended. Sign in again.'))
    expect(app.signIns).toEqual([])
    expect((app.wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('Long edit.\n')
    const link = [
      ...document.body.querySelectorAll('a'),
    ].find(anchor => anchor.textContent?.includes('Sign in again'))
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.getAttribute('href')).toBe(`/login?return_to=${encodeURIComponent(`/notes/${noteId}/edit`)}`)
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
    const app = await open(`/notes/${noteId}/history`, server)

    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Version 1 compared with version 2'))
    await vi.waitFor(() => expect(app.wrapper.find('.line[data-kind="added"]').exists()).toBe(true))
    expect(app.wrapper.find('.line[data-kind="removed"]').text()).toContain('D1 holds the vault.')
    expect(app.wrapper.find('.line[data-kind="added"]').text()).toContain('Durable Objects hold the vault.')
    expect(app.wrapper.find('.changes').text()).toContain('Store')

    button('Restore').click()
    await vi.waitFor(() => expect(dialog().textContent).toContain('Restore version 1?'))
    expect(server.callsTo(`POST ${notePath}/restore`)).toHaveLength(0)
    button('Restore', dialog()).click()
    await vi.waitFor(() => expect(server.callsTo(`POST ${notePath}/restore`)).toHaveLength(1))
    expect(server.callsTo(`POST ${notePath}/restore`)[0]!.body).toEqual({ version: 1, if_version: 2 })
    await vi.waitFor(() => expect(pageText()).toContain('Restored. The note is now version 3.'))
  })

  it('deletes from the note panel only after the typed confirmation and then shows until when copies remain', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on(`POST ${notePath}/forget`, {
        results: [
          { id: noteId, result: 'deleted' },
        ],
        residual_copies: { do_point_in_time_recovery_until: '2026-12-21T09:00:00.000Z', r2_snapshots_until: '2026-12-22T09:00:00.000Z', github_backup_repository: 'owner/kioku-backup' },
      })
    const app = await open(`/notes/${noteId}`, server)
    button('Archive or delete').click()
    await vi.waitFor(() => expect(dialog().textContent).toContain('Delete for good'))
    const remove = () => button('Delete this note', dialog())

    expect(remove().disabled).toBe(true)
    await type('input[data-field="delete-reason"]', 'Wrong note')
    await type('input[data-field="delete-confirm"]', 'delet')
    expect(remove().disabled).toBe(true)
    await type('input[data-field="delete-confirm"]', 'delete')
    expect(remove().disabled).toBe(false)

    remove().click()
    await vi.waitFor(() => expect(dialog().textContent).toContain('Note deleted'))
    expect(server.callsTo(`POST ${notePath}/forget`)[0]!.body).toEqual({ mode: 'delete', reason: 'Wrong note' })
    expect([
      ...dialog().querySelectorAll('time'),
    ].map(time => time.getAttribute('datetime'))).toEqual(['2026-12-21T09:00:00.000Z', '2026-12-22T09:00:00.000Z'])
    expect(dialog().textContent).toContain('In owner/kioku-backup until you rewrite its history')

    button('Back to notes', dialog()).click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.name).toBe('notes'))
    expect(server.callsTo(`GET ${notePath}`)).toHaveLength(1)
  })

  it('archives from the note panel with a reason', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on(`POST ${notePath}/forget`, {
        results: [
          { id: noteId, result: 'archived' },
        ],
      })
    await open(`/notes/${noteId}`, server)
    button('Archive or delete').click()
    await vi.waitFor(() => expect(dialog().textContent).toContain('Archive'))
    expect(button('Archive this note', dialog()).disabled).toBe(true)
    await type('input[data-field="archive-reason"]', 'Old plan')

    button('Archive this note', dialog()).click()
    await vi.waitFor(() => expect(server.callsTo(`POST ${notePath}/forget`)).toHaveLength(1))
    expect(server.callsTo(`POST ${notePath}/forget`)[0]!.body).toEqual({ mode: 'archive', reason: 'Old plan' })
    await vi.waitFor(() => expect(pageText()).toContain('Archived.'))
  })

  it('un-archives an archived note from its panel with a toast, and then offers no Unarchive', async () => {
    let status: 'archived' | 'active' = 'archived'
    const server = new FakeServer()
      .on(`GET ${notePath}`, () => ({
        note: note({
          status,
          version: status === 'archived'
            ? 3
            : 4,
        }),
      }))
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on(`POST ${notePath}/unarchive`, () => {
        status = 'active'
        return {
          status: 'unarchived',
          id: noteId,
          version: 4,
          path: 'decisions/primary-store',
        }
      })
    await open(`/notes/${noteId}`, server)

    button('Unarchive').click()
    await vi.waitFor(() => expect(server.callsTo(`POST ${notePath}/unarchive`)).toHaveLength(1))
    expect(server.callsTo(`POST ${notePath}/unarchive`)[0]!.body).toEqual({ if_version: 3 })
    await vi.waitFor(() => expect(pageText()).toContain('Active again.'))
    await vi.waitFor(() => expect(() => button('Unarchive')).toThrow())
    expect(server.callsTo(`GET ${notePath}`).length).toBeGreaterThan(1)
  })

  it('shows a collection note as read-only, with the file to change and no Edit, Archive, Unarchive or Restore', async () => {
    const readOnly = note({
      status: 'archived',
      path: 'handbook/onboarding/first-week',
      read_only: { collection: 'handbook', file: 'onboarding/first-week.md' },
    })
    const server = new FakeServer()
      .on(`GET ${notePath}`, { note: readOnly })
      .on(`GET ${notePath}/versions`, { versions })
      .on(`GET ${notePath}/versions/1`, {
        version: { ...readOnly, version: 1 },
      })
      .on(`GET ${notePath}/versions/2`, { version: readOnly })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
    const app = await open(`/notes/${noteId}/history`, server)
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Read-only: this note comes from the collection handbook.'))
    expect(app.wrapper.text()).toContain('Change the file onboarding/first-week.md and run kioku collection sync.')
    await vi.waitFor(() => expect(app.wrapper.text()).toContain('Version 1 compared with version 2'))
    for (const label of ['Archive or delete', 'Unarchive', 'Restore'])
      expect(() => button(label), label).toThrow()
    expect(document.body.querySelector(`a[href$="/notes/${noteId}/edit"]`)).toBeNull()
    app.wrapper.unmount()
    const edit = await open(`/notes/${noteId}/edit`, server)
    await vi.waitFor(() => expect(edit.wrapper.text()).toContain('Read-only: this note comes from the collection handbook.'))
    expect(() => button('Save changes')).toThrow()
  })

  it('offers no Unarchive for a note that a newer note superseded', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note({ status: 'archived', superseded_by: '01JC0000000000000000000099' }),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
    const app = await open(`/notes/${noteId}`, server)
    expect(app.wrapper.text()).toContain('A newer note replaces this one.')
    expect(() => button('Unarchive')).toThrow()
  })

  it('draws the graph with its counts and legend, and opens a note from the list of graph nodes', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/graph', {
        nodes: [
          {
            id: noteId,
            title: 'Primary store',
            path: 'decisions/primary-store',
            type: 'decision',
            status: 'active',
            collection: null,
            degree: 1,
          },
          {
            id: otherId,
            title: 'Durable Objects',
            path: 'facts/durable-objects',
            type: 'fact',
            status: 'active',
            collection: null,
            degree: 1,
          },
        ],
        edges: [
          { from: noteId, to: otherId },
        ],
        unresolved: [
          {
            title: 'Queues',
            from: [noteId],
          },
        ],
        truncated: false,
      })
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
    const app = await open('/graph?unresolved=show&color=type', server)
    expect(Object.fromEntries(server.callsTo('GET /api/v1/graph')[0]!.query)).toEqual({ include_unresolved: 'true' })
    expect(document.body.querySelector('canvas')!.getAttribute('aria-label')).toMatch(/^Graph of 2 notes, 2 links, 1 unresolved link target\./)
    const legend = document.body.querySelector<HTMLElement>('[aria-labelledby="graph-legend-title"]')!
    expect(legend.textContent).toMatch(/Note types\s*fact\s*1\s*decision\s*1\s*No such note yet\s*1/)

    const nodes = document.body.querySelector<HTMLElement>('nav[aria-label="Notes in the graph"]')!
    expect(nodes.textContent).toContain('Queues (no such note yet)')
    const link = [
      ...nodes.querySelectorAll('a'),
    ].find(anchor => anchor.textContent?.includes('Primary store'))!
    expect(link.textContent).toContain('(2 links)')
    link.click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${noteId}`))
    await vi.waitFor(() => expect(pageText()).toContain('Durable Objects hold the vault.'))
  })

  it('opens the local graph of a note from its panel and shows only its neighborhood', async () => {
    const server = new FakeServer()
      .on(`GET ${notePath}`, {
        note: note(),
      })
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on('GET /api/v1/graph', {
        nodes: [
          {
            id: noteId,
            title: 'Primary store',
            path: 'decisions/primary-store',
            type: 'decision',
            status: 'active',
            collection: null,
            degree: 1,
          },
          {
            id: otherId,
            title: 'Durable Objects',
            path: 'facts/durable-objects',
            type: 'fact',
            status: 'active',
            collection: null,
            degree: 0,
          },
          {
            id: '01JD0000000000000000000003',
            title: 'Queues',
            path: 'facts/queues',
            type: 'fact',
            status: 'active',
            collection: null,
            degree: 1,
          },
        ],
        edges: [
          { from: '01JD0000000000000000000003', to: noteId },
        ],
        unresolved: [],
        truncated: false,
      })
    const app = await open(`/notes/${noteId}`, server)
    document.body.querySelector<HTMLAnchorElement>('a[aria-label="Show in graph"]')!.click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/graph?focus=${noteId}`))
    await vi.waitFor(() => expect(pageText()).toContain('Local graph'))
    expect(pageText()).toContain('2 notes, 1 link')
    expect(document.body.querySelector('nav[aria-label="Notes in the graph"]')!.textContent).not.toContain('Durable Objects')

    button('Show the full graph').click()
    await vi.waitFor(() => expect(pageText()).toContain('3 notes, 1 link'))
  })

  it('shows the storage state of the vault on the Health page', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/health', {
        ok: false,
        fts: true,
        trigram: false,
        migrations: 7,
        last_snapshot_at: null,
      })
      .on('GET /api/v1/drift', {
        checked_at: null,
        notes: 0,
        missing_vectors: [],
        stale_mirrors: [],
        orphan_mirrors: [],
        repaired: 0,
      })
    await open('/health', server)
    const storage = document.body.querySelector('[aria-label="Vault storage"]')?.textContent?.replace(/\s+/g, ' ')
    expect(storage).toContain('Keyword indexes Missing: notes_fts_tri')
    expect(storage).toContain('Applied migrations 7')
    expect(storage).toContain('Last snapshot None yet')
    expect(pageText()).toContain('No reconcile report exists yet.')
  })

  it('lists active, expired and revoked tokens, and offers Revoke only for the active one', async () => {
    const base = {
      scopes: ['memory:read'],
      createdAt: 1_790_000_000,
      expiresAt: 1_797_776_000,
    }
    const server = new FakeServer()
      .on('GET /api/v1/tokens', {
        tokens: [
          {
            ...base,
            id: 't1',
            name: 'laptop',
            status: 'active',
            revokedAt: null,
          },
          {
            ...base,
            id: 't2',
            name: 'old ci',
            status: 'expired',
            revokedAt: null,
          },
          {
            ...base,
            id: 't3',
            name: 'leaked',
            status: 'revoked',
            revokedAt: 1_791_000_000,
          },
        ],
      })
    const app = await open('/settings/tokens', server)
    await vi.waitFor(() => expect(pageText()).toContain('1 active of 3 created.'))
    expect(pageText()).toContain('Expired')
    expect(pageText()).toContain('Revoked')
    expect(pageText()).toMatch(/revoked /)
    const revokeButtons = app.wrapper.findAll('button').filter(button => button.attributes('aria-label')?.startsWith('Revoke '))
    expect(revokeButtons.map(button => button.attributes('aria-label'))).toEqual(['Revoke laptop'])
  })

  it('keeps the token name when the create fails and clears it after a create succeeds', async () => {
    const record = {
      id: 't1',
      name: 'laptop',
      scopes: ['memory:read'],
      createdAt: 1_790_000_000,
      expiresAt: 1_797_776_000,
      status: 'active' as const,
      revokedAt: null,
    }
    const server = new FakeServer()
      .on('GET /api/v1/tokens', { tokens: [] })
      .on('POST /api/v1/tokens', { error: 'rate_limited', message: 'Too many tokens. Wait a minute.' }, 429)
      .on('POST /api/v1/tokens', { token: 'kioku_pat_secret-value', record }, 201)
    const app = await open('/settings/tokens', server)
    const name = () => (app.wrapper.find('input[placeholder="Claude Code on my laptop"]').element as HTMLInputElement).value

    await app.wrapper.find('input[placeholder="Claude Code on my laptop"]').setValue('laptop')
    await app.wrapper.find('form[aria-label="Create a token"]').trigger('submit')
    await vi.waitFor(() => expect(pageText()).toContain('Too many tokens. Wait a minute.'))
    expect(name()).toBe('laptop')

    await app.wrapper.find('form[aria-label="Create a token"]').trigger('submit')
    await vi.waitFor(() => expect(dialog().textContent).toContain('kioku_pat_secret-value'))
    expect(name()).toBe('')
  })

  it.each(['click', 'Enter'])('signs out from the user menu with %s and clears cached dashboard data', async (activation) => {
    const server = new FakeServer()
      .on('GET /api/v1/notes', { items: [], next_cursor: null })
      .on('POST /api/v1/session/sign-out', null, 204)
    const app = await open('/notes', server)
    const queryClient = app.wrapper.vm.$.appContext.app.runWithContext(useQueryClient)
    expect(queryClient.getQueryCache().getAll().map(query => query.queryKey[0])).toEqual(expect.arrayContaining(['session', 'notes']))

    const menu = app.wrapper.find('button[aria-label="Signed in as owner. Account menu"]')
    await menu.trigger('keydown', { key: 'Enter' })
    const item = await vi.waitFor(() => {
      const item = document.body.querySelector<HTMLElement>('[role="menuitem"]')
      expect(item?.textContent?.trim()).toBe('Sign out')
      return item!
    })
    if (activation === 'click')
      item.click()
    else
      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await vi.waitFor(() => {
      expect(app.navigations).toEqual(['/sign-in?signed_out=1'])
      expect(queryClient.getQueryCache().getAll()).toEqual([])
    })
    expect(app.signIns).toEqual([])
    expect(server.callsTo('POST /api/v1/session/sign-out')[0]!.headers.get(CSRF_HEADER)).toBe(session.csrfToken)
  })

  it.each([
    ['/sign-in', 'Sign in to Kioku', '/'],
    ['/sign-in?signed_out=1', 'You\'re signed out', '/'],
    ['/sign-in?return_to=%2Fnotes%3Ftype%3Dfact', 'Sign in to Kioku', '/notes?type=fact'],
    ['/sign-in?return_to=https%3A%2F%2Fexample.com', 'Sign in to Kioku', '/'],
    ['/sign-in?return_to=%2F%2Fexample.com', 'Sign in to Kioku', '/'],
    ['/sign-in?return_to=%2F%5Cexample.com', 'Sign in to Kioku', '/'],
    ['/sign-in?return_to=%2F.%2F%2Fexample.com', 'Sign in to Kioku', '/'],
    ['/sign-in?return_to=%2Fnotes&return_to=%2Fsearch', 'Sign in to Kioku', '/'],
  ])('renders %s without a session and links to a safe return path', async (path, heading, returnTo) => {
    const server = new FakeServer({ signedIn: false })
    const app = await open(path, server)
    expect(app.wrapper.get('h1').text()).toBe(heading)
    expect(app.wrapper.get(`a[href="/login?return_to=${encodeURIComponent(returnTo)}"]`).text()).toBe('Sign in with GitHub')
    expect(server.calls).toEqual([])
    expect(app.signIns).toEqual([])
  })

  it('shows a new token once and forgets it after the owner dismisses it', async () => {
    const record = {
      id: 't1',
      name: 'laptop',
      scopes: ['memory:read', 'memory:write'],
      createdAt: 1_790_000_000,
      expiresAt: 1_797_776_000,
      status: 'active' as const,
      revokedAt: null,
    }
    const server = new FakeServer()
      .on('GET /api/v1/tokens', { tokens: [] })
      .on('GET /api/v1/tokens', {
        tokens: [record],
      })
      .on('POST /api/v1/tokens', { token: 'kioku_pat_secret-value', record }, 201)
    const app = await open('/settings/tokens', server)

    await app.wrapper.find('input[placeholder="Claude Code on my laptop"]').setValue('laptop')
    await app.wrapper.find('form[aria-label="Create a token"]').trigger('submit')
    await vi.waitFor(() => expect(dialog().textContent).toContain('kioku_pat_secret-value'))
    expect(server.callsTo('POST /api/v1/tokens')[0]!.body).toEqual({
      name: 'laptop',
      scopes: ['memory:read', 'memory:write'],
      expires_in_days: 90,
    })
    expect(server.callsTo('POST /api/v1/tokens')[0]!.headers.get('X-Kioku-CSRF')).toBe('csrf-token-1')

    button('I saved the token', dialog()).click()
    await vi.waitFor(() => expect(pageText()).not.toContain('kioku_pat_secret-value'))
    await vi.waitFor(() => expect(app.wrapper.find('button[aria-label="Revoke laptop"]').exists()).toBe(true))
  })
  it('shows the sentence that starts agent setup on Connected clients and copies it', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText },
    })
    const server = new FakeServer().on('GET /api/v1/clients', { clients: [] })
    await open('/settings/clients', server)

    const setupUrl = `${window.location.origin}/setup`
    const sentence = `Read ${setupUrl} and set up Kioku for me.`
    expect(pageText()).toContain('Connect an agent')
    expect(pageText()).toContain(sentence)
    expect(document.body.querySelector(`a[href="${setupUrl}"]`)?.textContent).toBe(setupUrl)

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy the sentence for the agent"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(sentence))
    await vi.waitFor(() => expect(button('Copied').textContent?.trim()).toBe('Copied'))
  })

  it('offers install links for Claude, Cursor and VS Code and copies the Claude Code and Codex commands, below the sentence', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText },
    })
    const server = new FakeServer().on('GET /api/v1/clients', { clients: [] })
    await open('/settings/clients', server)

    const mcpUrl = `${window.location.origin}/mcp`
    expect(mcpUrl).toBe('http://localhost:3000/mcp')
    const links = [
      ...document.body.querySelectorAll<HTMLAnchorElement>('a[href]'),
    ]
    const hrefOf = (label: string) => links.find(link => link.textContent?.trim() === label)?.getAttribute('href')
    expect(hrefOf('Add to Claude')).toBe('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl=http%3A%2F%2Flocalhost%3A3000%2Fmcp')
    expect(hrefOf('Add to Cursor')).toBe('cursor://anysphere.cursor-deeplink/mcp/install?name=kioku&config=eyJ1cmwiOiJodHRwOi8vbG9jYWxob3N0OjMwMDAvbWNwIn0%3D')
    expect(hrefOf('Add to VS Code')).toBe('vscode:mcp/install?%7B%22name%22%3A%22kioku%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22http%3A%2F%2Flocalhost%3A3000%2Fmcp%22%7D')

    const text = pageText()
    expect(text.indexOf('set up Kioku for me.')).toBeLessThan(text.indexOf('Add to Claude'))
    expect(text).toContain(`claude mcp add --transport http kioku ${mcpUrl}`)
    expect(text).toContain(`codex mcp add kioku --url ${mcpUrl}`)
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy the Claude Code command"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`claude mcp add --transport http kioku ${mcpUrl}`))
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy the Codex command"]')!.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`codex mcp add kioku --url ${mcpUrl}`))
  })

  it('shows the note counts, the notes waiting for vectors and the collections on Health', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/status', {
        notes: { active: 12, superseded: 2, archived: 1 },
        waiting_for_vectors: 3,
        collections: [
          {
            name: 'handbook',
            description: 'Team handbook',
            files: 41,
            updated_at: '2026-11-26T08:00:00.000Z',
          },
        ],
      })
      .on('GET /api/v1/drift', { error: 'not_found', message: 'No report yet.' }, 404)
    await open('/health', server)

    await vi.waitFor(() => expect(pageText()).toContain('12 active, 2 superseded and 1 archived notes.'))
    expect(pageText()).toContain('3 notes wait for vectors.')
    const collections = document.body.querySelector('[aria-label="Collections"]')!
    expect(collections.textContent).toContain('handbook')
    expect(collections.textContent).toContain('Team handbook')
    expect(collections.textContent).toContain('41 files, changed')
    expect(pageText()).toContain('No reconcile report exists yet.')
  })

  it('says that no note waits for vectors and that the vault has no collections', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/status', {
        notes: { active: 1, superseded: 0, archived: 0 },
        waiting_for_vectors: 0,
        collections: [],
      })
      .on('GET /api/v1/drift', { error: 'not_found', message: 'No report yet.' }, 404)
    await open('/health', server)

    await vi.waitFor(() => expect(pageText()).toContain('1 active, 0 superseded and 0 archived notes.'))
    expect(pageText()).not.toContain('wait for vectors')
    expect(document.body.querySelector('[aria-label="Collections"]')!.textContent).toContain('None. Add a folder of Markdown files with kioku collection add.')
  })
})
