import type { Fake } from './fakes.ts'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, describe, expect, it } from 'vitest'
import { collectionCommand, configFile, readConfig } from '../src/collections.ts'
import { BATCH_FILES, REQUEST_MAX_BYTES } from '../src/files.ts'
import { fake } from './fakes.ts'

const ORIGIN = 'https://kioku.example.com'
const TOKEN = 'kioku_pat_test'

const directories: string[] = []

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kioku-collections-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

function write(root: string, path: string, content: string | Uint8Array): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), content)
}

interface Request {
  method: string
  path: string
  vault: string | null
  body: any
  bytes: number
}

// An in-memory server that follows the collections contract.
function server(f: Fake, options: { refuse?: (path: string, content: string) => string | undefined } = {}) {
  const collections = new Map<string, { description: string, files: Map<string, string> }>()
  const requests: Request[] = []
  f.http('/mcp', () => Response.json({
    jsonrpc: '2.0',
    id: 1,
    result: {
      content: [
        { type: 'text', text: 'status' },
      ],
      structuredContent: {
        vaults: [
          { name: 'personal' },
          { name: 'work' },
        ],
      },
    },
  }))
  f.http('/api/collections', (url, init) => {
    const { pathname, searchParams } = new URL(url)
    const method = init?.method ?? 'GET'
    const text = typeof init?.body === 'string'
      ? init.body
      : ''
    const body = text && JSON.parse(text)
    requests.push({
      method,
      path: pathname,
      vault: searchParams.get('vault'),
      body,
      bytes: new TextEncoder().encode(text).byteLength,
    })
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
    const [, , , name, action] = pathname.split('/')
    if (!name) {
      return Response.json({
        collections: [...collections].map(([key, value]) => ({
          name: key,
          description: value.description,
          files: value.files.size,
          updated_at: '2026-11-27T00:00:00.000Z',
        })),
      })
    }
    const collection = collections.get(name)
    if (method === 'PUT') {
      collections.set(name, { description: body.description ?? '', files: collection?.files ?? new Map() })
      return Response.json({
        name,
        description: body.description ?? '',
        files: collection?.files.size ?? 0,
        updated_at: '2026-11-27T00:00:00.000Z',
      })
    }
    if (!collection)
      return Response.json({ error: 'not_found', message: `No collection ${name}.` }, { status: 404 })
    if (method === 'DELETE') {
      collections.delete(name)
      return Response.json({ archived: collection.files.size })
    }
    if (action === 'plan') {
      const listed = new Set(body.files.map((file: { path: string }) => file.path))
      return Response.json({
        upload: body.files.filter((file: { path: string, sha256: string }) => collection.files.get(file.path) !== file.sha256).map((file: { path: string }) => file.path),
        remove: [
          ...collection.files.keys(),
        ].filter(path => !listed.has(path)),
      })
    }
    if (action === 'files') {
      expect(body.files.length).toBeLessThanOrEqual(BATCH_FILES)
      return Response.json({
        results: body.files.map((file: { path: string, content: string }) => {
          const reason = options.refuse?.(file.path, file.content)
          if (reason)
            return { path: file.path, status: 'refused', reason }
          const sha256 = createHash('sha256').update(file.content).digest('hex')
          const status = !collection.files.has(file.path)
            ? 'created'
            : collection.files.get(file.path) === sha256
              ? 'unchanged'
              : 'updated'
          collection.files.set(file.path, sha256)
          return {
            path: file.path,
            status,
            id: `id-${file.path}`,
            version: 1,
          }
        }),
      })
    }
    if (action === 'remove') {
      let archived = 0
      for (const path of body.paths) {
        archived += collection.files.delete(path)
          ? 1
          : 0
      }
      return Response.json({ archived })
    }
    throw new Error(`unexpected ${method} ${pathname}`)
  })
  return { collections, requests }
}

