import type { IndexerDeps, IndexJob } from '../src/indexer/consumer'
import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { handleIndexBatch, indexerDeps } from '../src/indexer/consumer'
import { mirrorKey } from '../src/indexer/mirror'
import { parseNoteFile } from '../src/markdown/note'
import { vectorId } from '../src/semantic/vectors'
import { patConnection, text, tool } from './fixtures/mcp'
import { api, dashboard } from './fixtures/session'
import { deliver, push, repoFiles, repoOwner, runAlarms, syncedVault } from './fixtures/sync'
import { actor, created, holdJobs, note, openVault, rejection, testVaultName } from './fixtures/vault'
import { fakeGitHub } from './github'

async function drain(jobs: IndexJob[], deps: IndexerDeps = indexerDeps(env)) {
  const batch = createMessageBatch('kioku-index', jobs.splice(0).map((body, i) => ({
    id: `m${i}`,
    timestamp: new Date(),
    attempts: 1,
    body,
  })))
  await handleIndexBatch(batch, deps)
  return getQueueResult(batch, createExecutionContext())
}

async function archived(vault = openVault(), title = 'Archived plan') {
  const made = await created(vault, note(title, 'Ship the vault first.'))
  await vault.forget(actor, {
    ids: [made.id],
    mode: 'archive',
    reason: 'old plan',
  })
  return { vault, id: made.id, path: made.path }
}

function auditOps(vault: ReturnType<typeof openVault>, id: string) {
  return runInDurableObject(vault, (_instance, state) => state.storage.sql.exec<{ op: string, summary: string }>(
    'SELECT op, summary FROM audit WHERE note_id = ? ORDER BY id',
    id,
  ).toArray())
}

describe('vault unarchive', () => {
  it('makes an archived note active again as a new version, with an audit row and an upsert job that brings back its vectors and mirror', async () => {
    const name = testVaultName()
    const vault = openVault(name)
    const jobs = await holdJobs(vault)
    const made = await created(vault, note('Unarchive me', 'The vault keeps notes in SQLite.', { path: 'plans/unarchive-me' }))
    await drain(jobs)
    await vault.forget(actor, {
      ids: [made.id],
      mode: 'archive',
      reason: 'old',
    })
    await drain(jobs)
    expect(await env.VECTORIZE.getByIds([
      vectorId(name, made.id, 0),
    ])).toEqual([])

    const result = await vault.unarchive(actor, { id: made.id, if_version: 2 })

    expect(result).toEqual({
      status: 'unarchived',
      id: made.id,
      version: 3,
      path: 'plans/unarchive-me',
    })
    expect(jobs).toEqual([
      {
        vault: name,
        noteId: made.id,
        version: 3,
        op: 'upsert',
      },
    ])
    expect((await vault.read(actor, {
      refs: [made.id],
    })).notes[0]).toMatchObject({ status: 'active', version: 3 })
    expect((await auditOps(vault, made.id)).at(-1)).toEqual({ op: 'unarchive', summary: 'unarchive v3: status active' })

    await drain(jobs)
    expect((await env.VECTORIZE.getByIds([
      vectorId(name, made.id, 0),
    ])).map(vector => vector.metadata)).toEqual([
      expect.objectContaining({ note_id: made.id, status: 'active', version: 3 }),
    ])
    const mirror = await env.MIRROR.get(mirrorKey(name, 'plans/unarchive-me'))
    expect(parseNoteFile(await mirror!.text())).toMatchObject({ status: 'active', version: 3 })
  })

  it('keeps the reason in the audit summary when the caller gives one', async () => {
    const { vault, id } = await archived()
    await vault.unarchive(actor, { id, if_version: 2, reason: 'the user still needs it' })
    expect((await auditOps(vault, id)).at(-1)).toEqual({ op: 'unarchive', summary: 'unarchive v3: status active: the user still needs it' })
  })

  it('returns conflict with the current note for a stale if_version, and changes nothing', async () => {
    const { vault, id } = await archived()
    const result = await vault.unarchive(actor, { id, if_version: 1 })
    expect(result).toMatchObject({
      status: 'conflict',
      current: { id, version: 2, status: 'archived' },
    })
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ status: 'archived', version: 2 })
  })

  it('refuses an active note, a superseded note (naming the newer note) and a hard-deleted note', async () => {
    const vault = openVault()
    const active = await created(vault, note('Active', 'Still here.'))
    expect(await rejection(vault.unarchive(actor, { id: active.id, if_version: 1 }))).toContain(`note ${active.id} is active, not archived`)

    const old = await created(vault, note('Old store', 'KV.'))
    const replacement = await vault.write(actor, {
      ...note('New store', 'Durable Objects.'),
      supersedes: old.id,
    })
    const newer = replacement.status === 'created' && replacement.id
    expect(await rejection(vault.unarchive(actor, { id: old.id, if_version: 2 }))).toContain(`Restore the newer note ${newer} instead`)
    await vault.forget(actor, {
      ids: [old.id],
      mode: 'archive',
      reason: 'cleanup',
    })
    expect(await rejection(vault.unarchive(actor, { id: old.id, if_version: 3 }))).toContain(`was superseded by note ${newer}`)

    const gone = await created(vault, note('Gone', 'Deleted.'))
    await vault.forget(actor, {
      ids: [gone.id],
      mode: 'delete',
      reason: 'wrong',
    })
    expect(await rejection(vault.unarchive(actor, { id: gone.id, if_version: 1 }))).toContain('A hard-deleted note cannot be un-archived')
  })

  it('keeps the note at its own path, because a new note that wants the same path gets a free one', async () => {
    const { vault, id, path } = await archived(openVault(), 'Same path')
    const later = await created(vault, note('Same path', 'A newer note with the same title.', { path }))
    expect(later.path).not.toBe(path)

    const result = await vault.unarchive(actor, { id, if_version: 2 })
    expect(result).toMatchObject({ status: 'unarchived', path })
  })
})

