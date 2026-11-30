import type { MirrorNote } from '../src/markdown/note'
import { describe, expect, it } from 'vite-plus/test'
import { noteStatuses, noteTypes, parseNoteFile, renderNote } from '../src/markdown/note'

const designExample: MirrorNote = {
  id: '01JDZ8K4M2QX7V3T9N6B5R1C0A',
  title: 'Memory MCP uses one Durable Object per vault',
  type: 'decision',
  tags: ['kioku', 'architecture'],
  path: 'decision/memory-mcp-uses-one-durable-object-per-vault',
  topic_key: 'kioku/primary-store',
  status: 'active',
  version: 3,
  supersedes: '01JDZ7Y0P8AAAAAAAAAAAAAAAA',
  superseded_by: null,
  pinned: false,
  source: { client: 'claude.ai', at: '2026-11-21' },
  created_at: '2026-11-21T04:19:33.229Z',
  updated_at: '2026-11-21T05:00:00.000Z',
  extra_frontmatter: {},
  body: 'One SQLite Durable Object per vault holds notes, FTS and links.\n\n- [reason] Serialized writes prevent lost updates from parallel agents\n- relates_to [[Cloudflare Queues]]\n',
}

const awkwardStrings = [
  '',
  'plain',
  '記憶はノートに残す',
  'key: value # not a comment',
  '- looks like a list',
  '[kioku, architecture]',
  '{a: 1}',
  '&anchor *alias !tag %directive @at `tick`',
  '"double" and \'single\' quotes',
  'yes',
  'null',
  '~',
  '123',
  '1e3',
  '0o17',
  '.inf',
  '2026-11-21',
  'true',
  ' leading and trailing ',
  'line one\nline two',
  '---',
  'a\tb\u0007c',
  '😀 emoji',
  '\\ backslash',
  '#hash',
]

const bodies = [
  '',
  'one line',
  'multi\nline\n\nbody\n',
  '---\nstarts: with a fence\n---\nstill body\n',
  '\nstarts with a blank line',
  '\n\n\ntwo blank lines first',
  '## 見出し\n\n- [事実] 東京に住んでいる #生活\n- 関連 [[京都]]\n',
  'ends without newline ---',
  'windows\r\nline endings\r\n',
  '```\n---\n```\n',
]

function generator(seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T
  const maybe = <T>(value: () => T): T | null => (next() < 0.5
    ? value()
    : null)
  return { next, pick, maybe }
}

function randomNote(seed: number): MirrorNote {
  const { next, pick, maybe } = generator(seed)
  const tagCount = Math.floor(next() * 4)
  return {
    id: `01JDZ8K4M2QX7V3T9N6B5R${String(seed).padStart(4, '0')}`,
    title: pick(awkwardStrings),
    type: pick(noteTypes),
    tags: Array.from({ length: tagCount }, () => pick(awkwardStrings)),
    path: `${pick(noteTypes)}/${pick(['slug', 'ノート', 'a b/c'])}`,
    topic_key: maybe(() => pick(awkwardStrings)),
    status: pick(noteStatuses),
    version: 1 + Math.floor(next() * 1000),
    supersedes: maybe(() => '01JDZ7Y0P8AAAAAAAAAAAAAAAA'),
    superseded_by: maybe(() => '01JDZ9Y0P8BBBBBBBBBBBBBBBB'),
    pinned: next() < 0.5,
    source: maybe(() => ({
      client: pick(awkwardStrings),
      at: '2026-11-21',
      nested: {
        list: [
          1,
          2.5,
          true,
          null,
          pick(awkwardStrings),
        ],
      },
    })),
    created_at: '2026-11-21T04:19:33.229Z',
    updated_at: '2026-11-21T05:00:00.000Z',
    extra_frontmatter: next() < 0.3
      ? {
          permalink: pick(awkwardStrings),
          weight: 1.5,
        }
      : {},
    body: pick(bodies),
  }
}

describe('renderNote', () => {
  it('writes the design example as YAML frontmatter, a blank line and the body', () => {
    expect(renderNote(designExample)).toBe(`---
id: 01JDZ8K4M2QX7V3T9N6B5R1C0A
title: Memory MCP uses one Durable Object per vault
type: decision
tags: [kioku, architecture]
path: decision/memory-mcp-uses-one-durable-object-per-vault
topic_key: kioku/primary-store
status: active
version: 3
supersedes: 01JDZ7Y0P8AAAAAAAAAAAAAAAA
pinned: false
source: {client: claude.ai, at: 2026-11-21}
created_at: 2026-11-21T04:19:33.229Z
updated_at: 2026-11-21T05:00:00.000Z
---

One SQLite Durable Object per vault holds notes, FTS and links.

- [reason] Serialized writes prevent lost updates from parallel agents
- relates_to [[Cloudflare Queues]]
`)
  })

  it('writes empty tags as an empty flow list', () => {
    expect(renderNote({ ...designExample, tags: [] })).toContain('\ntags: []\n')
  })

  it('keeps extra frontmatter keys but never lets them replace a fixed field', () => {
    const text = renderNote({
      ...designExample,
      extra_frontmatter: { permalink: 'memory-mcp', title: 'shadow' },
    })
    expect(text).toContain('\npermalink: memory-mcp\n')
    expect(text).not.toContain('shadow')
  })

  it('writes the fixed fields in the documented order whatever the key order of the input', () => {
    const shuffled = Object.fromEntries(Object.entries(designExample).reverse()) as unknown as MirrorNote
    const text = renderNote(shuffled)
    expect(text).toBe(renderNote(designExample))
    const keys = text.split('\n---\n')[0]!.split('\n').slice(1).map(line => line.split(':')[0])
    expect(keys).toEqual([
      'id',
      'title',
      'type',
      'tags',
      'path',
      'topic_key',
      'status',
      'version',
      'supersedes',
      'superseded_by',
      'pinned',
      'source',
      'created_at',
      'updated_at',
    ].filter(key => keys.includes(key)))
  })
})

describe('parseNoteFile', () => {
  it('is the exact inverse of renderNote for 500 varied notes', () => {
    for (let seed = 0; seed < 500; seed++) {
      const note = randomNote(seed)
      expect(parseNoteFile(renderNote(note)), `seed ${seed}`).toEqual(note)
    }
  })

  it('round-trips every awkward string as a title and every body', () => {
    for (const title of awkwardStrings) {
      for (const body of bodies) {
        const note = { ...designExample, title, body }
        expect(parseNoteFile(renderNote(note))).toEqual(note)
      }
    }
  })

  it('accepts a file without the blank line after the frontmatter', () => {
    const text = renderNote(designExample).replace('---\n\n', '---\n')
    expect(parseNoteFile(text).body).toBe(designExample.body)
  })

  it('reads omitted nullable fields as null', () => {
    const note = parseNoteFile(renderNote({
      ...designExample,
      topic_key: null,
      supersedes: null,
      source: null,
    }))
    expect(note).toMatchObject({
      topic_key: null,
      supersedes: null,
      superseded_by: null,
      source: null,
    })
  })

  it('rejects a file without frontmatter', () => {
    expect(() => parseNoteFile('# just markdown\n')).toThrow(/frontmatter/)
  })

  it('rejects a file whose frontmatter does not close', () => {
    expect(() => parseNoteFile('---\nid: x\n')).toThrow(/closing/)
  })

  it('rejects frontmatter with an unknown note type', () => {
    const text = renderNote(designExample).replace('type: decision', 'type: memo')
    expect(() => parseNoteFile(text)).toThrow()
  })
})
