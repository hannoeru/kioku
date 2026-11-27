import type { ExportManifest } from '../src/api/export'
import type { ImportResult } from '../src/api/v1/contract'
import type { ImportFile } from '../src/vault/import'
import type { ReadEntry } from './fixtures/zip'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { IMPORT_BATCH_FILES, IMPORT_FILE_MAX_BYTES, IMPORT_REQUEST_MAX_BYTES } from '../src/api/v1/contract'
import { renderNote } from '../src/markdown/note'
import { parseImportFile } from '../src/vault/import'
import { slugify } from '../src/vault/text'
import { call, origin, patConnection, testEnv } from './fixtures/mcp'
import { api, dashboard } from './fixtures/session'
import { actor, captureJobs, created, emptyVault, note, openVault } from './fixtures/vault'
import { readZip } from './fixtures/zip'

const decoder = new TextDecoder()

const basicMemoryNote = `---
title: Coffee Brewing Methods
type: note
tags: [coffee, brewing]
permalink: coffee-brewing-methods
---

# Coffee Brewing Methods

## Observations
- [method] Pour over provides more flavor clarity than French press
- [technique] Water temperature at 205°F extracts optimal compounds #brewing

## Relations
- relates_to [[Coffee Bean Origins]]
- requires [[Proper Grinding Technique]]
`

const obsidianNote = `---
tags:
  - recipes
  - "#coffee"
aliases:
  - Morning brew
created: 2026-01-04
status: draft
---
# Pour over

Grind 15 g of beans. See [[Coffee Brewing Methods]] and [[Kettles|my kettle]].
`

function kiokuFile(overrides: Partial<Parameters<typeof renderNote>[0]> = {}): string {
  return renderNote({
    id: '01JDZ8K4M2QX7V3T9N6B5R1C0A',
    title: 'Memory MCP uses one Durable Object per vault',
    type: 'decision',
    tags: ['kioku', 'architecture'],
    path: 'decision/memory-mcp-uses-one-durable-object-per-vault',
    topic_key: 'kioku/primary-store',
    status: 'superseded',
    version: 3,
    supersedes: '01JDZ7Y0P8AAAAAAAAAAAAAAAA',
    superseded_by: '01JDZ9AAAAAAAAAAAAAAAAAAAA',
    pinned: true,
    source: { client: 'claude.ai', at: '2026-11-21' },
    created_at: '2026-11-21T04:19:33.229Z',
    updated_at: '2026-11-21T05:00:00.000Z',
    extra_frontmatter: { permalink: 'memory-mcp' },
    body: 'One SQLite Durable Object per vault holds notes, FTS and links.\n',
    ...overrides,
  })
}

async function postImport(token: string, body: unknown): Promise<Response> {
  return call(`${origin}/api/import`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: typeof body === 'string'
      ? body
      : JSON.stringify(body),
  })
}

async function importOk(token: string, files: ImportFile[], extra: Record<string, unknown> = {}): Promise<ImportResult> {
  const response = await postImport(token, { files, ...extra })
  expect(response.status, await response.clone().text()).toBe(200)
  return response.json<ImportResult>()
}