function setup() {
  const f = fake()
  const config = scratch()
  const env = { XDG_CONFIG_HOME: config, KIOKU_ORIGIN: ORIGIN, KIOKU_TOKEN: TOKEN }
  const cwd = scratch()
  const deps = { session: f.session, env, cwd }
  const run = (...rawArgs: string[]) => runCommand(collectionCommand(deps), { rawArgs })
  return {
    f,
    env,
    cwd,
    run,
    file: join(config, 'kioku', 'collections.json'),
  }
}

describe('configFile', () => {
  it('uses $XDG_CONFIG_HOME/kioku/collections.json, else ~/.config/kioku/collections.json', () => {
    expect(configFile({ XDG_CONFIG_HOME: '/x' })).toBe('/x/kioku/collections.json')
    expect(configFile({ HOME: '/home/me' })).toBe('/home/me/.config/kioku/collections.json')
  })
})

describe('readConfig', () => {
  it('returns no collections when the file does not exist', async () => {
    expect(await readConfig(join(scratch(), 'none.json'))).toEqual({ collections: [] })
  })

  it('refuses a file that is not JSON or does not match the schema, and names the file', async () => {
    const dir = scratch()
    writeFileSync(join(dir, 'bad.json'), '{')
    writeFileSync(join(dir, 'wrong.json'), JSON.stringify({
      collections: [
        {
          name: 'Bad Name',
          vault: 'personal',
          origin: ORIGIN,
          dir: 'relative',
          glob: '**/*.md',
          description: '',
        },
      ],
    }))

    await expect(readConfig(join(dir, 'bad.json'))).rejects.toThrow(`${join(dir, 'bad.json')} is not valid JSON`)
    await expect(readConfig(join(dir, 'wrong.json'))).rejects.toThrow(/is not a valid collections file:[\s\S]*collections\[0\]\.name[\s\S]*collections\[0\]\.dir/)
  })
})

