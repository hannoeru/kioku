import type { SyncedVault } from './fixtures/sync'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { parseSignInConfig } from '../src/auth/config'
import { sessionCookie } from '../src/auth/session'
import { renderNote } from '../src/markdown/note'
import { gitBlobSha } from '../src/sync/github'
import { Browser } from './fixtures/http'
import { patConnection } from './fixtures/mcp'
import { callWorker, deliver, push, repoFiles, repoOwner, runAlarms, setEnv, signature, syncedVault, syncOwnerId } from './fixtures/sync'
import { actor as agent, created, note } from './fixtures/vault'
import { fakeGitHub } from './github'

const origin = env.PUBLIC_ORIGIN
const encoder = new TextEncoder()

async function readNote(synced: SyncedVault, ref: string) {
  return (await synced.notes.read(agent, {
    refs: [ref],
    include_links: false,
  })).notes[0]
}

async function seeded(synced: SyncedVault) {
  const result = await synced.sync.seed()
  if (result.status !== 'seeded')
    throw new Error(`expected a seed, got ${result.status}: ${result.message}`)
  return result
}

async function fileOf(synced: SyncedVault, id: string): Promise<{ path: string, text: string }> {
  const current = await readNote(synced, id)
  const path = `${current!.path}.md`
  return { path, text: (await repoFiles(synced))[path]! }
}

describe('seed', () => {
  it('writes every active note in one commit, records each file, and answers the same when asked again', async () => {
    const synced = await syncedVault()
    const first = await created(synced.notes, note('Primary store', 'Durable Objects.', { type: 'decision' }))
    const spaced = await created(synced.notes, note('会議 メモ', '今日の会議。', { path: '日記/会議 メモ' }))
    const archived = await created(synced.notes, note('Old idea', 'Gone.'))
    await synced.notes.forget(agent, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'test',
    })
    const before = await fakeGitHub().head(repoOwner, synced.repo)

    const result = await seeded(synced)
    expect(result).toMatchObject({ status: 'seeded', files: 2 })
    const head = await fakeGitHub().head(repoOwner, synced.repo)
    expect(result.commit).toBe(head)
    const files = await repoFiles(synced)
    expect(Object.keys(files).sort()).toEqual(['.gitignore', 'decision/primary-store.md', '日記/会議 メモ.md'])
    const exported = await synced.notes.exportNote(first.id)
    expect(files['decision/primary-store.md']).toBe(renderNote(exported!))
    expect(await synced.sync.files()).toEqual([
      {
        note_id: first.id,
        path: 'decision/primary-store.md',
        version: 1,
        blob_sha: await gitBlobSha(encoder.encode(files['decision/primary-store.md']!)),
      },
      {
        note_id: spaced.id,
        path: '日記/会議 メモ.md',
        version: 1,
        blob_sha: await gitBlobSha(encoder.encode(files['日記/会議 メモ.md']!)),
      },
    ])
    expect((await synced.sync.status()).synced_commit).toBe(head)
    expect(head).not.toBe(before)

    expect(await synced.sync.seed()).toEqual(result)
    expect(await fakeGitHub().head(repoOwner, synced.repo)).toBe(head)
  })

  it('makes the first commit of an empty repository', async () => {
    const synced = await syncedVault({ empty: true })
    await created(synced.notes, note('First', 'Body.'))
    const result = await seeded(synced)
    expect(result.files).toBe(1)
    expect(Object.keys(await repoFiles(synced))).toEqual(['fact/first.md'])
  })

  it('refuses a branch that holds note files and changes nothing, but ignores .gitignore, dot folders and README.md', async () => {
    const synced = await syncedVault({
      files: { 'notes/mine.md': 'hello', '.obsidian/app.json': '{}' },
    })
    await created(synced.notes, note('First', 'Body.'))
    const head = await fakeGitHub().head(repoOwner, synced.repo)
    expect(await synced.sync.seed()).toEqual({
      status: 'not_empty',
      message: expect.stringContaining('notes/mine.md'),
    })
    expect(await fakeGitHub().head(repoOwner, synced.repo)).toBe(head)
    expect((await synced.sync.status()).synced_commit).toBeNull()

    const clean = await syncedVault({
      files: {
        'README.md': '# Vault',
        '.gitignore': 'x',
        '.obsidian/app.json': '{}',
        'attachments/a.png': 'png',
      },
    })
    expect((await clean.sync.seed()).status).toBe('seeded')
  })

  it('answers disabled while sync is off and not_installed when the App is not on the repository', async () => {
    const synced = await syncedVault()
    setEnv({
      GITHUB_SYNC_REPOS: JSON.stringify({ [synced.vault]: `${repoOwner}/missing@main` }),
    })
    expect(await synced.sync.seed()).toMatchObject({
      status: 'not_installed',
      message: expect.stringContaining('owner/missing'),
    })
    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    expect(await synced.sync.seed()).toMatchObject({ status: 'disabled' })
  })
})