async function exportZip(token: string): Promise<ReadEntry[]> {
  const response = await call(`${origin}/api/export`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(response.status).toBe(200)
  return readZip(new Uint8Array(await response.arrayBuffer()))
}

function auditRows(): Promise<{ op: string, note_id: string | null, summary: string }[]> {
  return runInDurableObject(openVault(), (_instance, state) => state.storage.sql.exec<{ op: string, note_id: string | null, summary: string }>('SELECT op, note_id, summary FROM audit ORDER BY id').toArray())
}

describe('import file detection and mapping', () => {
  it('reads a Kioku note file with every field as it is', () => {
    const text = kiokuFile()
    const parsed = parseImportFile({ path: 'notes/personal/decision/x.md', content: text })
    expect(parsed.format).toBe('kioku')
    expect(parsed.format === 'kioku' && renderNote(parsed.note)).toBe(text)
  })

  it('maps a basic-memory note: frontmatter title, type and tags, permalink as path and extra frontmatter, body untouched', () => {
    const parsed = parseImportFile({ path: 'coffee/Coffee Brewing Methods.md', content: basicMemoryNote })
    expect(parsed).toEqual({
      format: 'basic-memory',
      note: {
        title: 'Coffee Brewing Methods',
        type: 'note',
        tags: ['coffee', 'brewing'],
        path: 'coffee-brewing-methods',
        extra_frontmatter: { permalink: 'coffee-brewing-methods' },
        source: { import: 'basic-memory', file: 'coffee/Coffee Brewing Methods.md' },
        body: basicMemoryNote.slice(basicMemoryNote.indexOf('# Coffee')),
      },
    })
  })

  it('accepts basic-memory tags as a comma-separated string and maps a known type', () => {
    const parsed = parseImportFile({ path: 'people/paul-graham.md', content: '---\ntitle: Paul Graham\ntype: Person\ntags: essays, startups\npermalink: people/paul-graham\n---\n\n- [role] Wrote essays\n' })
    expect(parsed.note).toMatchObject({
      type: 'person',
      tags: ['essays', 'startups'],
      path: 'people/paul-graham',
      extra_frontmatter: { permalink: 'people/paul-graham' },
    })
  })

  it('maps a plain Obsidian note: title from the file name, path from the folders, tags without #, other keys kept, colliding keys renamed', () => {
    const parsed = parseImportFile({ path: 'Kitchen/Pour Over Recipe.md', content: obsidianNote })
    expect(parsed).toEqual({
      format: 'obsidian',
      note: {
        title: 'Pour Over Recipe',
        type: 'note',
        tags: ['recipes', 'coffee'],
        path: 'kitchen/pour-over-recipe',
        extra_frontmatter: {
          aliases: ['Morning brew'],
          created: '2026-01-04',
          original_status: 'draft',
        },
        source: { import: 'obsidian', file: 'Kitchen/Pour Over Recipe.md' },
        body: '# Pour over\n\nGrind 15 g of beans. See [[Coffee Brewing Methods]] and [[Kettles|my kettle]].\n',
      },
    })
  })

  it('makes an unknown type a note and keeps the original type in the extra frontmatter', () => {
    const parsed = parseImportFile({ path: 'Daily/2026-11-21.md', content: '---\ntype: Meeting\n---\nStandup.' })
    expect(parsed.note).toMatchObject({
      type: 'event',
      extra_frontmatter: { original_type: 'Meeting' },
    })
    const unknown = parseImportFile({ path: 'x.md', content: '---\ntype: recipe\n---\nx' })
    expect(unknown.note).toMatchObject({
      type: 'note',
      extra_frontmatter: { original_type: 'recipe' },
    })
  })

  it('reads a note with no frontmatter and CRLF line ends as Obsidian', () => {
    const parsed = parseImportFile({ path: 'Inbox/Quick idea.md', content: 'Line one\r\nLine two\r\n' })
    expect(parsed).toMatchObject({
      format: 'obsidian',
      note: {
        title: 'Quick idea',
        path: 'inbox/quick-idea',
        tags: [],
        body: 'Line one\nLine two\n',
      },
    })
  })

  it('refuses a broken frontmatter and a broken Kioku file with a reason', () => {
    expect(() => parseImportFile({ path: 'a.md', content: '---\ntitle: [unclosed\n---\nx' })).toThrow()
    expect(() => parseImportFile({ path: 'a.md', content: '---\ntitle: open\nno close' })).toThrow(/closing ---/)
    expect(() => parseImportFile({ path: 'a.md', content: '---\nid: 1\nversion: 1\n---\nx' })).toThrow(/Kioku/)
  })
})

describe('import endpoint', () => {
  it('needs a personal access token with memory:write for the vault', async () => {
    const files = [
      { path: 'a.md', content: 'x' },
    ]
    expect((await postImport('kioku_pat_nope', { files })).status).toBe(401)
    const reader = await patConnection(['memory:read'])
    expect((await postImport(reader.token, { files })).status).toBe(403)
  })

  it('refuses a batch with too many files, too many bytes or no JSON, and skips one oversized file as invalid', async () => {
    const { token } = await patConnection(['memory:write'])
    const many = Array.from({ length: IMPORT_BATCH_FILES + 1 }, (_, i) => ({ path: `n${i}.md`, content: 'x' }))
    expect((await postImport(token, { files: many })).status).toBe(400)
    expect((await postImport(token, 'not json')).status).toBe(400)
    const huge = 'a'.repeat(IMPORT_FILE_MAX_BYTES + 1)
    const tooBig = Array.from({ length: Math.ceil(IMPORT_REQUEST_MAX_BYTES / huge.length) + 1 }, (_, i) => ({ path: `n${i}.md`, content: huge }))
    expect((await postImport(token, { files: tooBig })).status).toBe(413)

    const result = await importOk(token, [
      { path: 'big.md', content: huge },
      { path: 'small.md', content: 'A small note.' },
    ])
    expect(result).toEqual({
      created: 1,
      unchanged: 0,
      skipped: [
        {
          path: 'big.md',
          reason: 'invalid',
          message: expect.stringContaining(`limit is ${IMPORT_FILE_MAX_BYTES}`),
        },
      ],
    })
  })

  it('imports basic-memory and Obsidian notes through the normal write path', async () => {
    const { token } = await patConnection(['memory:write', 'memory:read'])
    const result = await importOk(token, [
      { path: 'coffee/Coffee Brewing Methods.md', content: basicMemoryNote },
      { path: 'Kitchen/Pour Over Recipe.md', content: obsidianNote },
    ])
    expect(result).toEqual({ created: 2, unchanged: 0, skipped: [] })
    const { notes } = await openVault().read(actor, {
      refs: ['coffee-brewing-methods', 'kitchen/pour-over-recipe'],
      include_links: false,
    })
    expect(notes.map(n => [n.title, n.version, n.extra_frontmatter])).toEqual([
      [
        'Coffee Brewing Methods',
        1,
        { permalink: 'coffee-brewing-methods' },
      ],
      [
        'Pour Over Recipe',
        1,
        {
          aliases: ['Morning brew'],
          created: '2026-01-04',
          original_status: 'draft',
        },
      ],
    ])
    expect((await auditRows()).map(row => row.op)).toEqual(['create', 'create'])
  })

  it('reports secrets and tombstoned content per file and imports the rest', async () => {
    const { token } = await patConnection(['memory:write'])
    const stub = openVault()
    const gone = await created(stub, note('Old plan', 'We drop the plan.'))
    await stub.forget(actor, {
      ids: [gone.id],
      mode: 'delete',
      reason: 'wrong',
    })
    const key = `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`

    const result = await importOk(token, [
      { path: 'Old plan.md', content: 'We drop the plan.' },
      { path: 'Token.md', content: `Use ${key} for the backup.` },
      { path: 'Secret frontmatter.md', content: `---\nbackup: ${key}\n---\nNothing here.` },
      {
        path: 'kioku.md',
        content: kiokuFile({ title: 'Old plan', body: 'We drop the plan.' }),
      },
      {
        path: 'kioku-secret.md',
        content: kiokuFile({ id: '01JDZ8K4M2QX7V3T9N6B5R1C0B', path: 'secret', body: `Use ${key}.` }),
      },
      { path: 'Fine.md', content: 'A fine note.' },
    ])

    expect(result.created).toBe(1)
    expect(result.skipped).toEqual([
      {
        path: 'Old plan.md',
        reason: 'tombstoned',
        message: expect.stringContaining('reason: wrong'),
      },
      {
        path: 'Token.md',
        reason: 'rejected',
        message: expect.stringContaining('github-pat'),
      },
      {
        path: 'Secret frontmatter.md',
        reason: 'rejected',
        message: expect.stringContaining('github-pat'),
      },
      {
        path: 'kioku.md',
        reason: 'tombstoned',
        message: expect.stringContaining('reason: wrong'),
      },
      {
        path: 'kioku-secret.md',
        reason: 'rejected',
        message: expect.stringContaining('github-pat'),
      },
    ])
    expect(JSON.stringify(await auditRows())).not.toContain(key)
  })

  it('embeds the duplicate check texts of a batch in batches of at most 32 texts', async () => {
    const { token } = await patConnection(['memory:write'])
    const batches: number[] = []
    const ai = {
      run: async (model: string, input: { text: string[] }) => {
        batches.push(input.text.length)
        return env.AI.run(model as '@cf/baai/bge-m3', input)
      },
    }
    const files = Array.from({ length: 40 }, (_, i) => ({ path: `batch/n${i}.md`, content: `# Topic ${i}\n\nDistinct body ${i} about subject ${i * 7}.` }))

    const target = testEnv as unknown as Record<string, unknown>
    target.AI = ai
    const result = await importOk(token, files).finally(() => {
      target.AI = env.AI
    })

    expect(result.created).toBe(40)
    expect(batches).toEqual([32, 8])
  })

  it('skips a note with the title of an existing note unless on_duplicate is create', async () => {
    const { token } = await patConnection(['memory:write'])
    const existing = await created(openVault(), note('Pour Over Recipe', 'Old recipe.'))
    const file = { path: 'Kitchen/Pour Over Recipe.md', content: obsidianNote }

    const first = await importOk(token, [file])
    expect(first).toEqual({
      created: 0,
      unchanged: 0,
      skipped: [
        {
          path: file.path,
          reason: 'duplicate',
          message: expect.stringContaining(existing.id),
        },
      ],
    })
    const forced = await importOk(token, [file], { on_duplicate: 'create' })
    expect(forced).toEqual({ created: 1, unchanged: 0, skipped: [] })
  })

  it('keeps every field of a Kioku file, writes one version row with its version, audits import vN and sends an index job', async () => {
    const stub = openVault()
    const parsed = parseImportFile({
      path: 'x.md',
      content: kiokuFile(),
    })
    if (parsed.format !== 'kioku')
      throw new Error('expected a Kioku file')

    const { result, jobs } = await captureJobs(stub, instance => instance.importNote(actor, parsed))

    expect(result).toEqual({ status: 'created', id: parsed.note.id })
    expect(jobs).toEqual([
      {
        noteId: parsed.note.id,
        version: 3,
        op: 'upsert',
      },
    ])
    expect(await stub.exportNote(parsed.note.id)).toEqual(parsed.note)
    const versions = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ version: number, created_at: string }>('SELECT version, created_at FROM note_versions').toArray())
    expect(versions).toEqual([
      { version: 3, created_at: '2026-11-21T05:00:00.000Z' },
    ])
    expect(await auditRows()).toEqual([
      { op: 'import', note_id: parsed.note.id, summary: 'import v3' },
    ])
    const { notes } = await stub.read(actor, {
      refs: [parsed.note.id],
      version: 3,
      include_links: false,
    })
    expect(notes[0]?.body).toBe(parsed.note.body)
  })

  it('reports an equal Kioku note as unchanged and a changed one with the same id or path as a duplicate', async () => {
    const { token } = await patConnection(['memory:write'])
    expect(await importOk(token, [
      {
        path: 'a.md',
        content: kiokuFile(),
      },
    ])).toEqual({ created: 1, unchanged: 0, skipped: [] })

    const result = await importOk(token, [
      {
        path: 'same.md',
        content: kiokuFile(),
      },
      {
        path: 'changed.md',
        content: kiokuFile({ body: 'Other body.', version: 4 }),
      },
      {
        path: 'path.md',
        content: kiokuFile({ id: '01JDZ8K4M2QX7V3T9N6B5R1C0C', title: 'Other', body: 'Other.' }),
      },
    ])
    expect(result).toEqual({
      created: 0,
      unchanged: 1,
      skipped: [
        {
          path: 'changed.md',
          reason: 'duplicate',
          message: expect.stringContaining('never rewrites'),
        },
        {
          path: 'path.md',
          reason: 'duplicate',
          message: expect.stringContaining('is in use by note 01JDZ8K4M2QX7V3T9N6B5R1C0A'),
        },
      ],
    })
  })

  it('serves POST /api/v1/import for a signed-in session with CSRF, as the dashboard actor', async () => {
    const session = await dashboard()
    const title = `Dashboard import ${crypto.randomUUID()}`
    const ok = await api(session, '/import', {
      method: 'POST',
      body: {
        files: [
          { path: `${title}.md`, content: 'Imported from the dashboard.' },
        ],
      },
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ created: 1, unchanged: 0, skipped: [] })
    const { notes } = await openVault().read(actor, {
      refs: [
        slugify(title),
      ],
      include_links: false,
    })
    expect(notes[0]?.source).toEqual({ import: 'obsidian', file: `${title}.md` })
    const rows = await auditRows()
    expect(rows.findLast(row => row.note_id === notes[0]?.id)?.op).toBe('create')
    const versions = await openVault().versions(notes[0]!.id)
    expect(versions?.map(version => version.actor)).toEqual(['dashboard'])

    const bad = await api(session, '/import', { method: 'POST', body: {} })
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ error: 'invalid_request' })
    const noCsrf = await api(session, '/import', {
      method: 'POST',
      body: {
        files: [
          { path: 'a.md', content: 'A.' },
        ],
      },
      headers: { 'X-Kioku-CSRF': 'wrong' },
    })
    expect(noCsrf.status).toBe(403)
  })
})

