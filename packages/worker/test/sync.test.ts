import type { Dashboard } from './fixtures/session'
import type { SyncedVault } from './fixtures/sync'
import { runDurableObjectAlarm } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { parseSignInConfig } from '../src/auth/config'
import { sessionCookie } from '../src/auth/session'
import { renderNote } from '../src/markdown/note'
import { Browser } from './fixtures/http'
import { patConnection, text, tool } from './fixtures/mcp'
import { api } from './fixtures/session'
import { blobSha, callWorker, deliver, gitWrites, imported, push, repoFiles, repoOwner, runAlarms, setEnv, signature, syncedVault, syncOwnerId } from './fixtures/sync'
import { actor as agent, created, note, rejection } from './fixtures/vault'
import { fakeGitHub } from './github'

const origin = env.PUBLIC_ORIGIN

async function readNote(synced: SyncedVault, ref: string) {
  return (await synced.notes.read(agent, {
    refs: [ref],
    include_links: false,
  })).notes[0]
}

// A dashboard session on the test Worker with the sync secrets of `syncedVault`.
async function dashboard(): Promise<Dashboard> {
  const cookie = (await sessionCookie(parseSignInConfig(env), { githubId: syncOwnerId, login: 'owner' })).split(';')[0]!
  const browser = new Browser(callWorker)
  browser.cookies.set(cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1))
  const { csrfToken } = await (await browser.fetch(`${origin}/api/v1/session`)).json<{ csrfToken: string }>()
  return { browser, csrf: csrfToken }
}

function unique(): string {
  return crypto.randomUUID().slice(0, 8)
}

describe('first run', () => {
  it('imports every note file of the branch head, skips the files Kioku does not read, and writes nothing to Git', async () => {
    const synced = await syncedVault({
      files: {
        '.gitignore': 'x',
        'README.md': '# Vault',
        '.obsidian/app.json': '{}',
        'attachments/a.png': 'png',
        'notes/Plain note.md': '---\ntags: [inbox]\n---\nHello.\n',
        '日記/会議 メモ.md': '今日の会議。\n',
      },
    })
    const head = await fakeGitHub().head(repoOwner, synced.repo)
    await imported(synced)

    const plain = await readNote(synced, 'notes/Plain note')
    expect(plain).toMatchObject({
      title: 'Plain note',
      body: 'Hello.\n',
      tags: ['inbox'],
      version: 1,
      source: { sync: 'git', file: 'notes/Plain note.md' },
    })
    const japanese = await readNote(synced, '日記/会議 メモ')
    expect(japanese).toMatchObject({ body: '今日の会議。\n', version: 1 })
    expect(await synced.sync.files()).toEqual([
      {
        note_id: plain!.id,
        path: 'notes/Plain note.md',
        version: 1,
        blob_sha: await blobSha('---\ntags: [inbox]\n---\nHello.\n'),
      },
      {
        note_id: japanese!.id,
        path: '日記/会議 メモ.md',
        version: 1,
        blob_sha: await blobSha('今日の会議。\n'),
      },
    ])
    expect(await synced.sync.status()).toEqual({
      synced_commit: head,
      last_run_at: expect.any(String),
      last_error: null,
      issues: [],
    })
    expect(await gitWrites()).toEqual([])
    expect(await fakeGitHub().head(repoOwner, synced.repo)).toBe(head)
  })

  it('applies a Kioku file to the note with its id: the file wins over the note in Kioku', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Primary store', 'Durable Objects.', { type: 'decision' }))
    const file = renderNote((await synced.notes.exportNote(id))!).replace('Durable Objects.', 'Durable Objects, one per vault.')
    await push(synced, { 'decision/primary-store.md': file })
    await imported(synced)

    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'Durable Objects, one per vault.' })
    expect(await synced.sync.files()).toEqual([
      {
        note_id: id,
        path: 'decision/primary-store.md',
        version: 2,
        blob_sha: await blobSha(file),
      },
    ])
  })

  it('does nothing for an empty repository, and the first push imports its files', async () => {
    const synced = await syncedVault({ empty: true })
    await imported(synced)
    expect((await synced.sync.status()).synced_commit).toBeNull()
    const after = await push(synced, { 'inbox/First.md': 'First.' })
    await deliver(synced, after)
    expect(await readNote(synced, 'inbox/First')).toMatchObject({ body: 'First.' })
    expect((await synced.sync.status()).synced_commit).toBe(after)
  })

  it('start answers disabled while sync is off and not_installed when the App is not on the repository', async () => {
    const synced = await syncedVault()
    expect(await synced.sync.start()).toEqual({ status: 'started' })
    setEnv({
      GITHUB_SYNC_REPOS: JSON.stringify({ [synced.vault]: `${repoOwner}/missing@main` }),
    })
    expect(await synced.sync.start()).toMatchObject({
      status: 'not_installed',
      message: expect.stringContaining('owner/missing'),
    })
    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    expect(await synced.sync.start()).toMatchObject({ status: 'disabled' })
  })
})