describe('unarchive over Git sync', () => {
  it('writes the file of the un-archived note back to the repository', async () => {
    const synced = await syncedVault()
    expect((await synced.sync.seed()).status).toBe('seeded')
    const made = await created(synced.notes, note('Comes back', 'Body.', { path: 'inbox/comes back' }))
    await runAlarms(synced)
    await synced.notes.forget(actor, {
      ids: [made.id],
      mode: 'archive',
      reason: 'test',
    })
    await runAlarms(synced)
    expect(await repoFiles(synced)).not.toHaveProperty(['inbox/comes back.md'])

    await synced.notes.unarchive(actor, { id: made.id, if_version: 2 })
    await runAlarms(synced)

    const file = (await repoFiles(synced))['inbox/comes back.md']
    expect(parseNoteFile(file!)).toMatchObject({ id: made.id, status: 'active', version: 3 })
    expect(await synced.sync.files()).toEqual([
      expect.objectContaining({ note_id: made.id, path: 'inbox/comes back.md', version: 3 }),
    ])
    expect(await fakeGitHub().head(repoOwner, synced.repo)).toBe((await synced.sync.status()).synced_commit)
  })
})

describe('unarchive over REST', () => {
  it('answers 200 with the new version, 409 for a note that is not archived, and 404 for a missing note', async () => {
    const session = await dashboard()
    const { id } = await archived(openVault('personal'), `REST ${crypto.randomUUID().slice(0, 8)}`)
    const path = `/vaults/personal/notes/${id}/unarchive`

    const done = await api(session, path, {
      method: 'POST',
      body: { if_version: 2 },
    })
    expect(done.status).toBe(200)
    expect(await done.json()).toMatchObject({ status: 'unarchived', id, version: 3 })
    const audit = await (await api(session, `/vaults/personal/audit?note_id=${id}`)).json<{ items: { op: string, actor_client: string }[] }>()
    expect(audit.items[0]).toMatchObject({ op: 'unarchive', actor_client: 'dashboard' })

    const again = await api(session, path, {
      method: 'POST',
      body: { if_version: 3 },
    })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({
      error: 'conflict',
      message: expect.stringContaining('not archived'),
    })

    const missing = await api(session, '/vaults/personal/notes/01J00000000000000000000000/unarchive', {
      method: 'POST',
      body: { if_version: 1 },
    })
    expect(missing.status).toBe(404)
    expect((await api(session, path, { method: 'POST', body: {} })).status).toBe(400)
  })
})

