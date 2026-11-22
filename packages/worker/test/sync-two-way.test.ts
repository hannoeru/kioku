import type { SyncedVault } from './fixtures/sync'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { parseSignInConfig } from '../src/auth/config'
import { sessionCookie } from '../src/auth/session'
import { renderNote } from '../src/markdown/note'
import { runNightly } from '../src/ops/nightly'
import { gitBlobSha } from '../src/sync/github'
import { Browser } from './fixtures/http'
import { callWorker, deliver, push, repoFiles, repoOwner, runAlarms, setEnv, syncedVault, syncOwnerId } from './fixtures/sync'
import { actor as agent, created, note } from './fixtures/vault'
import { fakeGitHub } from './github'

const origin = env.PUBLIC_ORIGIN
const encoder = new TextEncoder()

async function seededVault(options?: Parameters<typeof syncedVault>[0]): Promise<SyncedVault> {
  const synced = await syncedVault(options)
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

async function rendered(synced: SyncedVault, id: string): Promise<string> {
  return renderNote((await synced.notes.exportNote(id))!)
}

function head(synced: SyncedVault): Promise<string | null> {
  return fakeGitHub().head(repoOwner, synced.repo)
}

async function refUpdates(): Promise<number> {
  return (await fakeGitHub().stats()).requests.filter(line => line.startsWith('PATCH ') && line.includes('/git/refs/heads/')).length
}

// A note made in Kioku after the seed and already written to Git by one outbound commit.
async function syncedNote(synced: SyncedVault, title: string, body: string, path?: string) {
  const made = await created(synced.notes, note(title, body, path === undefined
    ? {}
    : { path }))
  await runAlarms(synced)
  const current = await readNote(synced, made.id)
  return { id: made.id, path: `${current!.path}.md` }
}

describe('outbound sync', () => {
  it('waits about 2 seconds, then writes three quick Kioku changes in one commit with renderNote, and records each blob', async () => {
    const synced = await seededVault()
    const before = await head(synced)
    const updatesBefore = await refUpdates()
    const start = Date.now()
    const one = await created(synced.notes, note('One', 'First.'))
    const two = await created(synced.notes, note('会議 メモ', '今日。', { path: '日記/会議 メモ' }))
    await synced.notes.edit(agent, {
      id: one.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
      ],
    })

    expect((await synced.sync.status()).pending_outbound).toBe(2)
    const alarm = await runInDurableObject(synced.sync, (_instance, state) => state.storage.getAlarm())
    expect(alarm).toBeGreaterThanOrEqual(start + 2_000)
    expect(alarm).toBeLessThan(Date.now() + 2_100)
    expect(await head(synced)).toBe(before)

    await runAlarms(synced)
    expect(await refUpdates()).toBe(updatesBefore + 1)
    const files = await repoFiles(synced)
    expect(files['fact/one.md']).toBe(await rendered(synced, one.id))
    expect(files['日記/会議 メモ.md']).toBe(await rendered(synced, two.id))
    expect(await synced.sync.files()).toEqual(expect.arrayContaining([
      {
        note_id: one.id,
        path: 'fact/one.md',
        version: 2,
        blob_sha: await gitBlobSha(encoder.encode(files['fact/one.md']!)),
      },
      {
        note_id: two.id,
        path: '日記/会議 メモ.md',
        version: 1,
        blob_sha: await gitBlobSha(encoder.encode(files['日記/会議 メモ.md']!)),
      },
    ]))
    expect(await synced.sync.status()).toMatchObject({ synced_commit: await head(synced), pending_outbound: 0, last_error: null })
  })

  it('deletes the file of a superseded, archived or hard-deleted note, and keeps the files Kioku does not own', async () => {
    const synced = await seededVault({
      files: { '.obsidian/app.json': '{}', 'attachments/a.png': 'png' },
    })
    const old = await syncedNote(synced, 'Old', 'Old.')
    const archived = await syncedNote(synced, 'Archived', 'Body.')
    const deleted = await syncedNote(synced, 'Deleted', 'Body.')
    const replacement = await synced.notes.write(agent, {
      ...note('New', 'New.'),
      supersedes: old.id,
    })
    await synced.notes.forget(agent, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'test',
    })
    await synced.notes.forget(agent, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'test',
    })
    const updates = await refUpdates()
    await runAlarms(synced)

    expect(await refUpdates()).toBe(updates + 1)
    expect(Object.keys(await repoFiles(synced)).sort()).toEqual(['.obsidian/app.json', 'attachments/a.png', 'fact/new.md'])
    expect((await synced.sync.files()).map(row => row.note_id)).toEqual([replacement.status === 'created' && replacement.id])
  })

  it('writes a note moved in Kioku at its new path and deletes the old file', async () => {
    const synced = await seededVault()
    const moved = await syncedNote(synced, 'Moved', 'Body.')
    const text = (await repoFiles(synced))[moved.path]!
    await deliver(synced, await push(synced, { [moved.path]: null, 'archive/Moved note.md': text }))
    expect(await readNote(synced, moved.id)).toMatchObject({ path: 'archive/Moved note', version: 2 })

    await synced.notes.restore(agent, { id: moved.id, version: 1, if_version: 2 })
    await runAlarms(synced)
    const files = await repoFiles(synced)
    expect(Object.keys(files).filter(path => path.endsWith('.md'))).toEqual([moved.path])
    expect(files[moved.path]).toBe(await rendered(synced, moved.id))
    expect((await synced.sync.files()).map(row => [row.path, row.version])).toEqual([
      [moved.path, 3],
    ])
  })

  it('makes no inbound change for Kioku\'s own commit, and no outbound commit for an inbound edit (no echo loop)', async () => {
    const synced = await seededVault()
    const before = await head(synced)
    const { id, path } = await syncedNote(synced, 'Echo', 'Body.')
    const own = await head(synced)
    expect(own).not.toBe(before)

    await runInDurableObject(synced.sync, (_instance, state) => state.storage.kv.put('synced_commit', before))
    await deliver(synced, own!)
    expect(await readNote(synced, id)).toMatchObject({ version: 1 })
    expect(await synced.sync.status()).toMatchObject({ synced_commit: own, issues: [] })

    const updates = await refUpdates()
    const edited = (await repoFiles(synced))[path]!.replace('Body.', 'Edited in Obsidian.')
    const after = await push(synced, { [path]: edited })
    await deliver(synced, after)
    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'Edited in Obsidian.' })
    expect(await refUpdates()).toBe(updates)
    expect(await head(synced)).toBe(after)
    expect((await synced.sync.status()).pending_outbound).toBe(0)
  })

  it('imports a user push that lands between Kioku\'s read and its ref update, then lands the outbound commit on top of it', async () => {
    const synced = await seededVault()
    const { id } = await created(synced.notes, note('From agent', 'Agent text.'))
    const user = await push(synced, { 'inbox/From phone.md': 'Phone text.' })
    const updates = await refUpdates()
    await runAlarms(synced)

    expect(await refUpdates()).toBe(updates + 2)
    expect(await readNote(synced, 'inbox/From phone')).toMatchObject({ body: 'Phone text.' })
    const files = await repoFiles(synced)
    expect(files['fact/from-agent.md']).toBe(await rendered(synced, id))
    expect(files['inbox/From phone.md']).toContain('Phone text.')
    const commit = await runInDurableObject(synced.sync, (_instance, state) => state.storage.kv.get<string>('synced_commit'))
    expect(commit).toBe(await head(synced))
    expect(commit).not.toBe(user)
  })
})