describe('inbound sync', () => {
  it('applies an edit as a new version with audit "sync v2", and records the new blob', async () => {
    const synced = await syncedVault({
      files: { 'decision/Store.md': 'Durable Objects.' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'decision/Store'))!
    const edited = '---\ntags: [storage]\naliases: [store]\n---\nDurable Objects, one per vault.'
    const after = await push(synced, { 'decision/Store.md': edited })
    await deliver(synced, after)

    expect(await readNote(synced, id)).toMatchObject({
      version: 2,
      body: 'Durable Objects, one per vault.',
      tags: ['storage'],
      extra_frontmatter: {
        aliases: ['store'],
      },
    })
    expect((await synced.notes.audit({ note_id: id })).items[0]).toMatchObject({
      op: 'sync',
      actor_client: 'git-sync',
      actor_name: 'Git sync',
      summary: 'sync v2: changed tags,body,extra_frontmatter',
    })
    expect(await synced.sync.files()).toEqual([
      {
        note_id: id,
        path: 'decision/Store.md',
        version: 2,
        blob_sha: await blobSha(edited),
      },
    ])
    expect(await synced.sync.status()).toMatchObject({ synced_commit: after, last_error: null, issues: [] })
    expect(await gitWrites()).toEqual([])
  })

  it('moves the note when its file is renamed, also with a content change in the same push, with a Japanese path with spaces', async () => {
    const content = renderNoteFile('Plan')
    const synced = await syncedVault({
      files: { 'inbox/Plan.md': content },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/Plan'))!

    await deliver(synced, await push(synced, { 'inbox/Plan.md': null, '計画/来週の 計画.md': content }))
    expect(await readNote(synced, id)).toMatchObject({ path: '計画/来週の 計画', version: 2, status: 'active' })

    const kioku = renderNote((await synced.notes.exportNote(id))!)
    await deliver(synced, await push(synced, {
      '計画/来週の 計画.md': null,
      'projects/Plan.md': kioku.replace('Plan body.', 'Plan body, moved.'),
    }))
    expect(await readNote(synced, id)).toMatchObject({
      path: 'projects/Plan',
      version: 3,
      body: 'Plan body, moved.',
      status: 'active',
    })
    expect((await synced.sync.files()).map(row => [row.path, row.note_id])).toEqual([
      ['projects/Plan.md', id],
    ])
  })

  it('archives the note of a removed file as git-sync with the commit in the reason, and the file coming back un-archives it', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Old.md': 'Old idea.' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/Old'))!
    const removed = await push(synced, { 'inbox/Old.md': null })
    await deliver(synced, removed)

    expect(await readNote(synced, id)).toMatchObject({ status: 'archived', version: 2 })
    expect((await synced.notes.audit({ note_id: id })).items[0]).toMatchObject({
      op: 'archive',
      actor_client: 'git-sync',
      summary: `archive v2: status archived: Git sync: inbox/Old.md was removed in commit ${removed.slice(0, 7)}`,
    })
    expect(await synced.sync.files()).toEqual([])

    await deliver(synced, await push(synced, { 'inbox/Old.md': 'Old idea, back.' }))
    expect(await readNote(synced, id)).toMatchObject({ status: 'active', version: 3, body: 'Old idea, back.' })
    expect((await synced.notes.audit({ note_id: id })).items[0]).toMatchObject({
      op: 'sync',
      summary: 'sync v3: un-archived: the file is in Git; changed status,body',
    })
    expect(await gitWrites()).toEqual([])
  })

  it('changes nothing when only ignored files change', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Echo.md': 'Body.' },
    })
    await imported(synced)
    const after = await push(synced, { '.obsidian/workspace.json': '{}', 'attachments/a.png': 'png', 'README.md': 'hi' })
    await deliver(synced, after)
    expect(await readNote(synced, 'inbox/Echo')).toMatchObject({ version: 1 })
    expect(await synced.sync.status()).toMatchObject({ synced_commit: after, issues: [] })
  })

  it('applies two pushes in order, and a late webhook for the older push does not move the vault back', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Counter.md': 'zero' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/Counter'))!
    const one = await push(synced, { 'inbox/Counter.md': 'one' })
    await deliver(synced, one)
    const two = await push(synced, { 'inbox/Counter.md': 'two' })
    await deliver(synced, two)
    expect(await readNote(synced, id)).toMatchObject({ version: 3, body: 'two' })

    await deliver(synced, one)
    expect(await readNote(synced, id)).toMatchObject({ version: 3, body: 'two' })
    expect((await synced.sync.status()).synced_commit).toBe(two)
  })

  it('takes two quick pushes in one run from the branch head when their webhooks arrive in the wrong order', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Counter.md': 'zero' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/Counter'))!
    const one = await push(synced, { 'inbox/Counter.md': 'one' })
    const two = await push(synced, { 'inbox/Counter.md': 'two' })
    await synced.sync.notify(two)
    await deliver(synced, one)
    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'two' })
    expect((await synced.sync.status()).synced_commit).toBe(two)
  })

  it('skips a file with a secret, does not write over the note, and applies the next clean push of the file', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Keys.md': 'No keys here.' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/Keys'))!
    const secret = `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`
    await deliver(synced, await push(synced, {
      'inbox/Keys.md': `token ${secret}`,
      'inbox/leak.md': `key ${secret}`,
    }))

    expect(await readNote(synced, id)).toMatchObject({ version: 1, body: 'No keys here.' })
    expect(await readNote(synced, 'inbox/leak')).toBeUndefined()
    const { issues } = await synced.sync.status()
    expect(issues.map(issue => [issue.path, issue.reason])).toEqual(expect.arrayContaining([
      ['inbox/Keys.md', 'rejected'],
      ['inbox/leak.md', 'rejected'],
    ]))
    expect(JSON.stringify(issues)).not.toContain(secret)

    await deliver(synced, await push(synced, { 'inbox/Keys.md': 'Rotated.' }))
    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'Rotated.' })
    expect((await synced.sync.status()).issues.map(issue => issue.path)).toEqual(['inbox/leak.md'])
  })

  it('reads 22 blobs in one alarm, which keeps a run inside the 50 subrequests of one invocation, and finishes a large push in the next alarm', async () => {
    const synced = await syncedVault()
    await imported(synced)
    const files = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`bulk/note ${String(index).padStart(2, '0')}.md`, `Body ${index}.`]))
    const after = await push(synced, files)
    await synced.sync.notify(after)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(true)
    expect(await synced.sync.files()).toHaveLength(22)
    expect((await synced.sync.status()).synced_commit).not.toBe(after)
    await runDurableObjectAlarm(synced.sync)
    expect(await synced.sync.files()).toHaveLength(30)
    expect((await synced.sync.status()).synced_commit).toBe(after)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(false)
  })
})

