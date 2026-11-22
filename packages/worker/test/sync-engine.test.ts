import type { MirrorNote } from '../src/markdown/note'
import type { ChangedFile, SyncAction, SyncFile } from '../src/sync/model'
import { describe, expect, it } from 'vitest'
import { renderNote } from '../src/markdown/note'
import { conflictCopyPath, isNoteFile, notesBehind, parseSyncedFile, planInbound, planOutbound } from '../src/sync/engine'

const noteId = '01JC0000000000000000000001'
const row: SyncFile = {
  note_id: noteId,
  path: 'decision/primary-store.md',
  version: 3,
  blob_sha: 'a'.repeat(40),
}
const encoder = new TextEncoder()

function change(path: string, status: ChangedFile['status'], blob_sha = 'b'.repeat(40), previous_path?: string): ChangedFile {
  return {
    path,
    status,
    blob_sha,
    ...(previous_path !== undefined && { previous_path }),
  }
}

function apply(path: string, note_id: string | null = null, base_version: number | null = null): Extract<SyncAction, { kind: 'apply' }> {
  return {
    kind: 'apply',
    path,
    blob_sha: 'b'.repeat(40),
    note_id,
    base_version,
  }
}

function kiokuFile(extra: { path?: string, version?: number, body?: string } = {}): string {
  return renderNote({
    id: noteId,
    title: 'Primary store',
    type: 'decision',
    tags: ['kioku'],
    path: extra.path ?? 'decision/primary-store',
    topic_key: 'kioku/primary-store',
    status: 'active',
    version: extra.version ?? 3,
    supersedes: null,
    superseded_by: null,
    pinned: true,
    source: { client: 'test' },
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    extra_frontmatter: {
      aliases: ['store'],
    },
    body: extra.body ?? 'Durable Objects.\n',
  })
}

describe('inbound rules', () => {
  it('does nothing for a file whose blob SHA is the one in the sync state (Kioku\'s own commit coming back)', () => {
    expect(planInbound([row], [
      change(row.path, 'modified', row.blob_sha),
      change(row.path, 'added', row.blob_sha),
    ])).toEqual([
      { kind: 'echo', path: row.path },
      { kind: 'echo', path: row.path },
    ])
  })

  it('applies a modified tracked file with the sync state\'s note and version as the base', () => {
    expect(planInbound([row], [
      change(row.path, 'modified'),
    ])).toEqual([
      apply(row.path, noteId, 3),
    ])
  })

  it('applies an added file that the sync state does not know, with no note and no base version', () => {
    expect(planInbound([row], [
      change('日記/会議 メモ.md', 'added'),
    ])).toEqual([
      apply('日記/会議 メモ.md'),
    ])
  })

  it('applies a tracked file that moved at its new path, with the old row as the base and the old path named', () => {
    expect(planInbound([row], [
      change('decision/store.md', 'renamed', row.blob_sha, row.path),
      change('inbox/new name.md', 'renamed', 'b'.repeat(40), 'inbox/old name.md'),
    ])).toEqual([
      {
        kind: 'apply',
        path: 'decision/store.md',
        blob_sha: row.blob_sha,
        note_id: noteId,
        base_version: 3,
        previous_path: row.path,
      },
      apply('inbox/new name.md'),
    ])
  })

  it('puts archives after every apply, so an added file with the same id can move the note first', () => {
    expect(planInbound([row], [
      change(row.path, 'removed'),
      change('moved/store.md', 'added'),
    ]).map(action => action.kind)).toEqual(['apply', 'archive'])
  })

  it('makes an archive action for a removed tracked file, also when it moved out of the note files, and nothing for an untracked one', () => {
    expect(planInbound([row], [
      change(row.path, 'removed'),
    ])).toEqual([
      { kind: 'archive', path: row.path, note_id: noteId },
    ])
    expect(planInbound([row], [
      change('.trash/primary-store.md', 'renamed', 'b'.repeat(40), row.path),
    ])).toEqual([
      { kind: 'archive', path: row.path, note_id: noteId },
    ])
    expect(planInbound([row], [
      change('inbox/gone.md', 'removed'),
    ])).toEqual([])
  })

  it('ignores dot folders, conflict copies, the root README.md and files that are not Markdown', () => {
    const ignored = [
      '.obsidian/workspace.json',
      '.obsidian/snippets/a.md',
      '.trash/old.md',
      'notes/.hidden.md',
      'decision/primary-store.conflict-20261122T0100.md',
      'README.md',
      'attachments/photo.png',
      'notes/a.MD',
    ]
    expect(ignored.filter(isNoteFile)).toEqual([])
    expect(planInbound([], ignored.map(path => change(path, 'added')))).toEqual([])
    expect(isNoteFile('projects/README.md')).toBe(true)
  })

  it('skips a file whose name is not a valid note path, with an invalid issue', () => {
    for (const path of [
      'a:b.md',
      'notes/what?.md',
      'notes/ leading.md',
      'trailing /a.md',
      'tab\there.md',
    ]) {
      expect(planInbound([], [
        change(path, 'added'),
      ])).toEqual([
        {
          kind: 'skip',
          issue: {
            path,
            reason: 'invalid',
            message: expect.stringContaining('not a valid note path'),
          },
        },
      ])
    }
  })
})

