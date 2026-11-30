import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { BATCH_FILES, batches, markdownFiles, REQUEST_MAX_BYTES } from '../src/files.ts'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

describe('markdownFiles', () => {
  it('lists .md files in path order with / paths, skips dot folders and node_modules, and lists symbolic links without following them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kioku-files-'))
    directories.push(root)
    for (const path of [
      'b.md',
      'a/c.md',
      '.git/x.md',
      '.obsidian/y.md',
      'node_modules/z.md',
      'image.png',
      '.hidden.md',
    ]) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), 'text')
    }
    symlinkSync(join(root, 'b.md'), join(root, 'link.md'))

    const folder = await markdownFiles(root)

    expect(folder.files.map(file => file.path)).toEqual(['.hidden.md', 'a/c.md', 'b.md'])
    expect(folder.files[1]!.full).toBe(join(root, 'a', 'c.md'))
    expect(folder.symlinks).toEqual(['link.md'])
  })
})

describe('batches', () => {
  it('splits at the file count limit', () => {
    const files = Array.from({ length: 120 }, (_, i) => ({ path: `${i}.md`, content: 'x' }))
    expect(batches(files, { on_duplicate: 'return' }).map(batch => batch.length)).toEqual([BATCH_FILES, BATCH_FILES, 20])
  })

  it('keeps each request body under the byte limit, also when JSON escapes grow the text', () => {
    const content = '"\n'.repeat(64 * 1024)
    const files = Array.from({ length: 40 }, (_, i) => ({ path: `${i}.md`, content }))
    const planned = batches(files, { on_duplicate: 'create' })
    expect(planned.length).toBeGreaterThan(1)
    for (const batch of planned)
      expect(new TextEncoder().encode(JSON.stringify({ on_duplicate: 'create', files: batch })).byteLength).toBeLessThanOrEqual(REQUEST_MAX_BYTES)
    expect(planned.flat()).toEqual(files)
  })
})