function renderNoteFile(title: string): string {
  return `---\ntags: [plan]\n---\n${title} body.`
}

describe('notes that Git sync owns', () => {
  it('refuses memory_edit, memory_write with supersedes and memory_forget with the file in Git, and changes nothing', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Owned.md': 'From Git.' },
    })
    await imported(synced)
    const owned = (await readNote(synced, 'inbox/Owned'))!
    const connection = await patConnection(['memory:read', 'memory:write', 'memory:admin'], [synced.vault])
    const refusal = `This note comes from Git. Change it in ${repoOwner}/${synced.repo}/inbox/Owned.md.`

    const edited = await tool(connection, 'memory_edit', {
      id: owned.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
      ],
    })
    expect(edited.isError).toBe(true)
    expect(text(edited)).toContain(refusal)
    const superseded = await tool(connection, 'memory_write', {
      title: 'Replacement',
      body: 'New.',
      type: 'fact',
      supersedes: owned.id,
      on_duplicate: 'create',
    })
    expect(superseded.isError).toBe(true)
    expect(text(superseded)).toContain(refusal)
    for (const mode of ['archive', 'delete']) {
      const forgotten = await tool(connection, 'memory_forget', {
        ids: [owned.id],
        mode,
        reason: 'test',
        confirm: true,
      })
      expect(forgotten.isError).toBe(true)
      expect(text(forgotten)).toContain(refusal)
    }
    expect(await rejection(synced.notes.restore(agent, { id: owned.id, version: 1, if_version: 1 }))).toBe(refusal)

    expect(await readNote(synced, owned.id)).toMatchObject({ version: 1, status: 'active', body: 'From Git.' })
    expect(await readNote(synced, 'fact/replacement')).toBeUndefined()
    const read = await tool(connection, 'memory_read', {
      ids: [owned.id],
    })
    expect(read.isError).toBeUndefined()
    expect(text(read)).toContain('From Git.')
  })

  it('answers 409 with the file in Git to a dashboard edit of a synced note', async () => {
    const path = `inbox/Dashboard ${unique()}`
    const synced = await syncedVault({
      vault: 'personal',
      files: { [`${path}.md`]: 'From Git.' },
    })
    await imported(synced)
    const owned = (await readNote(synced, path))!
    const response = await api(await dashboard(), `/vaults/personal/notes/${owned.id}`, {
      method: 'PATCH',
      body: {
        if_version: 1,
        ops: [
          { op: 'append', text: 'More.' },
        ],
      },
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'conflict', message: `This note comes from Git. Change it in ${repoOwner}/${synced.repo}/${path}.md.` })
  })

  it('keeps a note that an agent writes in a synced vault in Kioku only, and an archived synced note is editable again', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Gone.md': 'Was in Git.' },
    })
    await imported(synced)
    const before = await repoFiles(synced)
    const mine = await created(synced.notes, note('Agent note', 'Kioku only.'))
    expect((await synced.notes.edit(agent, {
      id: mine.id,
      if_version: 1,
      ops: [
        { op: 'append', text: '\nMore.' },
      ],
    })).status).toBe('updated')
    await runAlarms(synced)
    expect(await repoFiles(synced)).toEqual(before)

    const { id } = (await readNote(synced, 'inbox/Gone'))!
    await deliver(synced, await push(synced, { 'inbox/Gone.md': null }))
    expect((await synced.notes.unarchive(agent, { id, if_version: 2 })).status).toBe('unarchived')
    expect((await synced.notes.edit(agent, {
      id,
      if_version: 3,
      ops: [
        { op: 'append', text: '\nEdited in Kioku.' },
      ],
    })).status).toBe('updated')
    expect(await gitWrites()).toEqual([])
  })

  it('makes every note editable while sync is off', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Owned.md': 'From Git.' },
    })
    await imported(synced)
    const { id } = (await readNote(synced, 'inbox/Owned'))!
    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    expect((await synced.notes.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: '\nMore.' },
      ],
    })).status).toBe('updated')
  })
})

