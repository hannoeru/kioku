import type { SyncedVault } from './fixtures/sync'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { renderNote } from '../src/markdown/note'
import { deliver, gitWrites, imported, push, repoOwner, runAlarms, setEnv, syncedVault } from './fixtures/sync'
import { actor as agent, created, note } from './fixtures/vault'
import { fakeGitHub } from './github'

async function readNote(synced: SyncedVault, ref: string) {
  return (await synced.notes.read(agent, {
    refs: [ref],
    include_links: false,
  })).notes[0]
}

// A note file in the Kioku format, with its id, as a vault export writes it.
async function kiokuFile(synced: SyncedVault, title: string, body: string, path: string) {
  const made = await created(synced.notes, note(title, body, { path }))
  return {
    id: made.id,
    path: `${path}.md`,
    text: renderNote((await synced.notes.exportNote(made.id))!),
  }
}

function issues(synced: SyncedVault) {
  return synced.sync.status().then(status => status.issues.map(issue => [issue.path, issue.reason]))
}

describe('git sync edge cases', () => {
  it('makes a copy of a note file with the same id a new note, and leaves the original note and its file as they are', async () => {
    const synced = await syncedVault()
    const { id, path, text } = await kiokuFile(synced, 'Template', 'Template body.', 'inbox/template')
    await push(synced, { [path]: text })
    await imported(synced)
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
  })

  it('still moves the note when the file with its id is added and its old file is removed in the same push', async () => {
    const synced = await syncedVault()
    const { id, path, text } = await kiokuFile(synced, 'Moved', 'Moved body.', 'inbox/moved')
    await push(synced, { [path]: text })
    await imported(synced)
    await deliver(synced, await push(synced, { [path]: null, 'done/moved elsewhere.md': `${text}\nA big rewrite that Git does not see as a rename.\n` }))
    expect(await readNote(synced, id)).toMatchObject({ status: 'active', path: 'done/moved elsewhere' })
    expect(await issues(synced)).toEqual([])
  })

  it('applies a new file at the path of a Kioku note to that note, because Git wins', async () => {
    const synced = await syncedVault()
    await imported(synced)
    const mine = await created(synced.notes, note('Agent note', 'Written by an agent.', { path: 'inbox/shared' }))
    await deliver(synced, await push(synced, { 'inbox/shared.md': 'Written in Git.' }))
    expect(await readNote(synced, mine.id)).toMatchObject({ version: 2, body: 'Written in Git.', path: 'inbox/shared' })
    expect((await synced.sync.files()).map(row => row.note_id)).toEqual([mine.id])
  })

  it('records an invalid issue for a file of a superseded note, and changes nothing', async () => {
    const synced = await syncedVault()
    const old = await kiokuFile(synced, 'Old', 'Old body.', 'inbox/old')
    await synced.notes.write(agent, {
      ...note('New', 'New body.', { path: 'inbox/new' }),
      supersedes: old.id,
    })
    await push(synced, {
      [old.path]: old.text.replace('Old body.', 'Edited.'),
    })
    await imported(synced)
    expect(await readNote(synced, old.id)).toMatchObject({ status: 'superseded', body: 'Old body.' })
    expect(await issues(synced)).toEqual([
      [old.path, 'invalid'],
    ])
  })

  it('skips a file larger than 64 KB once, and applies the next push of a smaller file', async () => {
    const synced = await syncedVault({
      files: { 'inbox/big.md': 'Small.' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/big'))!
    await deliver(synced, await push(synced, { 'inbox/big.md': `User draft. ${'x'.repeat(70_000)}` }))
    expect(await issues(synced)).toEqual([
      ['inbox/big.md', 'too_large'],
    ])
    expect(await readNote(synced, id)).toMatchObject({ version: 1, body: 'Small.' })

    await deliver(synced, await push(synced, { 'inbox/big.md': 'Small again.' }))
    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'Small again.' })
    expect(await issues(synced)).toEqual([])
  })

  it('clears the sync state when the vault is pointed at another repository, so the next run imports the new repository', async () => {
    const synced = await syncedVault({
      files: { 'inbox/first.md': 'First.', 'bad:name.md': 'x' },
    })
    await imported(synced)
    expect(await issues(synced)).toEqual([
      ['bad:name.md', 'invalid'],
    ])
    const first = (await readNote(synced, 'inbox/first'))!

    const repo = `${synced.repo}-2`
    await fakeGitHub().createRepository(repoOwner, repo, {
      files: { 'inbox/second.md': 'Second.' },
    })
    setEnv({
      GITHUB_SYNC_REPOS: JSON.stringify({ [synced.vault]: `${repoOwner}/${repo}@main` }),
    })
    expect(await synced.sync.status()).toMatchObject({ synced_commit: null, issues: [] })
    expect(await synced.sync.files()).toEqual([])
    expect((await synced.notes.edit(agent, {
      id: first.id,
      if_version: 1,
      ops: [
        { op: 'append', text: '\nNow in Kioku only.' },
      ],
    })).status).toBe('updated')

    await imported(synced)
    expect(await readNote(synced, 'inbox/second')).toMatchObject({ body: 'Second.' })
    expect((await synced.sync.status()).synced_commit).toBe(await fakeGitHub().head(repoOwner, repo))
  })

  it('records a 404 from GitHub as a failed run when the App lost the repository, and makes a new token for the next run', async () => {
    const synced = await syncedVault()
    await imported(synced)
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

  it('spends at most 50 subrequests in one alarm, also when a second push arrives during a run', async () => {
    const synced = await syncedVault()
    await imported(synced)
    const first = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`first/note ${index}.md`, `First ${index}.`]))
    const second = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`second/note ${index}.md`, `Second ${index}.`]))
    await synced.sync.notify(await push(synced, first))
    await synced.sync.notify(await push(synced, second))

    const spent: number[] = []
    for (let alarms = 0; alarms < 10; alarms++) {
      const before = (await fakeGitHub().stats()).requests.length
      const ran = await runDurableObjectAlarm(synced.sync)
      const requests = (await fakeGitHub().stats()).requests.slice(before)
      const vaultCalls = requests.filter(line => line.includes('/git/blobs/')).length
      spent.push(requests.length + vaultCalls)
      if (!ran)
        break
    }
    expect(Math.max(...spent)).toBeLessThanOrEqual(50)
    expect(await synced.sync.status()).toMatchObject({ last_error: null, synced_commit: await fakeGitHub().head(repoOwner, synced.repo) })
    expect(await synced.sync.files()).toHaveLength(45)
    expect(await gitWrites()).toEqual([])
  })
})