describe('inbound sync', () => {
  it('applies an Obsidian edit of a seeded file as a new version with audit "sync v2", and records the user\'s blob', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Primary store', 'Durable Objects.', { type: 'decision' }))
    await seeded(synced)
    const { path, text } = await fileOf(synced, id)
    const edited = text.replace('Durable Objects.', 'Durable Objects, one per vault.').replace('tags: []', 'tags: [storage]').replace('---\n\n', 'aliases: [store]\n---\n\n')
    const after = await push(synced, { [path]: edited })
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
        path,
        version: 2,
        blob_sha: await gitBlobSha(encoder.encode(edited)),
      },
    ])
    expect(await synced.sync.status()).toEqual({ synced_commit: after, issues: [] })
    expect((await repoFiles(synced))[path]).toBe(edited)
  })

  it('changes nothing when Kioku\'s own seed commit comes back (echo by blob SHA) or only ignored files change', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Echo', 'Body.'))
    const start = await fakeGitHub().head(repoOwner, synced.repo)
    await seeded(synced)
    await runInDurableObject(synced.sync, (_instance, state) => state.storage.kv.put('synced_commit', start))
    const after = await push(synced, { '.obsidian/workspace.json': '{}', 'attachments/a.png': 'png', 'README.md': 'hi' })
    await deliver(synced, after)
    expect(await readNote(synced, id)).toMatchObject({ version: 1 })
    expect(await synced.sync.status()).toEqual({ synced_commit: after, issues: [] })
  })

  it('creates a note for a new plain file and links later edits of it through the sync state, with a Japanese path with spaces', async () => {
    const synced = await syncedVault()
    await seeded(synced)
    const path = '日記/会議 メモ 2026-11-22.md'
    await deliver(synced, await push(synced, { [path]: '---\ntags: [日記]\n---\n今日の会議。\n' }))
    const made = await readNote(synced, '日記/会議 メモ 2026-11-22')
    expect(made).toMatchObject({
      title: '会議 メモ 2026-11-22',
      path: '日記/会議 メモ 2026-11-22',
      tags: ['日記'],
      body: '今日の会議。\n',
      version: 1,
      source: { sync: 'git', file: path },
    })

    await deliver(synced, await push(synced, { [path]: '---\ntags: [日記]\n---\n今日の会議。\n決定: Kioku を使う。\n' }))
    expect(await readNote(synced, made!.id)).toMatchObject({ version: 2, path: '日記/会議 メモ 2026-11-22', body: '今日の会議。\n決定: Kioku を使う。\n' })
    expect((await synced.sync.files()).map(row => [row.path, row.note_id, row.version])).toEqual([
      [path, made!.id, 2],
    ])
  })

  it('applies two pushes in order, and a late webhook for the older push does not move the vault back', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Counter', 'zero'))
    await seeded(synced)
    const { path, text } = await fileOf(synced, id)
    const one = await push(synced, {
      [path]: text.replace('zero', 'one'),
    })
    await deliver(synced, one)
    const two = await push(synced, {
      [path]: text.replace('zero', 'two'),
    })
    await deliver(synced, two)
    expect(await readNote(synced, id)).toMatchObject({ version: 3, body: 'two' })

    await deliver(synced, one)
    expect(await readNote(synced, id)).toMatchObject({ version: 3, body: 'two' })
    expect((await synced.sync.status()).synced_commit).toBe(two)
  })

  it('takes two quick pushes in one run from the branch head when their webhooks arrive in the wrong order', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Counter', 'zero'))
    await seeded(synced)
    const { path, text } = await fileOf(synced, id)
    const one = await push(synced, {
      [path]: text.replace('zero', 'one'),
    })
    const two = await push(synced, {
      [path]: text.replace('zero', 'two'),
    })
    await synced.sync.notify(two)
    await deliver(synced, one)
    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'two' })
    expect((await synced.sync.status()).synced_commit).toBe(two)
  })

  it('records a conflict and keeps the Kioku version when an agent changed the note after the last sync', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Shared', 'v1'))
    await seeded(synced)
    await synced.notes.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'agent line' },
      ],
    })
    const { path, text } = await fileOf(synced, id)
    const after = await push(synced, {
      [path]: text.replace('v1', 'obsidian line'),
    })
    await deliver(synced, after)

    expect((await readNote(synced, id))!.body).toContain('agent line')
    expect((await readNote(synced, id))!.version).toBe(2)
    expect((await synced.sync.status()).issues).toEqual([
      {
        path,
        reason: 'conflict',
        message: expect.stringContaining('now version 2'),
        commit: after,
        at: expect.any(String),
      },
    ])
    expect((await synced.sync.files())[0]).toMatchObject({ version: 1 })
  })

  it('skips a file with a secret, does not write over the note, and applies the next clean push of the file', async () => {
    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Keys', 'No keys here.'))
    await seeded(synced)
    const { path, text } = await fileOf(synced, id)
    const secret = `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`
    const leaked = await push(synced, {
      [path]: text.replace('No keys here.', `token ${secret}`),
      'inbox/leak.md': `key ${secret}`,
    })
    await deliver(synced, leaked)

    expect(await readNote(synced, id)).toMatchObject({ version: 1, body: 'No keys here.' })
    expect(await readNote(synced, 'inbox/leak')).toBeUndefined()
    const { issues } = await synced.sync.status()
    expect(issues.map(issue => [issue.path, issue.reason])).toEqual(expect.arrayContaining([
      [path, 'rejected'],
      ['inbox/leak.md', 'rejected'],
    ]))
    expect(JSON.stringify(issues)).not.toContain(secret)

    await deliver(synced, await push(synced, {
      [path]: text.replace('No keys here.', 'Rotated.'),
    }))
    expect(await readNote(synced, id)).toMatchObject({ version: 2, body: 'Rotated.' })
    expect((await synced.sync.status()).issues.map(issue => issue.path)).toEqual(['inbox/leak.md'])
  })

  it('records renames and removals as issues and leaves the note as it is, in slice 1', async () => {
    const synced = await syncedVault()
    const moved = await created(synced.notes, note('Moved', 'Body.'))
    const removed = await created(synced.notes, note('Removed', 'Body.'))
    await seeded(synced)
    const from = await fileOf(synced, moved.id)
    const gone = await fileOf(synced, removed.id)
    await deliver(synced, await push(synced, { [from.path]: null, 'archive/Moved.md': from.text, [gone.path]: null }))

    expect(await readNote(synced, moved.id)).toMatchObject({ version: 1, path: 'fact/moved', status: 'active' })
    expect(await readNote(synced, removed.id)).toMatchObject({ version: 1, status: 'active' })
    expect((await synced.sync.status()).issues.map(issue => [issue.path, issue.reason])).toEqual(expect.arrayContaining([
      ['archive/Moved.md', 'unsupported'],
      [gone.path, 'unsupported'],
    ]))
  })

  it('reads at most 20 blobs in one alarm and finishes a large push in the next alarm', async () => {
    const synced = await syncedVault()
    await seeded(synced)
    const files = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`bulk/note ${String(index).padStart(2, '0')}.md`, `Body ${index}.`]))
    const after = await push(synced, files)
    await synced.sync.notify(after)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(true)
    expect(await synced.sync.files()).toHaveLength(20)
    expect((await synced.sync.status()).synced_commit).not.toBe(after)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(true)
    expect(await synced.sync.files()).toHaveLength(25)
    expect((await synced.sync.status()).synced_commit).toBe(after)
    expect(await runDurableObjectAlarm(synced.sync)).toBe(false)
  })

  it('ignores pushes before the seed', async () => {
    const synced = await syncedVault()
    await deliver(synced, await push(synced, { 'inbox/early.md': 'Early.' }))
    expect(await readNote(synced, 'inbox/early')).toBeUndefined()
    expect(await synced.sync.status()).toEqual({ synced_commit: null, issues: [] })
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
      sender: { type: 'User' },
      ...extra,
    }
  }

  it('checks the signature, answers 202 at once, and the vault has the change after the alarm', async () => {
    const synced = await syncedVault()
    await seeded(synced)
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

  it('answers ping with 204, and ignores other branches, deleted branches, bot pushes, unknown repositories and unregistered vaults with 202', async () => {
    const synced = await syncedVault()
    const after = await push(synced, { 'a.md': 'x' })
    expect((await deliverWebhook({ zen: 'Keep it simple.' }, { event: 'ping' })).status).toBe(204)
    const ignored = [
      pushEvent(synced, after, { ref: 'refs/heads/draft' }),
      pushEvent(synced, after, { deleted: true }),
      pushEvent(synced, after, {
        sender: { type: 'Bot' },
      }),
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

  it('pOST /api/sync/seed seeds once and answers the same seed again; it answers 409 with a message while sync is off', async () => {
    const synced = await syncedVault()
    await created(synced.notes, note('Seeded', 'Body.'))
    const admin = await patConnection(['memory:read', 'memory:admin'], [synced.vault])
    const post = () => callWorker(`${origin}/api/sync/seed?vault=${synced.vault}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}` },
    })
    const first = await post()
    expect(first.status).toBe(200)
    const body = await first.json<{ commit: string }>()
    expect(body).toEqual({
      vault: synced.vault,
      status: 'seeded',
      commit: await fakeGitHub().head(repoOwner, synced.repo),
      files: 1,
    })
    const again = await post()
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual(body)

    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    const off = await post()
    expect(off.status).toBe(409)
    expect(await off.json()).toEqual({
      error: 'conflict',
      status: 'disabled',
      message: expect.stringContaining('Git sync is off'),
    })
  })

  it('gET /api/v1/vaults/:vault/sync gives the dashboard the sync state', async () => {
    const synced = await syncedVault({ vault: 'personal' })
    const cookie = (await sessionCookie(parseSignInConfig(env), { githubId: syncOwnerId, login: 'owner' })).split(';')[0]!
    const browser = new Browser(callWorker)
    browser.cookies.set(cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1))
    await created(synced.notes, note(`Status ${crypto.randomUUID()}`, 'Body.'))
    const result = await seeded(synced)
    await deliver(synced, await push(synced, { 'bad:name.md': 'x' }))
    const response = await browser.fetch(`${origin}/api/v1/vaults/personal/sync`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      enabled: true,
      remote: { owner: repoOwner, repo: synced.repo, branch: 'main' },
      synced_commit: await fakeGitHub().head(repoOwner, synced.repo),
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
    expect(result.commit).not.toBe(await fakeGitHub().head(repoOwner, synced.repo))

    setEnv({ GITHUB_SYNC_REPOS: '{}' })
    expect(await (await browser.fetch(`${origin}/api/v1/vaults/personal/sync`)).json()).toEqual({
      enabled: false,
      remote: null,
      synced_commit: null,
      issues: [],
    })
  })
})