describe('inbound sync, slice 2 rules', () => {
  it('keeps a conflict copy of the user\'s file and the current note in one commit when the note changed in Kioku after the last sync', async () => {
    const synced = await seededVault()
    const { id, path } = await syncedNote(synced, 'Shared', 'v1')
    await synced.notes.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'agent line' },
      ],
    })
    const mine = (await repoFiles(synced))[path]!.replace('v1', 'obsidian line')
    const after = await push(synced, { [path]: mine })
    const updates = await refUpdates()
    await deliver(synced, after)

    expect(await readNote(synced, id)).toMatchObject({
      version: 2,
      body: expect.stringContaining('agent line'),
    })
    expect(await refUpdates()).toBe(updates + 1)
    const files = await repoFiles(synced)
    const copies = Object.keys(files).filter(file => /^fact\/shared\.conflict-\d{8}T\d{6}\.md$/u.test(file))
    expect(copies).toHaveLength(1)
    expect(files[copies[0]!]).toBe(mine)
    expect(files[path]).toBe(await rendered(synced, id))
    expect((await synced.sync.files()).map(row => [row.path, row.version])).toEqual([
      [path, 2],
    ])
    expect((await synced.sync.status()).issues).toEqual([
      {
        path,
        reason: 'conflict',
        message: expect.stringContaining(copies[0]!),
        commit: after,
        at: expect.any(String),
      },
    ])
  })

  it('moves the note when its file is renamed, and applies a content change in the same push, with a Japanese path with spaces', async () => {
    const synced = await seededVault()
    const { id, path } = await syncedNote(synced, 'Plan', 'Draft.')
    const text = (await repoFiles(synced))[path]!
    const after = await push(synced, {
      [path]: null,
      '計画/来週の 計画.md': text.replace('Draft.', 'Final.'),
    })
    await deliver(synced, after)

    expect(await readNote(synced, id)).toMatchObject({
      path: '計画/来週の 計画',
      body: 'Final.',
      status: 'active',
      version: 2,
    })
    expect((await synced.sync.files()).map(row => [row.path, row.version])).toEqual([
      ['計画/来週の 計画.md', 2],
    ])
    expect(await head(synced)).toBe(after)
    expect((await synced.sync.status()).issues).toEqual([])
  })

  it('archives the note of a removed file as git-sync with the commit in the reason, and makes no commit for it', async () => {
    const synced = await seededVault()
    const { id, path } = await syncedNote(synced, 'Removed', 'Body.')
    const after = await push(synced, { [path]: null })
    await deliver(synced, after)

    expect(await readNote(synced, id)).toMatchObject({ status: 'archived' })
    expect((await synced.notes.audit({ note_id: id })).items[0]).toMatchObject({
      op: 'archive',
      actor_client: 'git-sync',
      summary: `archive v2: status archived: Git sync: ${path} was removed in commit ${after.slice(0, 7)}`,
    })
    expect(await synced.sync.files()).toEqual([])
    expect(await head(synced)).toBe(after)
  })

  it('leaves a new file without id as the user wrote it, so the user can keep editing it without a merge, and adds the frontmatter on the next Kioku change', async () => {
    const synced = await seededVault()
    const path = '日記/会議 メモ 2026-11-22.md'
    const first = await push(synced, { [path]: '今日の会議。\n' })
    await deliver(synced, first)
    const made = await readNote(synced, '日記/会議 メモ 2026-11-22')
    expect(made).toMatchObject({ version: 1, body: '今日の会議。\n' })
    expect(await head(synced)).toBe(first)
    expect((await repoFiles(synced))[path]).toBe('今日の会議。\n')

    const second = await push(synced, { [path]: '今日の会議。決定あり。\n' })
    await deliver(synced, second)
    expect(await readNote(synced, made!.id)).toMatchObject({ version: 2, body: '今日の会議。決定あり。\n' })
    expect(await head(synced)).toBe(second)
    expect((await synced.sync.status()).issues).toEqual([])

    await synced.notes.edit(agent, {
      id: made!.id,
      if_version: 2,
      ops: [
        { op: 'append', text: '\n- [decision] ship it' },
      ],
    })
    await runAlarms(synced)
    const files = await repoFiles(synced)
    expect(files[path]).toBe(await rendered(synced, made!.id))
    expect(files[path]).toContain(`id: ${made!.id}`)
  })
})