describe('kioku collection', () => {
  it('add writes the config with the first vault of the token, creates the collection and syncs it', async () => {
    const { f, cwd, run, file } = setup()
    const { requests, collections } = server(f)
    write(cwd, 'notes/a.md', '# A\n')
    write(cwd, 'notes/sub/b.md', '# B\n')
    write(cwd, 'notes/.obsidian/c.md', 'app state')
    write(cwd, 'notes/image.png', 'png')

    await run('add', 'notes', '--name', 'notes', '--description', 'My notes')

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      collections: [
        {
          name: 'notes',
          vault: 'personal',
          origin: ORIGIN,
          dir: join(cwd, 'notes'),
          glob: '**/*.md',
          description: 'My notes',
        },
      ],
    })
    expect(requests.map(request => `${request.method} ${request.path}?vault=${request.vault}`)).toEqual([
      'PUT /api/collections/notes?vault=personal',
      'PUT /api/collections/notes?vault=personal',
      'POST /api/collections/notes/plan?vault=personal',
      'POST /api/collections/notes/files?vault=personal',
    ])
    expect(requests[0]!.body).toEqual({ description: 'My notes' })
    expect(requests[2]!.body).toEqual({
      files: [
        {
          path: 'a.md',
          sha256: createHash('sha256').update('# A\n').digest('hex'),
        },
        {
          path: 'sub/b.md',
          sha256: createHash('sha256').update('# B\n').digest('hex'),
        },
      ],
    })
    expect(requests[3]!.body).toEqual({
      files: [
        { path: 'a.md', content: '# A\n' },
        { path: 'sub/b.md', content: '# B\n' },
      ],
    })
    expect([
      ...collections.get('notes')!.files.keys(),
    ]).toEqual(['a.md', 'sub/b.md'])
    expect(f.output).toContain('notes: created 2, updated 0, unchanged 0, refused 0, archived 0.')
  })

  it('add refuses a bad name or description, and a folder that does not exist, before any request', async () => {
    const { f, cwd, run } = setup()
    const { requests } = server(f)
    mkdirSync(join(cwd, 'notes'))

    await expect(run('add', 'notes', '--name', 'My Notes')).rejects.toThrow('--name "My Notes"')
    await expect(run('add', 'notes', '--name', 'notes', '--description', 'two\nlines')).rejects.toThrow('--description: use one line')
    await expect(run('add', 'missing', '--name', 'notes')).rejects.toThrow('is not a folder')
    expect(requests).toEqual([])
    expect(f.requests).toEqual([])
  })

  it('sync uploads at most 50 files and 8 MiB per request', async () => {
    const { f, cwd, run } = setup()
    const { requests } = server(f)
    for (let index = 0; index < 120; index++)
      write(cwd, `many/${String(index).padStart(3, '0')}.md`, `note ${index}\n`)
    for (let index = 0; index < 20; index++)
      write(cwd, `big/${index}.md`, 'x'.repeat(900 * 1024))

    await run('add', 'many', '--name', 'many', '--vault', 'work')
    await run('add', 'big', '--name', 'big', '--vault', 'work')

    const uploads = (name: string) => requests.filter(request => request.path === `/api/collections/${name}/files`)
    expect(uploads('many').map(request => request.body.files.length)).toEqual([50, 50, 20])
    expect(uploads('big').length).toBeGreaterThan(2)
    for (const request of uploads('big'))
      expect(request.bytes).toBeLessThanOrEqual(REQUEST_MAX_BYTES)
    expect(uploads('big').flatMap(request => request.body.files.map((file: { path: string }) => file.path))).toHaveLength(20)
    expect(requests.every(request => request.vault === 'work')).toBe(true)
  })

  it('sync again changes nothing; after an edit and a delete it uploads one file and archives one', async () => {
    const { f, cwd, run } = setup()
    const { requests } = server(f)
    write(cwd, 'notes/a.md', 'a')
    write(cwd, 'notes/b.md', 'b')
    write(cwd, 'notes/c.md', 'c')
    await run('add', 'notes', '--name', 'notes')
    requests.length = 0
    f.output.length = 0

    await run('sync')

    expect(requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'PUT /api/collections/notes',
      'POST /api/collections/notes/plan',
    ])
    expect(f.output).toContain('notes: created 0, updated 0, unchanged 3, refused 0, archived 0.')

    write(cwd, 'notes/a.md', 'a, edited')
    unlinkSync(join(cwd, 'notes/c.md'))
    requests.length = 0

    await run('sync', 'notes')

    expect(requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'PUT /api/collections/notes',
      'POST /api/collections/notes/plan',
      'POST /api/collections/notes/files',
      'POST /api/collections/notes/remove',
    ])
    expect(requests[2]!.body).toEqual({
      files: [
        { path: 'a.md', content: 'a, edited' },
      ],
    })
    expect(requests[3]!.body).toEqual({
      paths: ['c.md'],
    })
    expect(f.output).toContain('notes: created 0, updated 1, unchanged 1, refused 0, archived 1.')
  })

  it('sync reports files that the server refuses, files that are not UTF-8 and symbolic links, and keeps the glob', async () => {
    const { f, cwd, run } = setup()
    server(f, {
      refuse: (_path, content) => content.includes('SECRET')
        ? 'the file contains a secret (github-pat)'
        : undefined,
    })
    write(cwd, 'notes/ok.md', 'fine')
    write(cwd, 'notes/key.md', 'SECRET')
    write(cwd, 'notes/latin1.md', new Uint8Array([0xE9]))
    write(cwd, 'notes/drafts/skip.md', 'draft')
    symlinkSync(join(cwd, 'notes/ok.md'), join(cwd, 'notes/link.md'))

    await run('add', 'notes', '--name', 'notes', '--glob', '*.md')

    expect(f.output).toContain('notes: created 1, updated 0, unchanged 0, refused 3, archived 0.')
    expect(f.output).toEqual(expect.arrayContaining([
      '  refused link.md: symbolic links are not followed',
      '  refused key.md: the file contains a secret (github-pat)',
      '  refused latin1.md: the file is not UTF-8 text',
    ]))
  })

  it('sync fails on an unknown name and says when there are no collections', async () => {
    const { f, run } = setup()
    server(f)

    await run('sync')
    expect(f.output).toEqual([
      expect.stringContaining('No collections in'),
    ])
    await expect(run('sync', 'nope')).rejects.toThrow('No collection named nope')
  })

  it('add again with the same name updates the folder, the glob and the description; another vault is refused', async () => {
    const { f, cwd, run, file } = setup()
    server(f)
    write(cwd, 'one/a.md', 'a')
    write(cwd, 'two/b.md', 'b')
    await run('add', 'one', '--name', 'notes')

    await run('add', 'two', '--name', 'notes', '--description', 'Second')

    expect((await readConfig(file)).collections).toEqual([
      {
        name: 'notes',
        vault: 'personal',
        origin: ORIGIN,
        dir: join(cwd, 'two'),
        glob: '**/*.md',
        description: 'Second',
      },
    ])
    expect(f.output).toContain('notes: created 1, updated 0, unchanged 0, refused 0, archived 1.')
    await expect(run('add', 'two', '--name', 'notes', '--vault', 'work')).rejects.toThrow('exists for the vault personal')
  })

  it('list shows the local collections with their server file counts, and --json prints them', async () => {
    const { f, cwd, run } = setup()
    server(f)
    write(cwd, 'notes/a.md', 'a')
    await run('add', 'notes', '--name', 'notes', '--description', 'My notes')
    f.output.length = 0

    await run('list')
    expect(f.output).toEqual([`notes (vault personal at ${ORIGIN}): ${join(cwd, 'notes')}, glob **/*.md, 1 files, synced 2026-11-27T00:00:00.000Z\n  My notes`])

    f.output.length = 0
    await run('list', '--json')
    expect(JSON.parse(f.output.join('\n'))).toEqual({
      collections: [
        {
          name: 'notes',
          vault: 'personal',
          origin: ORIGIN,
          dir: join(cwd, 'notes'),
          glob: '**/*.md',
          description: 'My notes',
          files: 1,
          updated_at: '2026-11-27T00:00:00.000Z',
        },
      ],
    })
  })

  it('remove deletes the collection on the server and in the config, and keeps the files', async () => {
    const { f, cwd, run, file } = setup()
    const { requests, collections } = server(f)
    write(cwd, 'notes/a.md', 'a')
    await run('add', 'notes', '--name', 'notes')
    requests.length = 0

    await run('remove', 'notes')

    expect(requests.map(request => `${request.method} ${request.path}?vault=${request.vault}`)).toEqual(['DELETE /api/collections/notes?vault=personal'])
    expect(collections.has('notes')).toBe(false)
    expect(await readConfig(file)).toEqual({ collections: [] })
    expect(readFileSync(join(cwd, 'notes/a.md'), 'utf8')).toBe('a')
    expect(f.output.at(-1)).toContain('archived 1 notes')
  })

  it('remove drops the config entry when the server does not know the collection', async () => {
    const { f, cwd, run, file } = setup()
    const { collections } = server(f)
    write(cwd, 'notes/a.md', 'a')
    await run('add', 'notes', '--name', 'notes')
    collections.delete('notes')

    await run('remove', 'notes')

    expect(await readConfig(file)).toEqual({ collections: [] })
    expect(f.output.at(-1)).toContain('archived 0 notes')
  })

  it('sync again uploads nothing for a file with a UTF-8 byte order mark', async () => {
    const { f, cwd, run } = setup()
    const { requests } = server(f)
    write(cwd, 'notes/bom.md', new Uint8Array([
      0xEF,
      0xBB,
      0xBF,
      ...new TextEncoder().encode('# Windows\n'),
    ]))
    await run('add', 'notes', '--name', 'notes')
    requests.length = 0

    await run('sync')

    expect(requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'PUT /api/collections/notes',
      'POST /api/collections/notes/plan',
    ])
  })

  it('add stops on a server error with the message and writes no config', async () => {
    const { f, cwd, run, file } = setup()
    server(f)
    write(cwd, 'notes/a.md', 'a')
    f.http('/api/collections/notes?', () => Response.json({ error: 'conflict', message: 'Active notes use the folder notes.' }, { status: 409 }))

    await expect(run('add', 'notes', '--name', 'notes')).rejects.toThrow('returned HTTP 409: Active notes use the folder notes.')
    expect(existsSync(file)).toBe(false)
  })
})