describe('memory_forget mode unarchive', () => {
  it('makes archived notes active with memory:write and no confirm, and reports each note that cannot come back', async () => {
    const connection = await patConnection(['memory:write'])
    const stub = openVault(connection.vaults[0])
    const { id } = await archived(stub)
    const active = await created(stub, note('Still active', 'x'))

    const result = await tool(connection, 'memory_forget', {
      ids: [id, active.id, '01J00000000000000000000000'],
      mode: 'unarchive',
      reason: 'the user wants it back',
    })

    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({
      status: 'done',
      mode: 'unarchive',
      results: [
        {
          id,
          result: 'unarchived',
          path: expect.any(String),
        },
        {
          id: active.id,
          result: 'refused',
          message: expect.stringContaining('not archived'),
        },
        { id: '01J00000000000000000000000', result: 'not_found' },
      ],
    })
    expect((await stub.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ status: 'active', version: 3 })
  })

  it('needs the memory:write scope', async () => {
    const owner = await patConnection(['memory:write'])
    const { id } = await archived(openVault(owner.vaults[0]))
    const reader = await patConnection(['memory:read'], owner.vaults)
    const result = await tool(reader, 'memory_forget', {
      ids: [id],
      mode: 'unarchive',
      reason: 'back',
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('needs the memory:write scope')
  })
})

describe('a file that comes back in Git', () => {
  async function syncedNoteFile(title = 'Gone', path = 'inbox/gone') {
    const synced = await syncedVault()
    expect((await synced.sync.seed()).status).toBe('seeded')
    const made = await created(synced.notes, note(title, 'Body.', { path }))
    await runAlarms(synced)
    const file = (await repoFiles(synced))[`${path}.md`]!
    return {
      synced,
      id: made.id,
      file,
      path: `${path}.md`,
    }
  }

  async function current(synced: Awaited<ReturnType<typeof syncedNoteFile>>['synced'], id: string) {
    return (await synced.notes.read(actor, {
      refs: [id],
      include_links: false,
    })).notes[0]!
  }

  async function lastSummary(synced: Awaited<ReturnType<typeof syncedNoteFile>>['synced'], id: string) {
    return (await auditOps(synced.notes, id)).at(-1)
  }

  it('un-archives the note when the user reverts the removal that archived it, with no conflict copy and no commit back', async () => {
    const { synced, id, file, path } = await syncedNoteFile()
    await deliver(synced, await push(synced, { [path]: null }))
    expect(await current(synced, id)).toMatchObject({ status: 'archived', version: 2 })

    const revert = await push(synced, { [path]: file })
    await deliver(synced, revert)
    await runAlarms(synced)

    expect(await current(synced, id)).toMatchObject({ status: 'active', version: 3, body: 'Body.' })
    expect(await lastSummary(synced, id)).toEqual({ op: 'sync', summary: 'sync v3: un-archived: the file came back in Git after Git sync archived the note in v2; changed status' })
    expect(Object.keys(await repoFiles(synced)).filter(name => name.endsWith('.md'))).toEqual([path])
    expect(await fakeGitHub().head(repoOwner, synced.repo)).toBe(revert)
    expect(await synced.sync.files()).toEqual([
      expect.objectContaining({ note_id: id, path, version: 3 }),
    ])
    expect((await synced.sync.status()).issues).toEqual([])
  })

  it('un-archives the note for a new file without id at its path, with the new content', async () => {
    const { synced, id, path } = await syncedNoteFile()
    await deliver(synced, await push(synced, { [path]: null }))

    await deliver(synced, await push(synced, { [path]: 'Written again in Obsidian.\n' }))

    expect(await current(synced, id)).toMatchObject({ status: 'active', version: 3, body: 'Written again in Obsidian.\n' })
    expect((await synced.sync.status()).issues).toEqual([])
  })

  it('keeps a conflict copy when the note changed in Kioku after Git sync archived it', async () => {
    const { synced, id, file, path } = await syncedNoteFile()
    await deliver(synced, await push(synced, { [path]: null }))
    await synced.notes.edit(actor, {
      id,
      if_version: 2,
      ops: [
        { op: 'append', text: 'Kioku line.' },
      ],
    })

    await deliver(synced, await push(synced, { [path]: file }))
    await runAlarms(synced)

    expect(await current(synced, id)).toMatchObject({ status: 'archived', version: 3 })
    expect((await synced.sync.status()).issues.map(issue => issue.reason)).toEqual(['conflict'])
    expect(Object.keys(await repoFiles(synced)).filter(name => name.includes('.conflict-'))).toHaveLength(1)
  })

  it('applies the file as the user\'s intent when the note was archived in Kioku, and says so in the audit', async () => {
    const { synced, id, file, path } = await syncedNoteFile()
    await synced.notes.forget(actor, {
      ids: [id],
      mode: 'archive',
      reason: 'agent cleanup',
    })
    await synced.notes.edit(actor, {
      id,
      if_version: 2,
      ops: [
        { op: 'append', text: 'Kioku line.' },
      ],
    })
    await runAlarms(synced)
    expect(await repoFiles(synced)).not.toHaveProperty([path])

    await deliver(synced, await push(synced, { [path]: file }))
    await runAlarms(synced)

    expect(await current(synced, id)).toMatchObject({ status: 'active', version: 4, body: 'Body.' })
    expect(await lastSummary(synced, id)).toEqual({
      op: 'sync',
      summary: 'sync v4: un-archived: the file came back in Git after Claude archived the note in Kioku in v2; applied as the user\'s intent, with no version check; changed status,body',
    })
    expect((await synced.sync.status()).issues).toEqual([])
    expect(Object.keys(await repoFiles(synced)).filter(name => name.endsWith('.md'))).toEqual([path])
  })

  it('keeps today\'s rules for a superseded note (conflict copy) and a hard-deleted note (tombstoned)', async () => {
    const { synced, id, file, path } = await syncedNoteFile('Old store', 'inbox/old-store')
    await synced.notes.write(actor, {
      ...note('New store', 'Newer.'),
      supersedes: id,
    })
    await runAlarms(synced)
    await deliver(synced, await push(synced, { [path]: file }))
    await runAlarms(synced)
    expect(await current(synced, id)).toMatchObject({ status: 'superseded' })
    expect((await synced.sync.status()).issues.map(issue => issue.reason)).toEqual(['conflict'])

    const gone = await created(synced.notes, note('Deleted', 'Deleted body.', { path: 'inbox/deleted' }))
    await runAlarms(synced)
    const deletedFile = (await repoFiles(synced))['inbox/deleted.md']!
    await synced.notes.forget(actor, {
      ids: [gone.id],
      mode: 'delete',
      reason: 'wrong',
    })
    await runAlarms(synced)
    await deliver(synced, await push(synced, { 'inbox/deleted.md': deletedFile }))
    expect((await synced.sync.status()).issues.find(issue => issue.path === 'inbox/deleted.md')).toMatchObject({ reason: 'tombstoned' })
    expect((await synced.notes.read(actor, {
      refs: [gone.id],
    })).missing).toEqual([gone.id])
  })
})