describe('pOST /api/sync/github', () => {
  async function deliverWebhook(body: unknown, { event = 'push', secret }: { event?: string, secret?: string } = {}): Promise<Response> {
    const text = JSON.stringify(body)
    return callWorker(`${origin}/api/sync/github`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': event, 'X-Hub-Signature-256': await signature(text, secret) },
      body: text,
    })
  }

  function pushEvent(synced: SyncedVault, after: string, extra: Record<string, unknown> = {}) {
    return {
      ref: 'refs/heads/main',
      after,
      deleted: false,
      repository: { full_name: `${repoOwner}/${synced.repo}` },
      sender: { login: 'owner', type: 'User' },
      ...extra,
    }
  }

  it('checks the signature, answers 202 at once, and the vault has the change after the alarm', async () => {
    const synced = await syncedVault()
    await imported(synced)
    const after = await push(synced, { 'inbox/From webhook.md': 'Hello.' })
    const response = await deliverWebhook(pushEvent(synced, after))
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ accepted: true })
    expect(await readNote(synced, 'inbox/From webhook')).toBeUndefined()
    await runAlarms(synced)
    expect(await readNote(synced, 'inbox/From webhook')).toMatchObject({ body: 'Hello.' })
  })

  it('refuses a wrong signature with 401 and wakes nothing', async () => {
    const synced = await syncedVault()
    const after = await push(synced, { 'a.md': 'x' })
    expect((await deliverWebhook(pushEvent(synced, after), { secret: 'another-secret-of-enough-length' })).status).toBe(401)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(false)
  })

  it('imports a push by a bot, such as GitHub Actions', async () => {
    const synced = await syncedVault()
    await imported(synced)
    const after = await push(synced, { 'inbox/From a workflow.md': 'Generated.' })
    const response = await deliverWebhook(pushEvent(synced, after, {
      sender: { login: 'github-actions[bot]', type: 'Bot' },
    }))
    expect(await response.json()).toEqual({ accepted: true })
    await runAlarms(synced)
    expect(await readNote(synced, 'inbox/From a workflow')).toMatchObject({ body: 'Generated.' })
  })

  it('answers ping with 204, and ignores other branches, deleted branches, unknown repositories and unregistered vaults with 202', async () => {
    const synced = await syncedVault()
    const after = await push(synced, { 'a.md': 'x' })
    expect((await deliverWebhook({ zen: 'Keep it simple.' }, { event: 'ping' })).status).toBe(204)
    const ignored = [
      pushEvent(synced, after, { ref: 'refs/heads/draft' }),
      pushEvent(synced, after, { deleted: true }),
      pushEvent(synced, after, {
        repository: { full_name: 'someone/else' },
      }),
    ]
    for (const body of ignored) {
      const response = await deliverWebhook(body)
      expect(response.status).toBe(202)
      expect(await response.json()).toMatchObject({ accepted: false })
    }
    expect((await deliverWebhook({ action: 'created' }, { event: 'installation' })).status).toBe(202)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(false)

    setEnv({
      GITHUB_SYNC_REPOS: JSON.stringify({ unregistered: `${repoOwner}/${synced.repo}@main` }),
    })
    expect(await (await deliverWebhook(pushEvent(synced, after))).json()).toEqual({ accepted: false, ignored: 'vault unregistered is not registered' })
  })

  it('answers 404 while sync is off and 400 for a signed body that is not a push event', async () => {
    const synced = await syncedVault()
    expect((await deliverWebhook({ after: 'nope' })).status).toBe(400)
    setEnv({ GITHUB_SYNC_WEBHOOK_SECRET: '' })
    expect((await deliverWebhook(pushEvent(synced, '0'.repeat(40)))).status).toBe(404)
  })
})