describe('catch-up runs', () => {
  it('the nightly job imports a push whose webhook was lost, then writes the notes that wait', async () => {
    const synced = await seededVault()
    const lost = await push(synced, { 'inbox/Lost webhook.md': 'Lost.' })
    await runInDurableObject(synced.sync, async (_instance, state) => {
      state.storage.sql.exec(`INSERT INTO pending (note_id, generation, force) VALUES ('01JC0000000000000000000009', 1, 0)`)
      await state.storage.deleteAlarm()
    })
    await runNightly(env, [synced.vault], new Date())
    await runAlarms(synced)

    expect(await readNote(synced, 'inbox/Lost webhook')).toMatchObject({ body: 'Lost.' })
    expect(await synced.sync.status()).toMatchObject({ synced_commit: lost, pending_outbound: 0, last_error: null })
    expect(await head(synced)).toBe(lost)
  })

  it('records the error of a failed run, retries with a growing backoff instead of throwing, and clears the error after the next run that succeeds', async () => {
    const synced = await seededVault()
    await push(synced, { 'inbox/a.md': 'A.' })
    await fakeGitHub().setInstalled(repoOwner, synced.repo, false)
    await synced.sync.run()
    const delays: number[] = []
    for (let run = 0; run < 3; run++) {
      const start = Date.now()
      expect(await runDurableObjectAlarm(synced.sync)).toBe(true)
      expect((await synced.sync.status()).last_error).toContain('404')
      delays.push(await runInDurableObject(synced.sync, (_instance, state) => state.storage.getAlarm()) as number - start)
    }
    expect(delays[0]).toBeGreaterThanOrEqual(10_000)
    expect(delays[1]).toBeGreaterThanOrEqual(20_000)
    expect(delays[2]).toBeGreaterThanOrEqual(40_000)
    expect(delays[2]).toBeLessThan(45_000)

    await fakeGitHub().setInstalled(repoOwner, synced.repo, true)
    await synced.sync.run()
    await runAlarms(synced)
    expect(await synced.sync.status()).toMatchObject({
      last_error: null,
      last_run_at: expect.any(String),
    })
    expect(await readNote(synced, 'inbox/a')).toMatchObject({ body: 'A.' })
  })
})