describe('export and import round trip', () => {
  it('imports an export into an empty vault, and the next export has the same files, times and manifest except exported_at', async () => {
    const connection = await patConnection(['memory:read', 'memory:write'])
    const stub = openVault()
    const kept = await created(stub, note('Kioku primary store', 'Kioku keeps notes in one Durable Object per vault.', {
      type: 'decision',
      topic_key: 'kioku/primary-store',
      tags: ['kioku', 'storage'],
    }))
    await created(stub, note('Kioku primary store v2', 'SQLite inside the vault Durable Object.\n\n- relates_to [[Kioku primary store]]', { type: 'decision', supersedes: kept.id, pinned: true }))
    const archived = await created(stub, note('Old laptop', 'The owner used a 2019 laptop.'))
    await stub.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'sold',
    })
    const edited = await created(stub, note('日本語のノート', '記憶は Durable Object にあります。', { path: 'メモ/日本語のノート' }))
    await stub.edit(actor, {
      id: edited.id,
      if_version: 1,
      ops: [
        { op: 'append', text: '\n追記。' },
      ],
    })
    await importOk(connection.token, [
      { path: 'coffee/Coffee Brewing Methods.md', content: basicMemoryNote },
      { path: 'Kitchen/Pour Over Recipe.md', content: obsidianNote },
    ])
    const first = await exportZip(connection.token)
    await emptyVault()

    const files = first.filter(entry => entry.name.endsWith('.md')).map(entry => ({
      path: entry.name,
      content: decoder.decode(entry.data),
    }))
    expect(await importOk(connection.token, files.slice(0, 3))).toMatchObject({ created: 3, skipped: [] })
    expect(await importOk(connection.token, files.slice(3))).toMatchObject({ created: files.length - 3, skipped: [] })
    const second = await exportZip(connection.token)

    const comparable = (entries: ReadEntry[]) => entries.map((entry) => {
      if (entry.name !== 'manifest.json')
        return entry
      const { exported_at: _at, ...manifest } = JSON.parse(decoder.decode(entry.data)) as ExportManifest
      return { name: entry.name, manifest }
    })
    expect(files).toHaveLength(6)
    expect(comparable(second)).toEqual(comparable(first))
    expect(await importOk(connection.token, files)).toEqual({ created: 0, unchanged: 6, skipped: [] })
  })

  it('imports an export from before Kioku had one vault (notes/personal/<path>.md) at the paths of the frontmatter', async () => {
    const connection = await patConnection(['memory:read', 'memory:write'])
    const stub = openVault()
    await created(stub, note('Kioku primary store', 'One Durable Object.', { type: 'decision' }))
    await created(stub, note('Mirror', 'A note at the top level.', { path: 'mirror' }))
    await created(stub, note('Kioku mirror', 'A note under personal/.', { path: 'personal/mirror' }))
    const first = await exportZip(connection.token)
    await emptyVault()
    const oldLayout = first.filter(entry => entry.name.endsWith('.md')).map(entry => ({
      path: entry.name.replace(/^notes\//u, 'notes/personal/'),
      content: decoder.decode(entry.data),
    }))
    expect(oldLayout.map(file => file.path).sort()).toEqual([
      'notes/personal/decision/kioku-primary-store.md',
      'notes/personal/mirror.md',
      'notes/personal/personal/mirror.md',
    ])

    expect(await importOk(connection.token, oldLayout)).toEqual({ created: 3, unchanged: 0, skipped: [] })

    const { items } = await openVault().list(actor, { sort: 'title' })
    expect(items.map(item => item.path).sort()).toEqual(['decision/kioku-primary-store', 'mirror', 'personal/mirror'])
  })
})
