import type { ImportFile } from '../src/import.ts'
import { Buffer } from 'node:buffer'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { batches, collectFiles, detectFormat, IMPORT_BATCH_FILES, IMPORT_FILE_MAX_BYTES, IMPORT_REQUEST_MAX_BYTES, importNotes } from '../src/import.ts'
import { fake } from './fakes.ts'

const directories: string[] = []

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kioku-import-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

function write(root: string, path: string, content: string | Uint8Array): void {
  const full = join(root, path)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content)
}

function zipOf(entries: { name: string, content: string, deflate?: boolean }[]): Uint8Array {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const raw = Buffer.from(entry.content)
    const data = entry.deflate
      ? deflateRawSync(raw)
      : raw
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt16LE(entry.deflate
      ? 8
      : 0, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014B50, 0)
    central.writeUInt16LE(entry.deflate
      ? 8
      : 0, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, data)
    centrals.push(central, name)
    offset += 30 + name.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, directory, end]))
}

const kiokuNote = '---\nid: 01JDZ8K4M2QX7V3T9N6B5R1C0A\ntitle: A\ntype: fact\ntags: []\npath: fact/a\nstatus: active\nversion: 2\npinned: false\ncreated_at: 2026-11-21T04:19:33.229Z\nupdated_at: 2026-11-21T05:00:00.000Z\n---\n\nBody.\n'
const basicMemoryNote = '---\ntitle: Coffee Brewing Methods\ntype: note\ntags: [coffee, brewing]\npermalink: coffee-brewing-methods\n---\n\n- [method] Pour over\n'
const obsidianNote = '---\ntags: [recipes]\naliases: [Morning brew]\n---\nSee [[Coffee Brewing Methods]].\n'

describe('collectFiles', () => {
  it('reads Markdown files from a folder tree with / paths, skips app folders, other files, oversized and non-UTF-8 files', async () => {
    const root = scratch()
    write(root, 'Kitchen/Pour Over.md', obsidianNote)
    write(root, 'coffee.md', basicMemoryNote)
    write(root, '.obsidian/workspace.md', 'app state')
    write(root, 'image.png', 'png')
    write(root, 'big.md', 'a'.repeat(IMPORT_FILE_MAX_BYTES + 1))
    write(root, 'latin1.md', new Uint8Array([0xE9, 0x74, 0xE9]))

    const { files, skipped } = await collectFiles(root)

    expect(files).toEqual([
      { path: 'coffee.md', content: basicMemoryNote },
      { path: 'Kitchen/Pour Over.md', content: obsidianNote },
    ])
    expect(skipped).toEqual([
      {
        path: 'big.md',
        reason: 'invalid',
        message: expect.stringContaining(`limit is ${IMPORT_FILE_MAX_BYTES}`),
      },
      { path: 'latin1.md', reason: 'invalid', message: 'the file is not UTF-8 text' },
    ])
  })

  it('reads the Markdown entries of a zip, stored or deflated, and ignores the manifest', async () => {
    const root = scratch()
    write(root, 'kioku-personal.zip', zipOf([
      { name: 'notes/personal/fact/a.md', content: kiokuNote },
      { name: 'notes/personal/日本語.md', content: 'メモ', deflate: true },
      { name: 'manifest.json', content: '{}' },
      { name: '__MACOSX/notes/._a.md', content: 'junk' },
    ]))

    const { files } = await collectFiles(join(root, 'kioku-personal.zip'))

    expect(files).toEqual([
      { path: 'notes/personal/fact/a.md', content: kiokuNote },
      { path: 'notes/personal/日本語.md', content: 'メモ' },
    ])
  })

  it('stops inflating a zip entry at the file limit and reports it as too large, but reads an entry of exactly the limit', async () => {
    const root = scratch()
    const exact = 'a'.repeat(IMPORT_FILE_MAX_BYTES)
    write(root, 'bomb.zip', zipOf([
      { name: 'exact.md', content: exact, deflate: true },
      {
        name: 'bomb.md',
        content: '0'.repeat(64 * 1024 * 1024),
        deflate: true,
      },
      {
        name: 'stored.md',
        content: 'b'.repeat(IMPORT_FILE_MAX_BYTES + 1),
      },
    ]))

    const { files, skipped } = await collectFiles(join(root, 'bomb.zip'))

    expect(files).toEqual([
      { path: 'exact.md', content: exact },
    ])
    expect(skipped).toEqual([
      { path: 'bomb.md', reason: 'invalid', message: `the file is more than ${IMPORT_FILE_MAX_BYTES} bytes; the limit is ${IMPORT_FILE_MAX_BYTES}` },
      { path: 'stored.md', reason: 'invalid', message: `the file is ${IMPORT_FILE_MAX_BYTES + 1} bytes; the limit is ${IMPORT_FILE_MAX_BYTES}` },
    ])
  })

  it('reports symbolic links in a folder as skipped and does not follow them', async () => {
    const root = scratch()
    const outside = scratch()
    write(outside, 'linked.md', obsidianNote)
    write(root, 'real.md', basicMemoryNote)
    symlinkSync(join(outside, 'linked.md'), join(root, 'link.md'))
    symlinkSync(outside, join(root, 'linked folder'))

    const { files, skipped } = await collectFiles(root)

    expect(files).toEqual([
      { path: 'real.md', content: basicMemoryNote },
    ])
    expect(skipped).toEqual([
      { path: 'link.md', reason: 'invalid', message: 'symbolic links are not followed' },
      { path: 'linked folder', reason: 'invalid', message: 'symbolic links are not followed' },
    ])
  })
})