describe('sync routes for the dashboard', () => {
  async function owner() {
    const cookie = (await sessionCookie(parseSignInConfig(env), { githubId: syncOwnerId, login: 'owner' })).split(';')[0]!
    const browser = new Browser(callWorker)
    browser.cookies.set(cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1))
    const { csrfToken } = await (await browser.fetch(`${origin}/api/v1/session`)).json<{ csrfToken: string }>()
    return (path: string, method: string, csrf = csrfToken) => browser.fetch(`${origin}/api/v1/vaults/personal/sync${path}`, {
      method,
      headers: { 'Origin': origin, 'X-Kioku-CSRF': csrf },
    })
  }

  it('pOST /sync/run answers 202 with the status and runs inbound then outbound; DELETE /sync/issues answers 204 and clears the issues', async () => {
    const synced = await seededVault({ vault: 'personal' })
    const call = await owner()
    await push(synced, { 'bad:name.md': 'x', 'inbox/Run now.md': 'Now.' })
    const run = await call('/run', 'POST')
    expect(run.status).toBe(202)
    expect(await run.json()).toMatchObject({
      enabled: true,
      remote: { owner: repoOwner, repo: synced.repo, branch: 'main' },
      pending_outbound: 0,
    })
    await runAlarms(synced)
    expect(await readNote(synced, 'inbox/Run now')).toMatchObject({ body: 'Now.' })
    expect((await synced.sync.status()).issues.map(issue => issue.path)).toEqual(['bad:name.md'])

    expect((await call('/issues', 'DELETE', 'wrong')).status).toBe(403)
    expect((await call('/issues', 'DELETE')).status).toBe(204)
    expect((await synced.sync.status()).issues).toEqual([])

    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    const off = await call('/run', 'POST')
    expect(off.status).toBe(409)
    expect(await off.json()).toMatchObject({
      error: 'conflict',
      message: expect.stringContaining('Git sync is off'),
    })
  })
})
