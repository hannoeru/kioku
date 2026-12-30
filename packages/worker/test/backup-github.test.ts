import type { BackupsResponse, GithubBackupResponse } from '../src/api/v1/contract'
import type { AppKey } from './fakes/github'
import type { Dashboard } from './fixtures/session'
import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MANIFEST_PATH } from '../src/backup/run'
import worker from '../src/index'
import { renderNote } from '../src/markdown/note'
import { appKey, FakeGitHub } from './fakes/github'
import { Browser } from './fixtures/http'
import { testEnv } from './fixtures/mcp'
import { nightlyTick } from './fixtures/nightly'
import { api, dashboard } from './fixtures/session'
import { actor, created, holdJobs, note, openVault } from './fixtures/vault'

let key: AppKey
let github: FakeGitHub
let backupEnv: typeof testEnv & { GITHUB_APP_ID: string, GITHUB_APP_PRIVATE_KEY: string }

beforeAll(async () => {
  key = await appKey()
})

beforeEach(async () => {
  github = new FakeGitHub(key)
  vi.spyOn(globalThis, 'fetch').mockImplementation(github.fetch)
  await github.push('main', { 'README.md': '# My notes backup\n' }, 'Initial commit')
  backupEnv = { ...testEnv, GITHUB_APP_ID: key.appId, GITHUB_APP_PRIVATE_KEY: key.pkcs1 }
  await openVault().updateBackupSettings({
    github: { repository: github.fullName, branch: 'main' },
  })
})

