import type { NoteSummary } from '../src/api/types'
import { describe, expect, it } from 'vitest'
import { ancestorFolders, buildFolderTree, collectAllFolderPaths, flattenVisibleNoteIds } from '../src/lib/folders'

function item(id: string, path: string, overrides: Partial<NoteSummary> = {}): NoteSummary {
  return {
    id,
    title: overrides.title ?? path.split('/').at(-1) ?? path,
    type: 'fact',
    path,
    status: 'active',
    tags: [],
    pinned: false,
    version: 1,
    lang: null,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-11-20T10:00:00.000Z',
    ...overrides,
  }
}

describe('buildFolderTree', () => {
  it('returns an empty tree for empty items', () => {
    expect(buildFolderTree({
      items: [],
      collections: ['handbook'],
    })).toEqual([])
  })

  it('builds nested folders sorted alphabetically while preserving server note order inside each folder', () => {
    const n1 = item('n1', 'projects/kioku/arch', { title: 'Architecture' })
    const n2 = item('n2', 'projects/kioku/beta', { title: 'Beta' })
    const n3 = item('n3', 'Alpha/first', { title: 'First' })
    const n4 = item('n4', 'projects/overview', { title: 'Overview' })
    const n5 = item('n5', 'projects/kioku/api/routes', { title: 'Routes' })
    const root = item('n6', 'inbox', { title: 'Inbox' })

    const tree = buildFolderTree({
      items: [n1, n2, n3, n4, n5, root],
      collections: [],
    })

    expect(tree.map(node => [
      node.kind,
      node.key,
      node.name,
      node.depth,
    ])).toEqual([
      ['folder', 'folder:Alpha', 'Alpha', 0],
      [
        'folder',
        'folder:projects',
        'projects',
        0,
      ],
      ['note', 'note:n6', 'inbox', 0],
    ])

    const projects = tree[1]!
    expect(projects.kind).toBe('folder')
    if (projects.kind !== 'folder')
      return
    expect(projects.noteCount).toBe(4)
    expect(projects.children.map(node => [node.kind, node.name, node.depth])).toEqual([
      ['folder', 'kioku', 1],
      ['note', 'overview', 1],
    ])

    const kioku = projects.children[0]!
    expect(kioku.kind).toBe('folder')
    if (kioku.kind !== 'folder')
      return
    expect(kioku.noteCount).toBe(3)
    // Subfolders come before notes, and notes keep server order (n1 before n2).
    expect(kioku.children.map(node => [node.kind, node.name, node.depth])).toEqual([
      ['folder', 'api', 2],
      ['note', 'arch', 2],
      ['note', 'beta', 2],
    ])
  })

  it('handles a note and folder sharing the same path without key collisions', () => {
    const rootNote = item('n1', 'foo', { title: 'Foo note' })
    const childNote = item('n2', 'foo/bar', { title: 'Bar note' })
    const deepNote = item('n3', 'foo/bar/baz', { title: 'Baz note' })

    const tree = buildFolderTree({
      items: [rootNote, childNote, deepNote],
      collections: [],
    })

    expect(tree.map(node => node.key)).toEqual(['folder:foo', 'note:n1'])
    const foo = tree[0]!
    expect(foo.kind).toBe('folder')
    if (foo.kind !== 'folder')
      return
    // Folder `foo` counts only notes inside `foo/...` (not sibling note `foo`).
    expect(foo.noteCount).toBe(2)
    expect(foo.children.map(node => node.key)).toEqual(['folder:foo/bar', 'note:n2'])
    const bar = foo.children[0]!
    expect(bar.kind).toBe('folder')
    if (bar.kind !== 'folder')
      return
    expect(bar.noteCount).toBe(1)
    expect(bar.children.map(node => node.key)).toEqual(['note:n3'])
  })

  it('marks only top-level folders whose name is in collections as isCollection', () => {
    const colNote = item('n1', 'handbook/onboarding')
    const nestedSameName = item('n2', 'projects/handbook/notes')

    const tree = buildFolderTree({
      items: [colNote, nestedSameName],
      collections: ['handbook'],
    })

    const handbook = tree[0]!
    const projects = tree[1]!
    expect(handbook.kind === 'folder' && handbook.isCollection).toBe(true)
    expect(projects.kind === 'folder' && projects.isCollection).toBe(false)
    if (projects.kind === 'folder') {
      const nested = projects.children[0]!
      expect(nested.kind === 'folder' && nested.isCollection).toBe(false)
    }
  })

  it('orders folders case-insensitively with a deterministic tie-breaker', () => {
    const tree = buildFolderTree({
      items: [
        item('n1', 'zebra/a'),
        item('n2', 'Beta/a'),
        item('n3', 'alpha/a'),
        item('n4', 'beta/a'),
      ],
      collections: [],
    })

    expect(tree.map(node => node.name)).toEqual(['alpha', 'beta', 'Beta', 'zebra'])
  })
})

describe('ancestorFolders', () => {
  it('returns every parent folder path from shallowest to deepest', () => {
    expect(ancestorFolders('projects/kioku/api/routes')).toEqual([
      'projects',
      'projects/kioku',
      'projects/kioku/api',
    ])
    expect(ancestorFolders('facts/one')).toEqual(['facts'])
    expect(ancestorFolders('root-only')).toEqual([])
    expect(ancestorFolders('')).toEqual([])
  })
})

describe('collectAllFolderPaths and flattenVisibleNoteIds', () => {
  it('collects all folder paths and flattens only visible notes in visual order', () => {
    const tree = buildFolderTree({
      items: [
        item('n-root', 'readme'),
        item('n-b1', 'b/one'),
        item('n-a1', 'a/sub/deep'),
        item('n-a2', 'a/top'),
        item('n-a3', 'a/second'),
      ],
      collections: [],
    })

    expect(collectAllFolderPaths(tree)).toEqual(['a', 'a/sub', 'b'])

    // Nothing expanded: only root notes are visible.
    expect(flattenVisibleNoteIds(tree, new Set())).toEqual(['n-root'])

    // Only `a` expanded (`a/sub` stays collapsed).
    expect(flattenVisibleNoteIds(tree, new Set(['a']))).toEqual(['n-a2', 'n-a3', 'n-root'])

    // `a` and `a/sub` expanded: deep note appears before direct notes of `a`.
    expect(flattenVisibleNoteIds(tree, new Set(['a', 'a/sub']))).toEqual(['n-a1', 'n-a2', 'n-a3', 'n-root'])

    // Everything expanded.
    expect(flattenVisibleNoteIds(tree, new Set(collectAllFolderPaths(tree)))).toEqual([
      'n-a1',
      'n-a2',
      'n-a3',
      'n-b1',
      'n-root',
    ])

    // Expanding a nested folder whose parent is collapsed does not expose its notes.
    expect(flattenVisibleNoteIds(tree, new Set(['a/sub']))).toEqual(['n-root'])
  })
})
