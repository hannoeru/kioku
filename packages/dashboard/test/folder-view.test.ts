import type { NoteSummary } from '../src/api/types'
import type { Mounted } from './harness'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOLDERS_NOTES_MAX } from '../src/api/types'
import { note, noteId, otherId, summary } from './fixtures'
import { button, dialog, FakeServer, mountApp, pageText, settle } from './harness'

const deepId = '01JD0000000000000000000003'
const rootNoteId = '01JD0000000000000000000004'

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

function folderList(): HTMLUListElement {
  const list = document.body.querySelector<HTMLUListElement>('ul[aria-label="Notes by folder"]')
  if (!list)
    throw new Error(`no folder list in:\n${document.body.textContent}`)
  return list
}

function folderItem(overrides: Partial<NoteSummary> & Pick<NoteSummary, 'id' | 'title' | 'path'>): NoteSummary {
  return {
    type: 'fact',
    status: 'active',
    tags: [],
    pinned: false,
    version: 1,
    lang: null,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-11-21T09:00:00.000Z',
    ...overrides,
  }
}

describe('notes folder view', () => {
  it('switches between List and Folders via ?view=folders, updates sort labels, and preserves view across note clicks and filter changes', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/notes', {
        items: [
          summary(1),
        ],
        next_cursor: null,
      })
      .on('GET /api/v1/folders', {
        items: [
          folderItem({
            id: noteId,
            title: 'Primary store',
            path: 'projects/kioku/store',
            type: 'decision',
            pinned: true,
          }),
          folderItem({
            id: otherId,
            title: '東京の天気',
            path: 'handbook/tokyo',
            type: 'note',
            lang: 'ja',
          }),
          folderItem({
            id: rootNoteId,
            title: 'Inbox',
            path: 'inbox',
            type: 'fact',
          }),
        ],
        collections: ['handbook'],
        total: 3,
        truncated: false,
      })
      .on(`GET /api/v1/notes/${otherId}`, {
        note: note({
          id: otherId,
          title: '東京の天気',
          path: 'handbook/tokyo',
          type: 'note',
          lang: 'ja',
        }),
      })

    const app = await open('/notes', server)
    expect(server.callsTo('GET /api/v1/notes')).toHaveLength(1)
    expect(server.callsTo('GET /api/v1/folders')).toHaveLength(0)
    expect(button('List').getAttribute('aria-pressed')).toBe('true')
    expect(button('Folders').getAttribute('aria-pressed')).toBe('false')
    expect(document.body.querySelector('button[aria-label="Sort by"]')?.textContent).toContain('Last updated')

    button('Folders').click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.query.view).toBe('folders'))
    await vi.waitFor(() => expect(document.body.querySelector('ul[aria-label="Notes by folder"]')).not.toBeNull())
    expect(server.callsTo('GET /api/v1/folders')).toHaveLength(1)
    expect(button('Folders').getAttribute('aria-pressed')).toBe('true')
    expect(button('List').getAttribute('aria-pressed')).toBe('false')
    expect(document.body.querySelector('button[aria-label="Sort notes inside folders"]')?.textContent).toContain('Notes: Last updated')

    const tokyoLink = [
      ...folderList().querySelectorAll<HTMLAnchorElement>('a'),
    ].find(anchor => anchor.textContent?.includes('東京の天気'))!
    tokyoLink.click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${otherId}?view=folders`))
    await vi.waitFor(() => expect(tokyoLink.getAttribute('aria-current')).toBe('page'))

    const prefixInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Folder"]')!
    prefixInput.value = 'projects/'
    prefixInput.dispatchEvent(new Event('input'))
    await settle()
    await app.wrapper.find('form[aria-label="Filter notes"]').trigger('submit')
    await vi.waitFor(() => expect(app.router.currentRoute.value.query).toEqual({
      path_prefix: 'projects/',
      view: 'folders',
    }))
    await vi.waitFor(() => expect(server.callsTo('GET /api/v1/folders')).toHaveLength(2))
    expect(Object.fromEntries(server.callsTo('GET /api/v1/folders')[1]!.query)).toEqual({ path_prefix: 'projects/' })

    button('List').click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.query).toEqual({ path_prefix: 'projects/' }))
    expect(app.router.currentRoute.value.query.view).toBeUndefined()
  })

  it('renders the tree as disclosure lists without tree roles, with aria-controls on each folder and the note language on each title', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({
            id: otherId,
            title: '東京の天気',
            path: 'handbook/tokyo',
            type: 'note',
            lang: 'ja',
          }),
        ],
        collections: ['handbook'],
        total: 1,
        truncated: false,
      })

    await open('/notes?view=folders', server)
    await vi.waitFor(() => expect(document.body.querySelector('ul[aria-label="Notes by folder"]')).not.toBeNull())

    const list = folderList()
    expect(list.getAttribute('role')).toBeNull()
    expect(list.querySelector('[role="treeitem"]')).toBeNull()
    expect(list.querySelector('[role="group"]')).toBeNull()
    expect(list.querySelector('[aria-selected]')).toBeNull()
    const handbookBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="handbook collection, 1 note"]')!
    expect(handbookBtn.getAttribute('aria-expanded')).toBe('true')
    const controlsId = handbookBtn.getAttribute('aria-controls')
    expect(controlsId).toBeTruthy()
    expect(document.getElementById(controlsId!)?.tagName).toBe('UL')
    const tokyoLink = [
      ...list.querySelectorAll<HTMLAnchorElement>('a'),
    ].find(anchor => anchor.textContent?.includes('東京の天気'))!
    expect(tokyoLink.querySelector('[lang]')?.getAttribute('lang')).toBe('ja')
  })

  it('expands top-level folders by default on small vaults, toggles disclosure buttons, announces pinned notes, and supports expand/collapse all', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({
            id: noteId,
            title: 'Overview',
            path: 'projects/overview',
            pinned: true,
          }),
          folderItem({ id: deepId, title: 'Deep spec', path: 'projects/kioku/deep' }),
          folderItem({ id: otherId, title: 'Fact one', path: 'facts/one' }),
        ],
        collections: [],
        total: 3,
        truncated: false,
      })

    await open('/notes?view=folders', server)
    await vi.waitFor(() => expect(document.body.querySelector('ul[aria-label="Notes by folder"]')).not.toBeNull())

    expect(folderList().textContent).toContain('Overview')
    expect(folderList().textContent).toContain('Fact one')
    expect(folderList().textContent).not.toContain('Deep spec')

    const overviewLink = [
      ...folderList().querySelectorAll<HTMLAnchorElement>('a'),
    ].find(anchor => anchor.textContent?.includes('Overview'))!
    expect(overviewLink.querySelector('.sr-only')?.textContent).toBe('Pinned')

    const kiokuBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="kioku, 1 note"]')!
    expect(kiokuBtn.getAttribute('aria-expanded')).toBe('false')
    kiokuBtn.click()
    await vi.waitFor(() => expect(folderList().textContent).toContain('Deep spec'))
    expect(kiokuBtn.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(kiokuBtn.getAttribute('aria-controls')!)?.textContent).toContain('Deep spec')

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Collapse all folders"]')!.click()
    await vi.waitFor(() => expect(folderList().textContent).not.toContain('Overview'))
    expect(folderList().textContent).not.toContain('Fact one')
    expect(folderList().textContent).not.toContain('Deep spec')

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Expand all folders"]')!.click()
    await vi.waitFor(() => expect(folderList().textContent).toContain('Deep spec'))
    expect(folderList().textContent).toContain('Overview')
    expect(folderList().textContent).toContain('Fact one')
  })

  it('starts collapsed when items exceed 50 even with few top-level folders, auto-expands the open note ancestors, and respects manual collapse', async () => {
    const items: NoteSummary[] = []
    for (let folderIndex = 0; folderIndex < 3; folderIndex++) {
      for (let noteIndex = 0; noteIndex < 20; noteIndex++) {
        const id = `01JD00000000000000000${String(folderIndex * 20 + noteIndex).padStart(5, '0')}`
        items.push(folderItem({
          id,
          title: `Note ${folderIndex}-${noteIndex}`,
          path: `dir-${folderIndex}/sub-${folderIndex}/note-${noteIndex}`,
        }))
      }
    }
    const target = items[0]!
    const another = items[40]!
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items,
        collections: [],
        total: items.length,
        truncated: false,
      })
      .on(`GET /api/v1/notes/${target.id}`, {
        note: note({ id: target.id, title: target.title, path: target.path }),
      })
      .on(`GET /api/v1/notes/${another.id}`, {
        note: note({ id: another.id, title: another.title, path: another.path }),
      })

    const app = await open(`/notes/${target.id}?view=folders`, server)
    const listText = () => folderList().textContent ?? ''
    await vi.waitFor(() => expect(listText()).toContain(target.title))
    expect(listText()).not.toContain(another.title)

    document.body.querySelector<HTMLButtonElement>('button[aria-label="dir-0, 20 notes"]')!.click()
    await vi.waitFor(() => expect(listText()).not.toContain('sub-0'))
    expect(listText()).not.toContain(target.title)

    await app.router.push({
      name: 'note',
      params: { id: another.id },
      query: { view: 'folders' },
    })
    await vi.waitFor(() => expect(listText()).toContain(another.title))
  })

  it('resets expansion state when non-sort filters change so filtered folders re-evaluate smart defaults', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({ id: noteId, title: 'Overview', path: 'projects/overview' }),
          folderItem({ id: otherId, title: 'Fact one', path: 'facts/one' }),
        ],
        collections: [],
        total: 2,
        truncated: false,
      })
      .on('GET /api/v1/folders', {
        items: [
          folderItem({ id: noteId, title: 'Overview', path: 'projects/overview' }),
        ],
        collections: [],
        total: 1,
        truncated: false,
      })

    const app = await open('/notes?view=folders', server)
    await vi.waitFor(() => expect(folderList().textContent).toContain('Overview'))

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Collapse all folders"]')!.click()
    await vi.waitFor(() => expect(folderList().textContent).not.toContain('Overview'))

    const prefixInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Folder"]')!
    prefixInput.value = 'projects/'
    prefixInput.dispatchEvent(new Event('input'))
    await settle()
    await app.wrapper.find('form[aria-label="Filter notes"]').trigger('submit')

    await vi.waitFor(() => expect(server.callsTo('GET /api/v1/folders')).toHaveLength(2))
    await vi.waitFor(() => expect(folderList().textContent).toContain('Overview'))
  })

  it('steps through only visible tree notes with ArrowDown and ArrowUp, and ignores them on note-edit', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({ id: noteId, title: 'Alpha', path: 'alpha/one' }),
          folderItem({ id: deepId, title: 'Hidden deep', path: 'alpha/nested/deep' }),
          folderItem({ id: otherId, title: 'Beta', path: 'beta/one' }),
          folderItem({ id: rootNoteId, title: 'Root note', path: 'root-note' }),
        ],
        collections: [],
        total: 4,
        truncated: false,
      })
      .on(`GET /api/v1/notes/${noteId}`, {
        note: note({ id: noteId, title: 'Alpha', path: 'alpha/one' }),
      })
      .on(`GET /api/v1/notes/${otherId}`, {
        note: note({ id: otherId, title: 'Beta', path: 'beta/one' }),
      })
      .on(`GET /api/v1/notes/${rootNoteId}`, {
        note: note({ id: rootNoteId, title: 'Root note', path: 'root-note' }),
      })

    const app = await open('/notes?view=folders', server)
    await vi.waitFor(() => expect(pageText()).toContain('Alpha'))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${noteId}?view=folders`))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${otherId}?view=folders`))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${rootNoteId}?view=folders`))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${otherId}?view=folders`))

    await app.router.push({
      name: 'note-edit',
      params: { id: otherId },
      query: { view: 'folders' },
    })
    await settle()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await settle()
    expect(app.router.currentRoute.value.name).toBe('note-edit')
  })

  it('does nothing on ArrowDown and ArrowUp when the open note is not visible in the folder tree: in a collapsed folder, or not in the loaded notes', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({ id: noteId, title: 'Alpha', path: 'alpha/one' }),
          folderItem({ id: otherId, title: 'Beta', path: 'beta/one' }),
        ],
        collections: [],
        total: 2,
        truncated: false,
      })
      .on(`GET /api/v1/notes/${otherId}`, {
        note: note({ id: otherId, title: 'Beta', path: 'beta/one' }),
      })
      .on(`GET /api/v1/notes/${rootNoteId}`, {
        note: note({ id: rootNoteId, title: 'Not loaded', path: 'elsewhere/not-loaded' }),
      })

    const app = await open(`/notes/${otherId}?view=folders`, server)
    await vi.waitFor(() => expect(folderList().textContent).toContain('Beta'))
    document.body.querySelector<HTMLButtonElement>('button[aria-label="beta, 1 note"]')!.click()
    await vi.waitFor(() => expect(folderList().textContent).not.toContain('Beta'))
    for (const key of ['ArrowDown', 'ArrowUp']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      await settle()
      expect(app.router.currentRoute.value.fullPath, `${key} from a collapsed folder`).toBe(`/notes/${otherId}?view=folders`)
    }

    await app.router.push({
      name: 'note',
      params: { id: rootNoteId },
      query: { view: 'folders' },
    })
    await settle()
    for (const key of ['ArrowDown', 'ArrowUp']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      await settle()
      expect(app.router.currentRoute.value.fullPath, `${key} from a note that is not loaded`).toBe(`/notes/${rootNoteId}?view=folders`)
    }
  })

  it('shows empty state, error retry, and truncation alert while hiding partial folder counts', async () => {
    const emptyServer = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [],
        collections: [],
        total: 0,
        truncated: false,
      })
    const emptyApp = await open('/notes?view=folders', emptyServer)
    await vi.waitFor(() => expect(pageText()).toContain('No notes match these filters'))
    emptyApp.wrapper.unmount()

    const errorServer = new FakeServer()
      .on('GET /api/v1/folders', { error: 'internal', message: 'Temporary failure.' }, 500)
      .on('GET /api/v1/folders', {
        items: [
          folderItem({ id: noteId, title: 'Recovered', path: 'docs/sub/recovered' }),
          folderItem({ id: otherId, title: 'Guide', path: 'handbook/guide' }),
        ],
        collections: ['handbook'],
        total: FOLDERS_NOTES_MAX + 12,
        truncated: true,
      })
    await open('/notes?view=folders', errorServer)
    await vi.waitFor(() => expect(pageText()).toContain('Temporary failure.'))
    button('Try again').click()
    await vi.waitFor(() => expect(pageText()).toContain('Guide'))
    expect(pageText()).toContain(`Showing the first ${FOLDERS_NOTES_MAX.toLocaleString()} of ${(FOLDERS_NOTES_MAX + 12).toLocaleString()} notes.`)
    expect(pageText()).toContain('3 folders · 2 notes')
    expect(pageText().split(`of ${(FOLDERS_NOTES_MAX + 12).toLocaleString()} notes`)).toHaveLength(2)

    const docsBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="docs"]')!
    expect(docsBtn.textContent?.trim()).toBe('docs')
    const subBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="sub"]')!
    expect(subBtn.textContent?.trim()).toBe('sub')
    const handbookBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="handbook collection"]')!
    expect(handbookBtn.textContent?.replace(/\s+/g, ' ').trim()).toBe('handbookcollection')
  })

  it('invalidates the folders query when a note changes', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({
            id: noteId,
            title: 'Primary store',
            path: 'decisions/primary-store',
            type: 'decision',
          }),
        ],
        collections: [],
        total: 1,
        truncated: false,
      })
      .on('GET /api/v1/folders', {
        items: [],
        collections: [],
        total: 0,
        truncated: false,
      })
      .on(`GET /api/v1/notes/${noteId}`, {
        note: note(),
      })
      .on(`POST /api/v1/notes/${noteId}/forget`, {
        results: [
          { id: noteId, result: 'archived' },
        ],
      })

    await open(`/notes/${noteId}?view=folders`, server)
    await vi.waitFor(() => expect(server.callsTo('GET /api/v1/folders')).toHaveLength(1))

    button('Archive or delete').click()
    await vi.waitFor(() => expect(dialog().textContent).toContain('Archive'))
    const reason = document.body.querySelector<HTMLInputElement>('input[data-field="archive-reason"]')!
    reason.value = 'Done'
    reason.dispatchEvent(new Event('input'))
    await settle()
    button('Archive this note', dialog()).click()

    await vi.waitFor(() => expect(server.callsTo('GET /api/v1/folders')).toHaveLength(2))
  })
})