describe('sync admin routes', () => {
  it('gET /api/sync gives the App and the remotes to a memory:admin token, and app null while sync is off', async () => {
    const synced = await syncedVault()
    const admin = await patConnection(['memory:read', 'memory:admin'], [synced.vault])
    const reader = await patConnection(['memory:read'], [synced.vault])
    const get = (token: string) => callWorker(`${origin}/api/sync`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const response = await get(admin.token)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      app: {
        id: 12345,
        slug: expect.any(String),
      },
      remotes: { [synced.vault]: `${repoOwner}/${synced.repo}@main` },
    })
    expect((await get(reader.token)).status).toBe(403)
    expect((await get('kioku_pat_wrong')).status).toBe(401)
    setEnv({ GITHUB_SYNC_APP_ID: '' })
    expect(await (await get(admin.token)).json()).toEqual({ app: null, remotes: {} })
  })

  it('pOST /api/sync/run starts the first run with 202, and answers 409 with a message while sync is off', async () => {
    const synced = await syncedVault({
      files: { 'inbox/Started.md': 'Body.' },
    })
    const admin = await patConnection(['memory:read', 'memory:admin'], [synced.vault])
    const reader = await patConnection(['memory:read'], [synced.vault])
    const post = (token: string) => callWorker(`${origin}/api/sync/run?vault=${synced.vault}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    expect((await post(reader.token)).status).toBe(403)
    const first = await post(admin.token)
    expect(first.status).toBe(202)
    expect(await first.json()).toEqual({ vault: synced.vault, status: 'started' })
    await runAlarms(synced)
    expect(await readNote(synced, 'inbox/Started')).toMatchObject({ body: 'Body.' })

    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    const off = await post(admin.token)
    expect(off.status).toBe(409)
    expect(await off.json()).toEqual({
      error: 'conflict',
      status: 'disabled',
      message: expect.stringContaining('Git sync is off'),
    })
  })

  it('gET /api/v1/vaults/:vault/sync gives the dashboard the sync state, POST /sync/run runs from the branch head and DELETE /sync/issues clears the issues', async () => {
    const synced = await syncedVault({ vault: 'personal' })
    const session = await dashboard()
    await imported(synced)
    await deliver(synced, await push(synced, { 'bad:name.md': 'x' }))
    const response = await api(session, '/vaults/personal/sync')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      enabled: true,
      remote: { owner: repoOwner, repo: synced.repo, branch: 'main' },
      synced_commit: await fakeGitHub().head(repoOwner, synced.repo),
      last_run_at: expect.any(String),
      last_error: null,
      issues: [
        {
          path: 'bad:name.md',
          reason: 'invalid',
          message: expect.stringContaining('not a valid note path'),
          commit: expect.any(String),
          at: expect.any(String),
        },
      ],
    })

    const path = `inbox/Run ${unique()}`
    const after = await push(synced, { [`${path}.md`]: 'Lost webhook.' })
    const run = await api(session, '/vaults/personal/sync/run', { method: 'POST' })
    expect(run.status).toBe(202)
    await runAlarms(synced)
    expect(await readNote(synced, path)).toMatchObject({ body: 'Lost webhook.' })
    expect((await synced.sync.status()).synced_commit).toBe(after)
    expect((await api(session, '/vaults/personal/sync/issues', { method: 'DELETE' })).status).toBe(204)
    expect((await synced.sync.status()).issues).toEqual([])

    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    expect(await (await api(session, '/vaults/personal/sync')).json()).toEqual({
      enabled: false,
      remote: null,
      synced_commit: null,
      last_run_at: null,
      last_error: null,
      issues: [],
    })
  })
})
