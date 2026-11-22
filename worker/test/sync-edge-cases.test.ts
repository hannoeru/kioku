import type { SyncedVault } from './fixtures/sync'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it, onTestFinished } from 'vitest'
import { renderNote } from '../src/markdown/note'
import { deliver, push, repoFiles, repoOwner, runAlarms, setEnv, syncedVault } from './fixtures/sync'
import { actor as agent, created, note } from './fixtures/vault'
import { fakeGitHub } from './github'

async function seededVault(): Promise<SyncedVault> {
  const synced = await syncedVault()
  const result = await synced.sync.seed()
  if (result.status !== 'seeded')
    throw new Error(`expected a seed, got ${result.status}: ${result.message}`)
  return synced
}

async function readNote(synced: SyncedVault, ref: string) {
  return (await synced.notes.read(agent, {
    refs: [ref],
    include_links: false,
  })).notes[0]
}

// A note made in Kioku after the seed and written to Git by one outbound commit, with the file text as Git has it.
async function syncedNote(synced: SyncedVault, title: string, body: string, path: string) {
  const made = await created(synced.notes, note(title, body, { path }))
  await runAlarms(synced)
  const file = `${path}.md`
  return { id: made.id, path: file, text: (await repoFiles(synced))[file]! }
}

function issues(synced: SyncedVault) {
  return synced.sync.status().then(status => status.issues.map(issue => [issue.path, issue.reason]))
}

function conflictCopies(files: Record<string, string>): string[] {
  return Object.keys(files).filter(file => file.includes('.conflict-'))
}

// Makes GitHub calls from the Durable Objects go through `wrap`, for this test only.
function wrapFetch(wrap: (real: typeof fetch, input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): void {
  const real = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => wrap(real, input, init)) as typeof fetch
  onTestFinished(() => {
    globalThis.fetch = real
  })
}

function isRefUpdate(input: RequestInfo | URL, init?: RequestInit): boolean {
  return init?.method === 'PATCH' && String(input).includes('/git/refs/heads/')
}