describe('parsing a synced file', () => {
  it('takes the fields from a Kioku file, the path from its location and the base version from the sync state', () => {
    const parsed = parseSyncedFile(apply('decision/moved store.md', noteId, 5), encoder.encode(kiokuFile({ path: 'somewhere/else', version: 3 })))
    expect(parsed).toEqual({
      kind: 'input',
      input: {
        id: noteId,
        base_version: 5,
        tracked: true,
        path: 'decision/moved store',
        fields: {
          title: 'Primary store',
          type: 'decision',
          tags: ['kioku'],
          topic_key: 'kioku/primary-store',
          pinned: true,
        },
        extra_frontmatter: {
          aliases: ['store'],
        },
        body: 'Durable Objects.\n',
      },
    })
  })

  it('takes the id and the base version from the frontmatter of a Kioku file that the sync state does not know, and marks it untracked', () => {
    const parsed = parseSyncedFile(apply('decision/primary-store.md'), encoder.encode(kiokuFile({ version: 2 })))
    expect(parsed).toMatchObject({
      kind: 'input',
      input: { id: noteId, base_version: 2, tracked: false },
    })
  })

  it('reads a plain Obsidian file with the import rules: the title from the file name, extra properties kept', () => {
    const text = '---\ntags:\n  - meeting\n  - "#kioku"\naliases: [standup]\n---\n# Notes\n\n- [x] done\n'
    expect(parseSyncedFile(apply('日記/会議 メモ.md'), encoder.encode(text))).toEqual({
      kind: 'input',
      input: {
        id: null,
        base_version: null,
        tracked: false,
        path: '日記/会議 メモ',
        fields: {
          title: '会議 メモ',
          type: 'note',
          tags: ['meeting', 'kioku'],
          topic_key: null,
          pinned: false,
        },
        extra_frontmatter: {
          aliases: ['standup'],
        },
        body: '# Notes\n\n- [x] done\n',
      },
    })
  })

  it('reads a file with CRLF line ends and a byte order mark as if it had LF', () => {
    const lf = kiokuFile()
    const crlf = `\uFEFF${lf.replaceAll('\n', '\r\n')}`
    expect(parseSyncedFile(apply(row.path, noteId, 3), encoder.encode(crlf))).toEqual(parseSyncedFile(apply(row.path, noteId, 3), encoder.encode(lf)))
  })

  it('skips a file larger than 64 KB as too_large', () => {
    expect(parseSyncedFile(apply('big.md'), encoder.encode('x'.repeat(64 * 1024 + 1)))).toEqual({
      kind: 'skip',
      issue: {
        path: 'big.md',
        reason: 'too_large',
        message: expect.stringContaining('65537 bytes'),
      },
    })
  })

  it('skips a file that does not parse, is not UTF-8 or has fields that a note cannot hold, as invalid', () => {
    const invalid = [
      encoder.encode('---\ntitle: [unclosed\n---\nbody'),
      new Uint8Array([0xFF, 0xFE, 0x00]),
      encoder.encode(kiokuFile().replace('type: decision', 'type: memo')),
      encoder.encode(`---\ntitle: ${'x'.repeat(301)}\n---\nbody`),
    ]
    for (const bytes of invalid) {
      expect(parseSyncedFile(apply('bad.md'), bytes)).toMatchObject({
        kind: 'skip',
        issue: { path: 'bad.md', reason: 'invalid' },
      })
    }
  })
})