describe('detectFormat', () => {
  it('detects Kioku files by id and version, basic-memory by permalink, and everything else as Obsidian', () => {
    expect(detectFormat(kiokuNote)).toBe('kioku')
    expect(detectFormat(basicMemoryNote)).toBe('basic-memory')
    expect(detectFormat(obsidianNote)).toBe('obsidian')
    expect(detectFormat('No frontmatter, id: 1 version: 2')).toBe('obsidian')
  })
})

describe('batches', () => {
  it('splits at the file count limit', () => {
    const files = Array.from({ length: 120 }, (_, i) => ({ path: `${i}.md`, content: 'x' }))
    expect(batches(files, 'return').map(batch => batch.length)).toEqual([IMPORT_BATCH_FILES, IMPORT_BATCH_FILES, 20])
  })

  it('keeps each request body under the byte limit, also when JSON escapes grow the text', () => {
    const content = '"\n'.repeat(IMPORT_FILE_MAX_BYTES / 2)
    const files = Array.from({ length: 40 }, (_, i) => ({ path: `${i}.md`, content }))
    const planned = batches(files, 'create')
    expect(planned.length).toBeGreaterThan(1)
    for (const batch of planned)
      expect(new TextEncoder().encode(JSON.stringify({ files: batch, on_duplicate: 'create' })).byteLength).toBeLessThanOrEqual(IMPORT_REQUEST_MAX_BYTES)
    expect(planned.flat()).toEqual(files)
  })
})

describe('importNotes', () => {
  function folder(): string {
    const root = scratch()
    write(root, 'a.md', kiokuNote)
    write(root, 'b.md', obsidianNote)
    return root
  }

  it('posts each batch to /api/import with the token, vault and on_duplicate and adds up the results', async () => {
    const f = fake()
    const bodies: { files: ImportFile[], on_duplicate: string }[] = []
    f.http('/api/import', (_url, init) => {
      bodies.push(JSON.parse(init!.body as string))
      return Response.json({
        created: 1,
        unchanged: 0,
        skipped: [
          { path: 'b.md', reason: 'duplicate', message: 'similar notes exist' },
        ],
      })
    })

    const result = await importNotes(f.session, {
      origin: 'https://kioku.example.com',
      token: 'kioku_pat_secret',
      source: folder(),
      vault: 'work',
      onDuplicate: 'create',
      dryRun: false,
      cwd: '/',
    })

    expect(result).toEqual({
      created: 1,
      unchanged: 0,
      skipped: [
        { path: 'b.md', reason: 'duplicate', message: 'similar notes exist' },
      ],
    })
    expect(f.requests[0]!.url).toBe('https://kioku.example.com/api/import?vault=work')
    expect(new Headers(f.requests[0]!.init?.headers).get('authorization')).toBe('Bearer kioku_pat_secret')
    expect(bodies).toEqual([
      {
        files: [
          { path: 'a.md', content: kiokuNote },
          { path: 'b.md', content: obsidianNote },
        ],
        on_duplicate: 'create',
      },
    ])
    expect(f.output.join('\n')).toContain('skipped b.md (duplicate): similar notes exist')
    expect(f.output.join('\n')).not.toContain('kioku_pat_secret')
  })

  it('with --dry-run lists each file with its format and sends nothing, without a token or origin', async () => {
    const f = fake()
    const result = await importNotes(f.session, {
      origin: undefined,
      token: undefined,
      source: folder(),
      onDuplicate: 'return',
      dryRun: true,
      cwd: '/',
    })
    expect(result).toEqual({ created: 0, unchanged: 0, skipped: [] })
    expect(f.requests).toEqual([])
    expect(f.output).toEqual(expect.arrayContaining(['  kioku\ta.md', '  obsidian\tb.md', 'Dry run: nothing was sent.']))
  })

  it('fails clearly on 401 and without KIOKU_TOKEN', async () => {
    const f = fake()
    f.http('/api/import', () => new Response('no', { status: 401 }))
    await expect(importNotes(f.session, {
      origin: 'https://kioku.example.com',
      token: 't',
      source: folder(),
      onDuplicate: 'return',
      dryRun: false,
      cwd: '/',
    })).rejects.toThrow(/refused KIOKU_TOKEN \(401\).*memory:write/)
    await expect(importNotes(fake().session, {
      origin: 'https://kioku.example.com',
      token: undefined,
      source: folder(),
      onDuplicate: 'return',
      dryRun: false,
      cwd: '/',
    })).rejects.toThrow(/Set KIOKU_TOKEN/)
  })
})
