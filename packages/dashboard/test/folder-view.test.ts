import type { FolderNoteSummary } from '../src/api/types'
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

function folderItem(overrides: Partial<FolderNoteSummary> & Pick<FolderNoteSummary, 'id' | 'title' | 'path'>): FolderNoteSummary {
  return {
    type: 'fact',
    status: 'active',
    pinned: false,
    lang: null,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-11-21T09:00:00.000Z',
    ...overrides,
  }
}

describe('notes folder view', () => {
  it('switches between List and Folders via ?view=folders and preserves view across note clicks and filter changes', async () => {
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

    button('Folders').click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.query.view).toBe('folders'))
    await vi.waitFor(() => expect(document.body.querySelector('[role="tree"]')).not.toBeNull())
    expect(server.callsTo('GET /api/v1/folders')).toHaveLength(1)
    expect(button('Folders').getAttribute('aria-pressed')).toBe('true')
    expect(button('List').getAttribute('aria-pressed')).toBe('false')

    // Collection folder shows its label and note title carries lang="ja".
    const handbookBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="handbook collection, 1 note"]')
    expect(handbookBtn).not.toBeNull()
    const tokyoLink = [
      ...document.body.querySelectorAll<HTMLAnchorElement>('[role="tree"] a'),
    ].find(anchor => anchor.textContent?.includes('東京の天気'))!
    expect(tokyoLink.querySelector('[lang]')?.getAttribute('lang')).toBe('ja')

    // Clicking a note keeps ?view=folders in the URL and marks it active.
    tokyoLink.click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${otherId}?view=folders`))
    await vi.waitFor(() => expect(tokyoLink.getAttribute('aria-current')).toBe('page'))

    // Applying a filter keeps ?view=folders and passes the filter to GET /api/v1/folders.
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

    // Switching back to List drops view from the URL while keeping the filter.
    button('List').click()
    await vi.waitFor(() => expect(app.router.currentRoute.value.query).toEqual({ path_prefix: 'projects/' }))
    expect(app.router.currentRoute.value.query.view).toBeUndefined()
  })

  it('expands top-level folders by default on small vaults, toggles folders, and supports expand/collapse all', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/folders', {
        items: [
          folderItem({ id: noteId, title: 'Overview', path: 'projects/overview' }),
          folderItem({ id: deepId, title: 'Deep spec', path: 'projects/kioku/deep' }),
          folderItem({ id: otherId, title: 'Fact one', path: 'facts/one' }),
        ],
        collections: [],
        total: 3,
        truncated: false,
      })

    await open('/notes?view=folders', server)
    await vi.waitFor(() => expect(document.body.querySelector('[role="tree"]')).not.toBeNull())

    // Top-level folders are expanded; nested subfolder `kioku` starts collapsed.
    expect(pageText()).toContain('Overview')
    expect(pageText()).toContain('Fact one')
    expect(pageText()).not.toContain('Deep spec')

    // Expanding nested folder reveals deep note.
    document.body.querySelector<HTMLButtonElement>('button[aria-label="kioku, 1 note"]')!.click()
    await vi.waitFor(() => expect(pageText()).toContain('Deep spec'))

    // Collapse all hides all notes inside folders.
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Collapse all folders"]')!.click()
    await vi.waitFor(() => expect(pageText()).not.toContain('Overview'))
    expect(pageText()).not.toContain('Fact one')
    expect(pageText()).not.toContain('Deep spec')

    // Expand all reveals every folder including nested ones.
    document.body.querySelector<HTMLButtonElement>('button[aria-label="Expand all folders"]')!.click()
    await vi.waitFor(() => expect(pageText()).toContain('Deep spec'))
    expect(pageText()).toContain('Overview')
    expect(pageText()).toContain('Fact one')
  })

  it('starts collapsed on large vaults with many top-level folders, auto-expands the open note ancestors, and respects manual collapse', async () => {
    const items: FolderNoteSummary[] = []
    for (let folderIndex = 0; folderIndex < 10; folderIndex++) {
      for (let noteIndex = 0; noteIndex < 6; noteIndex++) {
        const id = `01JD00000000000000000${String(folderIndex * 10 + noteIndex).padStart(5, '0')}`
        items.push(folderItem({
          id,
          title: `Note ${folderIndex}-${noteIndex}`,
          path: `dir-${folderIndex}/sub-${folderIndex}/note-${noteIndex}`,
        }))
      }
    }
    const target = items[0]!
    const another = items[12]!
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
    const tree = () => document.body.querySelector('[role="tree"]')!.textContent ?? ''
    await vi.waitFor(() => expect(tree()).toContain(target.title))
    // Unrelated top-level folders stay collapsed.
    expect(tree()).not.toContain(another.title)

    // User manually collapses dir-0; it stays collapsed for the same open note.
    document.body.querySelector<HTMLButtonElement>('button[aria-label="dir-0, 6 notes"]')!.click()
    await vi.waitFor(() => expect(tree()).not.toContain('sub-0'))
    expect(tree()).not.toContain(target.title)

    // Navigating to a note in dir-2 auto-expands dir-2 and dir-2/sub-2.
    await app.router.push({
      name: 'note',
      params: { id: another.id },
      query: { view: 'folders' },
    })
    await vi.waitFor(() => expect(tree()).toContain(another.title))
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
    // Visible order is Alpha (`alpha/one`), Beta (`beta/one`), Root note (`root-note`); `alpha/nested` is collapsed.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${noteId}?view=folders`))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${otherId}?view=folders`))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${rootNoteId}?view=folders`))

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await vi.waitFor(() => expect(app.router.currentRoute.value.fullPath).toBe(`/notes/${otherId}?view=folders`))

    // On note-edit, arrow keys are ignored.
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

  it('shows empty state, error retry, and truncation alert', async () => {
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
          folderItem({ id: noteId, title: 'Recovered', path: 'docs/recovered' }),
        ],
        collections: [],
        total: FOLDERS_NOTES_MAX + 12,
        truncated: true,
      })
    await open('/notes?view=folders', errorServer)
    await vi.waitFor(() => expect(pageText()).toContain('Temporary failure.'))
    button('Try again').click()
    await vi.waitFor(() => expect(pageText()).toContain('Recovered'))
    expect(pageText()).toContain(`Showing the first ${FOLDERS_NOTES_MAX.toLocaleString()} of ${(FOLDERS_NOTES_MAX + 12).toLocaleString()} notes.`)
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