describe('git sync edge cases', () => {
  it('makes a stale Git edit of a note archived in Kioku a conflict copy, and the note stays archived with the Kioku edit', async () => {
    const synced = await seededVault()
    const { id, path, text } = await syncedNote(synced, 'Plan', 'Body.', 'inbox/plan')
    await synced.notes.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Agent line.' },
      ],
    })
    await synced.notes.forget(agent, {
      ids: [id],
      mode: 'archive',
      reason: 'agent cleanup',
    })
    await deliver(synced, await push(synced, {
      [path]: text.replace('Body.', 'Body. User line.'),
    }))

    const current = (await synced.notes.exportNote(id))!
    expect(current).toMatchObject({ status: 'archived', version: 3 })
    expect(current.body).toContain('Agent line.')
    expect(await issues(synced)).toEqual([
      [path, 'conflict'],
    ])
    const files = await repoFiles(synced)
    expect(files[path]).toBeUndefined()
    const copies = conflictCopies(files)
    expect(copies).toHaveLength(1)
    expect(files[copies[0]!]).toContain('Body. User line.')
  })

  it('makes a copy of a note file with the same id a new note, and leaves the original note and its file as they are', async () => {
    const synced = await seededVault()
    const { id, path, text } = await syncedNote(synced, 'Template', 'Template body.', 'inbox/template')
    await deliver(synced, await push(synced, {
      'inbox/meeting.md': text.replace('Template body.', 'Meeting notes for Monday.'),
    }))

    expect(await readNote(synced, id)).toMatchObject({ path: 'inbox/template', version: 1, body: 'Template body.' })
    const copy = await readNote(synced, 'inbox/meeting')
    expect(copy).toMatchObject({ body: 'Meeting notes for Monday.' })
    expect(copy!.id).not.toBe(id)
    expect((await synced.sync.files()).map(row => [row.path, row.note_id])).toEqual([
      ['inbox/meeting.md', copy!.id],
      [path, id],
    ])

    await deliver(synced, await push(synced, {
      [path]: text.replace('Template body.', 'Template body v2.'),
    }))
    expect(await readNote(synced, id)).toMatchObject({ path: 'inbox/template', body: 'Template body v2.' })
    expect(await readNote(synced, copy!.id)).toMatchObject({ path: 'inbox/meeting', body: 'Meeting notes for Monday.' })
  })

  it('still moves the note when the file with its id is added and its old file is removed in the same push', async () => {
    const synced = await seededVault()
    const { id, path, text } = await syncedNote(synced, 'Moved', 'Moved body.', 'inbox/moved')
    await deliver(synced, await push(synced, { [path]: null, 'done/moved elsewhere.md': `${text}\nA big rewrite that Git does not see as a rename.\n` }))
    expect(await readNote(synced, id)).toMatchObject({ status: 'active', path: 'done/moved elsewhere' })
    expect(await issues(synced)).toEqual([])
  })

  it('knows its own outbound commit after the answer to the ref update is lost: no conflict copy, and a superseded note stays superseded', async () => {
    const synced = await seededVault()
    const kept = await syncedNote(synced, 'Kept', 'Kept body.', 'inbox/kept')
    const old = await syncedNote(synced, 'Old', 'Old body.', 'inbox/old')
    await synced.notes.edit(agent, {
      id: kept.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Agent line.' },
      ],
    })
    const replacement = await synced.notes.write(agent, {
      ...note('New', 'New body.', { path: 'inbox/new' }),
      supersedes: old.id,
    })
    let lose = true
    wrapFetch(async (real, input, init) => {
      const response = await real(input, init)
      if (lose && isRefUpdate(input, init)) {
        lose = false
        throw new Error('network connection lost')
      }
      return response
    })
    await runAlarms(synced)
    expect((await synced.sync.status()).last_error).toContain('network connection lost')
    expect((await repoFiles(synced))['inbox/kept.md']).toContain('Agent line.')

    await synced.sync.run()
    await runAlarms(synced)
    const status = await synced.sync.status()
    expect(status).toMatchObject({ last_error: null, pending_outbound: 0, issues: [] })
    expect(status.synced_commit).toBe(await fakeGitHub().head(repoOwner, synced.repo))
    expect(conflictCopies(await repoFiles(synced))).toEqual([])
    expect(await readNote(synced, kept.id)).toMatchObject({ status: 'active', version: 2 })
    expect(await synced.notes.exportNote(old.id)).toMatchObject({ status: 'superseded', superseded_by: (replacement as { id: string }).id })
  })

  it('keeps a skipped file (too large) as a conflict copy when an outbound commit writes its note over it', async () => {
    const synced = await seededVault()
    const { id, path, text } = await syncedNote(synced, 'Small', 'Small.', 'inbox/big')
    await deliver(synced, await push(synced, {
      [path]: text.replace('Small.', `User draft. ${'x'.repeat(70_000)}`),
    }))
    expect(await issues(synced)).toEqual([
      [path, 'too_large'],
    ])

    await synced.notes.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Agent line.' },
      ],
    })
    await runAlarms(synced)
    const files = await repoFiles(synced)
    expect(files[path]).toBe(renderNote((await synced.notes.exportNote(id))!))
    const copies = conflictCopies(files)
    expect(copies).toHaveLength(1)
    expect(files[copies[0]!]).toContain('User draft.')
    const [issue] = (await synced.sync.status()).issues
    expect(issue).toMatchObject({
      path,
      reason: 'conflict',
      message: expect.stringContaining(copies[0]!),
    })

    await synced.notes.edit(agent, {
      id,
      if_version: 2,
      ops: [
        { op: 'append', text: 'Second line.' },
      ],
    })
    await runAlarms(synced)
    expect(conflictCopies(await repoFiles(synced))).toHaveLength(1)
  })

  it('clears the sync state when the vault is pointed at another repository, so the seed writes the new repository', async () => {
    const synced = await seededVault()
    const made = await syncedNote(synced, 'Moved repo', 'Body.', 'inbox/moved repo')
    await push(synced, { 'bad:name.md': 'x' })
    await synced.sync.run()
    await runAlarms(synced)
    expect(await issues(synced)).toEqual([
      ['bad:name.md', 'invalid'],
    ])

    const repo = `${synced.repo}-2`
    await fakeGitHub().createRepository(repoOwner, repo, {
      files: { '.gitignore': '' },
    })
    setEnv({
      GITHUB_SYNC_REPOS: JSON.stringify({ [synced.vault]: `${repoOwner}/${repo}@main` }),
    })
    expect(await synced.sync.status()).toMatchObject({ synced_commit: null, pending_outbound: 0, issues: [] })
    expect(await synced.sync.files()).toEqual([])

    const seed = await synced.sync.seed()
    expect(seed).toMatchObject({ status: 'seeded', files: 1, commit: await fakeGitHub().head(repoOwner, repo) })
    expect(Object.keys(await fakeGitHub().files(repoOwner, repo))).toContain(made.path)
  })

  it('records a 404 from GitHub as a failed run when the App lost the repository, and makes a new token for the next run', async () => {
    const synced = await seededVault()
    const tokens = (await fakeGitHub().stats()).tokensIssued
    await fakeGitHub().setInstalled(repoOwner, synced.repo, false)
    await deliver(synced, await push(synced, { 'inbox/after removal.md': 'Hello.' }))
    expect((await synced.sync.status()).last_error).toContain('404')
    expect(await runInDurableObject(synced.sync, (_instance, state) => state.storage.kv.get('installation_token'))).toBeUndefined()

    await fakeGitHub().setInstalled(repoOwner, synced.repo, true)
    await synced.sync.run()
    await runAlarms(synced)
    expect((await fakeGitHub().stats()).tokensIssued).toBe(tokens + 1)
    expect(await readNote(synced, 'inbox/after removal')).toMatchObject({ body: 'Hello.' })
  })

  it('does not write a note whose path inbound never reads (README, a dot folder), and records an issue for it', async () => {
    const synced = await syncedVault()
    await created(synced.notes, note('Readme', 'Seeded readme.', { path: 'README' }))
    expect(await synced.sync.seed()).toMatchObject({ status: 'seeded', files: 0 })
    await created(synced.notes, note('Hidden', 'Hidden.', { path: '.obsidian/hidden' }))
    await runAlarms(synced)

    const files = await repoFiles(synced)
    expect(files['README.md']).toBeUndefined()
    expect(files['.obsidian/hidden.md']).toBeUndefined()
    expect((await issues(synced)).sort()).toEqual([
      ['.obsidian/hidden.md', 'invalid'],
      ['README.md', 'invalid'],
    ])
    expect((await synced.sync.status()).pending_outbound).toBe(0)
  })

  it('spends at most 50 subrequests in one alarm, also when an outbound commit meets a user push and imports it first', async () => {
    const synced = await seededVault()
    const made = await syncedNote(synced, 'Busy', 'Busy.', 'inbox/busy')
    const first = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`first/note ${index}.md`, `First ${index}.`]))
    const second = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`second/note ${index}.md`, `Second ${index}.`]))
    await synced.notes.edit(agent, {
      id: made.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Agent line.' },
      ],
    })
    await synced.sync.notify(await push(synced, first))
    let raced = false
    wrapFetch(async (real, input, init) => {
      if (!raced && isRefUpdate(input, init)) {
        raced = true
        await push(synced, second)
      }
      return real(input, init)
    })

    const spent: number[] = []
    for (let alarms = 0; alarms < 10; alarms++) {
      const before = (await fakeGitHub().stats()).requests.length
      const ran = await runDurableObjectAlarm(synced.sync)
      const requests = (await fakeGitHub().stats()).requests.slice(before)
      const vaultCalls = requests.filter(line => line.includes('/git/blobs/') || /^GET \/repos\/[^?]+\/git\/commits\/[0-9a-f]{40}$/u.test(line)).length
      spent.push(requests.length + vaultCalls)
      if (!ran)
        break
    }
    expect(raced).toBe(true)
    expect(Math.max(...spent)).toBeLessThanOrEqual(50)
    expect(await synced.sync.status()).toMatchObject({ last_error: null, pending_outbound: 0 })
    expect(await synced.sync.files()).toHaveLength(46)
    expect((await repoFiles(synced))['inbox/busy.md']).toContain('Agent line.')
  })

  it('archives a note whose file was removed in Git after a Kioku change, and records a conflict issue', async () => {
    const synced = await seededVault()
    const { id, path } = await syncedNote(synced, 'Removed', 'Body.', 'inbox/removed')
    await synced.notes.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Agent line.' },
      ],
    })
    await deliver(synced, await push(synced, { [path]: null }))

    expect(await synced.notes.exportNote(id)).toMatchObject({ status: 'archived', version: 3 })
    expect(await issues(synced)).toEqual([
      [path, 'conflict'],
    ])
  })
})