describe('outbound rules', () => {
  function mirror(overrides: Partial<MirrorNote> = {}): MirrorNote {
    return {
      id: noteId,
      title: 'Primary store',
      type: 'decision',
      tags: [],
      path: 'decision/primary-store',
      topic_key: null,
      status: 'active',
      version: 4,
      supersedes: null,
      superseded_by: null,
      pinned: false,
      source: {},
      created_at: '2026-11-01T00:00:00.000Z',
      updated_at: '2026-11-02T00:00:00.000Z',
      extra_frontmatter: {},
      body: 'Body.\n',
      ...overrides,
    }
  }

  function plan(note: MirrorNote | null, force = false, files: SyncFile[] = [row]) {
    return planOutbound([
      { note_id: noteId, force },
    ], new Map(note
      ? [
          [noteId, note],
        ]
      : []), files)
  }

  it('writes an active note that changed in Kioku at <path>.md with renderNote', () => {
    const note = mirror()
    expect(plan(note)).toEqual({
      writes: [
        {
          note_id: noteId,
          path: 'decision/primary-store.md',
          version: 4,
          content: renderNote(note),
        },
      ],
      deletes: [],
      skipped: [],
    })
  })

  it('writes a renamed note at its new path and deletes the old file', () => {
    expect(plan(mirror({ path: 'archive/store 2026' }))).toMatchObject({
      writes: [
        { path: 'archive/store 2026.md' },
      ],
      deletes: [row.path],
    })
  })

  it('deletes the file of a superseded, archived or deleted note, and does nothing for one that has no file', () => {
    for (const status of ['superseded', 'archived'] as const) {
      expect(plan(mirror({ status }))).toEqual({
        writes: [],
        deletes: [row.path],
        skipped: [],
      })
    }
    expect(plan(null)).toEqual({
      writes: [],
      deletes: [row.path],
      skipped: [],
    })
    expect(plan(null, false, [])).toEqual({ writes: [], deletes: [], skipped: [] })
  })

  it('does not write a note whose sync state already holds its version at its path (the inbound edit that made it), unless forced', () => {
    const note = mirror({ version: 3 })
    expect(plan(note)).toEqual({ writes: [], deletes: [], skipped: [] })
    expect(plan(note, true).writes).toHaveLength(1)
  })

  it('names a conflict copy <path>.conflict-<UTC yyyymmddThhmmss>.md, and adds -2, -3 when a pending copy has the name', () => {
    const at = new Date('2026-11-22T09:05:59.000Z')
    expect(conflictCopyPath('日記/会議 メモ.md', at, new Set())).toBe('日記/会議 メモ.conflict-20261122T090559.md')
    expect(conflictCopyPath('a.md', at, new Set(['a.conflict-20261122T090559.md', 'a.conflict-20261122T090559-2.md']))).toBe('a.conflict-20261122T090559-3.md')
    expect(isNoteFile(conflictCopyPath('a.md', new Date(), new Set()))).toBe(false)
    expect(isNoteFile('a.conflict-20261122T090559-2.md')).toBe(false)
  })
})

describe('outbound catch-up rule', () => {
  const state = {
    id: noteId,
    path: 'decision/primary-store',
    version: 3,
    status: 'active' as const,
  }

  it('finds nothing when each active note has exactly one file at its path and version', () => {
    expect(notesBehind([state], [row])).toEqual([])
  })

  it('finds an active note with no file, an older file version, a file at another path, or two files', () => {
    expect(notesBehind([state], [])).toEqual([noteId])
    expect(notesBehind([
      { ...state, version: 4 },
    ], [row])).toEqual([noteId])
    expect(notesBehind([
      { ...state, path: 'decision/moved' },
    ], [row])).toEqual([noteId])
    expect(notesBehind([state], [
      row,
      { ...row, path: 'old/primary-store.md' },
    ])).toEqual([noteId])
  })

  it('finds an archived or superseded note that still has a file, and a file whose note is gone', () => {
    expect(notesBehind([
      { ...state, status: 'archived' },
    ], [row])).toEqual([noteId])
    expect(notesBehind([
      { ...state, status: 'superseded' },
    ], [row])).toEqual([noteId])
    expect(notesBehind([
      { ...state, status: 'archived' },
    ], [])).toEqual([])
    expect(notesBehind([], [row])).toEqual([noteId])
  })
})