function callWith(env: object) {
  return async (input: string, init?: RequestInit) => {
    const ctx = createExecutionContext()
    const response = await worker.fetch(new Request(input, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>, env as Env, ctx)
    await waitOnExecutionContext(ctx)
    return response
  }
}

async function session(env: object = backupEnv): Promise<Dashboard> {
  const signedIn = await dashboard()
  const browser = new Browser(callWith(env))
  browser.cookies = signedIn.browser.cookies
  return { browser, csrf: signedIn.csrf }
}

async function backUpNow(env: object = backupEnv): Promise<Response> {
  return api(await session(env), '/backups/github', { method: 'POST' })
}

async function run(env: object = backupEnv): Promise<GithubBackupResponse['run']> {
  const response = await backUpNow(env)
  expect(response.status).toBe(200)
  return (await response.json<GithubBackupResponse>()).run
}

async function backups(env: object = backupEnv): Promise<BackupsResponse> {
  return (await api(await session(env), '/backups')).json<BackupsResponse>()
}

async function mirrorFile(id: string): Promise<[string, string]> {
  const mirror = (await openVault().exportNote(id))!
  return [
    `notes/${mirror.path}.md`,
    renderNote(mirror),
  ]
}

function manifest(): { format: number, notes: { id: string, path: string, version: number, status: string }[] } {
  return JSON.parse(github.files().get(MANIFEST_PATH)!)
}

describe('backup to GitHub', () => {
  it('commits every note in the export layout and a manifest in one commit, and keeps the other files', async () => {
    const vault = openVault()
    const first = await created(vault, note('Cloudflare Queues', 'Message queue.', { type: 'project' }))
    const second = await created(vault, note('Kioku search', 'Hybrid search.', { path: 'kioku/search' }))

    const result = await run()

    const head = github.refs.get('main')!
    expect(result).toEqual({
      finished_at: expect.any(String),
      result: 'committed',
      commit_url: `https://github.com/owner/kioku-backup/commit/${head}`,
      changed_files: 3,
      error: null,
    })
    expect(github.files()).toEqual(new Map([
      ['README.md', '# My notes backup\n'],
      await mirrorFile(first.id),
      await mirrorFile(second.id),
      [
        MANIFEST_PATH,
        expect.any(String),
      ],
    ]))
    expect(manifest()).toEqual({
      format: 1,
      notes: [
        {
          id: first.id,
          path: first.path,
          version: 1,
          status: 'active',
        },
        {
          id: second.id,
          path: 'kioku/search',
          version: 1,
          status: 'active',
        },
      ],
    })
    expect(github.history().map(commit => commit.message)).toEqual(['Back up Kioku: 3 changed files', 'Initial commit'])
    const state = await backups()
    expect(state.github).toEqual({
      set_up: true,
      running_since: null,
      last_run: result,
      last_commit: { at: result.finished_at, url: result.commit_url },
    })
  })

  it('makes a fixed number of GitHub requests, not one for each note', async () => {
    const vault = openVault()
    for (let index = 0; index < 40; index++)
      await created(vault, note(`Note ${crypto.randomUUID()}`, `Body ${crypto.randomUUID()}.`))

    expect((await run()).changed_files).toBe(41)

    expect(github.requests.map(request => `${request.method} ${request.path.replace(/[0-9a-f]{40}/g, '<sha>')}`)).toEqual([
      'GET /repos/owner/kioku-backup/installation',
      'POST /app/installations/7/access_tokens',
      'GET /repos/owner/kioku-backup',
      'GET /repos/owner/kioku-backup/git/ref/heads/main',
      'GET /repos/owner/kioku-backup/git/commits/<sha>',
      'GET /repos/owner/kioku-backup/git/trees/<sha>',
      'POST /repos/owner/kioku-backup/git/trees',
      'POST /repos/owner/kioku-backup/git/commits',
      'PATCH /repos/owner/kioku-backup/git/refs/heads/main',
    ])
    expect(JSON.parse(github.requests[1]!.body)).toEqual({
      repositories: ['kioku-backup'],
      permissions: { contents: 'write' },
    })
  })

  it('sends a large first backup in several trees of at most about 2 MiB of text', async () => {
    const words = [
      'river',
      'stone',
      'cloud',
      'maple',
      'ember',
      'harbor',
      'violet',
      'cedar',
      'orbit',
      'meadow',
      'copper',
      'lantern',
    ]
    const vault = openVault()
    await holdJobs(vault)
    const ids: string[] = []
    for (let index = 0; index < 40; index++) {
      const body = Array.from({ length: 9000 }, () => words[Math.floor(Math.random() * words.length)]).join(' ')
      ids.push((await created(vault, note(`Long note ${crypto.randomUUID()}`, body))).id)
    }

    expect((await run()).changed_files).toBe(41)

    const trees = github.requests.filter(request => request.method === 'POST' && request.path.endsWith('/git/trees'))
    expect(trees).toHaveLength(2)
    expect(JSON.parse(trees[1]!.body).base_tree, 'the second tree builds on the first').not.toBe(JSON.parse(trees[0]!.body).base_tree)
    for (const id of ids) {
      const [path, text] = await mirrorFile(id)
      expect(github.files().get(path)).toBe(text)
    }
  })

  it('makes no commit when nothing changed since the last run', async () => {
    await created(openVault(), note('Stable', 'Does not change.'))
    await run()
    const head = github.refs.get('main')

    const second = await run()

    expect(second).toMatchObject({
      result: 'unchanged',
      commit_url: null,
      changed_files: 0,
      error: null,
    })
    expect(github.refs.get('main')).toBe(head)
    expect((await backups()).github.last_commit?.url, 'the last commit stays on the page').toContain(head)
  })

  it('commits only the edited note and the manifest after an edit', async () => {
    const vault = openVault()
    const edited = await created(vault, note('Edited', 'Version one.'))
    const other = await created(vault, note('Other', 'Stays.'))
    await run()
    const otherBlob = github.trees.get(github.commits.get(github.refs.get('main')!)!.tree)!.get((await mirrorFile(other.id))[0])
    await vault.edit(actor, {
      id: edited.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Version two.' },
      ],
    })

    const result = await run()

    expect(result).toMatchObject({ result: 'committed', changed_files: 2 })
    const [path, text] = await mirrorFile(edited.id)
    expect(github.files().get(path)).toBe(text)
    expect(text).toContain('Version two.')
    expect(manifest().notes.find(entry => entry.id === edited.id)?.version).toBe(2)
    const posted = JSON.parse(github.requests.findLast(request => request.path.endsWith('/git/trees') && request.method === 'POST')!.body) as { tree: { path: string }[] }
    expect(posted.tree.map(entry => entry.path).sort()).toEqual([MANIFEST_PATH, path].sort())
    expect(github.trees.get(github.commits.get(github.refs.get('main')!)!.tree)!.get((await mirrorFile(other.id))[0])).toBe(otherBlob)
  })

  it('deletes the file of a deleted note and keeps the files that Kioku does not own', async () => {
    const vault = openVault()
    const gone = await created(vault, note('Old phone number', 'It changed.', { path: 'people/old-phone' }))
    await created(vault, note('Kept', 'Stays.'))
    await run()
    await github.push('main', { 'docs/how-to-restore.md': 'Clone the repository.\n' })
    await vault.forget(actor, {
      ids: [gone.id],
      mode: 'delete',
      reason: 'stale',
    })

    const result = await run()

    expect(result).toMatchObject({ result: 'committed', changed_files: 2 })
    const files = github.files()
    expect(files.has('notes/people/old-phone.md')).toBe(false)
    expect(files.get('README.md')).toBe('# My notes backup\n')
    expect(files.get('docs/how-to-restore.md')).toBe('Clone the repository.\n')
    expect(manifest().notes.map(entry => entry.id)).not.toContain(gone.id)
  })

  it('starts again on the new head once when someone pushes during the run', async () => {
    const { id } = await created(openVault(), note('Raced', 'Body.'))
    github.beforeRefUpdate = async () => {
      await github.push('main', { 'README.md': '# Edited during the backup\n' }, 'Edit during the backup')
    }

    const result = await run()

    expect(result).toMatchObject({ result: 'committed', changed_files: 2 })
    expect(github.files().get('README.md')).toBe('# Edited during the backup\n')
    expect(github.files().get((await mirrorFile(id))[0])).toBeDefined()
    expect(github.history().map(commit => commit.message)).toEqual(['Back up Kioku: 2 changed files', 'Edit during the backup', 'Initial commit'])
  })

  it('fails without a commit when the branch moves on both tries', async () => {
    await created(openVault(), note('Raced', 'Body.'))
    const pushDuringUpdate = async () => {
      await github.push('main', { 'README.md': `# ${Math.random()}\n` })
    }
    github.beforeRefUpdate = async () => {
      await pushDuringUpdate()
      github.beforeRefUpdate = pushDuringUpdate
    }

    const result = await run()

    expect(result).toMatchObject({
      result: 'failed',
      commit_url: null,
      error: expect.stringContaining('Someone else pushed to main during the backup, two times'),
    })
    expect(github.files().has(MANIFEST_PATH)).toBe(false)
  })

  it('reports a missing installation and keeps the error on the page', async () => {
    github.installed = false

    const result = await run()

    expect(result).toMatchObject({
      result: 'failed',
      changed_files: 0,
      error: 'The GitHub App is not installed on owner/kioku-backup. Install it on that repository (GitHub, the App settings, Install App).',
    })
    expect((await backups()).github.last_run).toEqual(result)
    expect(github.requests).toHaveLength(1)
  })

  it('refuses a public repository and writes nothing to it', async () => {
    github.repoPrivate = false
    await created(openVault(), note('Public test', 'This must not reach a public repository.'))

    const result = await run()

    expect(result).toMatchObject({
      result: 'failed',
      changed_files: 0,
      error: 'owner/kioku-backup is public, so Kioku does not back up your notes to it. Make the repository private, or choose a private repository.',
    })
    expect(github.requests.filter(request => request.method !== 'GET' && !request.path.endsWith('/access_tokens'))).toEqual([])
  })

  it('reports a missing Contents write permission', async () => {
    github.canWrite = false

    expect((await run()).error).toContain('Contents: Read and write')
  })

  it('reports a branch that does not exist', async () => {
    await openVault().updateBackupSettings({
      github: { repository: github.fullName, branch: 'backup' },
    })

    expect((await run()).error).toBe('The branch backup does not exist in owner/kioku-backup. Create it, or choose another branch.')
  })

  it('makes the first commit of an empty repository through the Contents API', async () => {
    github.refs.clear()
    const { id } = await created(openVault(), note('First', 'Body.'))

    const result = await run()

    expect(result.result).toBe('committed')
    expect(github.files().get((await mirrorFile(id))[0])).toBeDefined()
    expect(manifest().notes.map(entry => entry.id)).toEqual([id])
    expect(github.history().map(commit => commit.message)).toEqual(['Back up Kioku: 2 changed files', 'Start the Kioku backup'])
  })

  it('accepts the private key in PKCS#8 too', async () => {
    await created(openVault(), note('Note', 'Body.'))

    expect((await run({ ...backupEnv, GITHUB_APP_PRIVATE_KEY: key.pkcs8 })).result).toBe('committed')
  })

  it('runs one backup at a time and refuses a second one while the first runs', async () => {
    await created(openVault(), note('Note', 'Body.'))
    const release = github.pause()
    const first = backUpNow()
    await vi.waitFor(() => expect(github.requests.length).toBeGreaterThan(0))

    const second = await backUpNow()

    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({
      error: 'conflict',
      message: expect.stringMatching(/^A GitHub backup is already running \(since .+\)\.$/),
    })
    expect((await backups()).github.running_since).not.toBeNull()
    release()
    expect((await (await first).json<GithubBackupResponse>()).run.result).toBe('committed')
    expect(github.history()).toHaveLength(2)
    expect((await backups()).github.running_since).toBeNull()
  })

  it('takes over the lock of a run that stopped more than 15 minutes ago', async () => {
    await runInDurableObject(openVault(), (_instance, state) => {
      state.storage.kv.put('backup:github_lock', {
        lease: 'crashed',
        since: new Date(Date.now() - 16 * 60_000).toISOString(),
      })
    })
    await created(openVault(), note('Note', 'Body.'))

    expect((await run()).result).toBe('committed')
  })

  it('runs with the nightly job', async () => {
    const { id } = await created(openVault(), note('Nightly', 'Body.'))

    await nightlyTick(backupEnv)

    expect(github.files().get((await mirrorFile(id))[0])).toBeDefined()
    expect((await backups()).github.last_run?.result).toBe('committed')
  })

  it('never puts the installation token or the private key in a log, a response or the stored state', async () => {
    const logged: unknown[] = []
    for (const level of [
      'log',
      'info',
      'warn',
      'error',
      'debug',
    ] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(arg => arg instanceof Error
        ? `${arg.message} ${arg.stack}`
        : arg)))
    }
    await created(openVault(), note('Note', 'Body.'))
    const bodies = [
      await (await backUpNow()).text(),
      await (await api(await session(), '/backups')).text(),
    ]
    await openVault().updateBackupSettings({
      github: { repository: github.fullName, branch: 'gone' },
    })
    bodies.push(await (await backUpNow()).text())
    await openVault().updateBackupSettings({
      github: { repository: github.fullName, branch: 'main' },
    })
    await created(openVault(), note('Second', 'Body.'))
    github.refs.set('main', 'f'.repeat(40))
    bodies.push(await (await backUpNow()).text())
    bodies.push(await (await api(await session(), '/backups')).text())
    const stored = await runInDurableObject(openVault(), (_instance, state) => JSON.stringify([
      ...state.storage.kv.list(),
    ]))

    expect(github.tokens.length).toBeGreaterThanOrEqual(3)
    expect(logged.length, 'the failed runs logged').toBeGreaterThan(0)
    const everything = JSON.stringify([logged, bodies, stored])
    for (const token of github.tokens)
      expect(everything).not.toContain(token)
    expect(everything).not.toContain(key.pkcs1.split('\n')[1])
    expect(everything).not.toContain('Bearer')
  })
})

describe('backup to GitHub without the App secrets', () => {
  it('says that it is not set up, and the nightly job skips it without a failure', async () => {
    expect((await backups(testEnv)).github.set_up).toBe(false)
    const response = await backUpNow(testEnv)
    expect(response.status).toBe(409)
    expect((await response.json<{ message: string }>()).message).toContain('not set up')

    await nightlyTick(testEnv)

    expect(github.requests).toEqual([])
  })

  it('needs a repository and a branch first', async () => {
    await openVault().updateBackupSettings({ github: null })

    const response = await backUpNow()

    expect(response.status).toBe(409)
    expect((await response.json<{ message: string }>()).message).toBe('Choose a repository and a branch for the GitHub backup first.')
  })
})
