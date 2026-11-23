import type { VaultDurableObject } from '../src/vault'
import type { SyncedVault } from './fixtures/sync'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { parseNoteFile } from '../src/markdown/note'
import { runNightly } from '../src/ops/nightly'
import { repoFiles, repoOwner, runAlarms, syncedVault } from './fixtures/sync'
import { actor, created, note } from './fixtures/vault'
import { fakeGitHub } from './github'

async function seededVault(): Promise<SyncedVault> {
  const synced = await syncedVault()
  expect((await synced.sync.seed()).status).toBe('seeded')
  return synced
}

async function dropNotifies(synced: SyncedVault): Promise<() => Promise<void>> {
  return runInDurableObject(synced.notes, (instance: VaultDurableObject) => {
    const namespace = (instance as unknown as { env: Env }).env.GIT_SYNC
    const spy = vi.spyOn(namespace, 'getByName').mockImplementation(() => ({
      enqueue: async () => {
        throw new Error('GitSync is unreachable')
      },
    }) as never)
    return async () => runInDurableObject(synced.notes, () => spy.mockRestore())
  })
}

async function refUpdates(): Promise<number> {
  return (await fakeGitHub().stats()).requests.filter(line => line.startsWith('PATCH ') && line.includes('/git/refs/heads/')).length
}

async function syncedNote(synced: SyncedVault, title: string, path: string) {
  const made = await created(synced.notes, note(title, `${title} body.`, { path }))
  await runAlarms(synced)
  expect(await repoFiles(synced)).toHaveProperty([`${path}.md`])
  return made
}

describe('outbound catch-up', () => {
  it('the nightly run writes a new note, an edit and a move whose notify was dropped', async () => {
    const synced = await seededVault()
    const edited = await syncedNote(synced, 'Edited', 'inbox/edited')
    const moved = await syncedNote(synced, 'Moved', 'inbox/moved')
    const restore = await dropNotifies(synced)
    const fresh = await created(synced.notes, note('Fresh', 'Fresh body.', { path: 'inbox/fresh' }))
    await synced.notes.edit(actor, {
      id: edited.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
      ],
    })
    await synced.notes.edit(actor, {
      id: moved.id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', path: 'done/moved' },
      ],
    })
    await restore()
    expect((await synced.sync.status()).pending_outbound).toBe(0)

    const warn = vi.spyOn(console, 'warn')
    await runNightly(env, [synced.vault], new Date())
    await runAlarms(synced)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('git sync catch-up found notes'), { vault: synced.vault, enqueued: 3 })

    const files = await repoFiles(synced)
    expect(parseNoteFile(files['inbox/fresh.md']!)).toMatchObject({ id: fresh.id, version: 1 })
    expect(parseNoteFile(files['inbox/edited.md']!)).toMatchObject({ id: edited.id, version: 2, body: 'Edited body.\nMore.' })
    expect(parseNoteFile(files['done/moved.md']!)).toMatchObject({ id: moved.id, version: 2 })
    expect(files).not.toHaveProperty(['inbox/moved.md'])
    expect(await synced.sync.status()).toMatchObject({ pending_outbound: 0, last_error: null, synced_commit: await fakeGitHub().head(repoOwner, synced.repo) })
  })

  it('a sync run removes the file of an archived or hard-deleted note whose notify was dropped', async () => {
    const synced = await seededVault()
    const archived = await syncedNote(synced, 'Archived', 'inbox/archived')
    const deleted = await syncedNote(synced, 'Deleted', 'inbox/deleted')
    const kept = await syncedNote(synced, 'Kept', 'inbox/kept')
    const restore = await dropNotifies(synced)
    await synced.notes.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'test',
    })
    await synced.notes.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'test',
    })
    await restore()

    await synced.sync.run()
    await runAlarms(synced)

    expect(Object.keys(await repoFiles(synced)).filter(path => path.endsWith('.md'))).toEqual(['inbox/kept.md'])
    expect((await synced.sync.files()).map(row => row.note_id)).toEqual([kept.id])
  })

  it('skips the delete of a file that Git no longer has, clears its row and still commits the other changes', async () => {
    const synced = await seededVault()
    const kept = await syncedNote(synced, 'Kept', 'inbox/kept')
    const restore = await dropNotifies(synced)
    const ghost = await created(synced.notes, note('Ghost', 'Ghost body.', { path: 'inbox/ghost' }))
    await synced.notes.forget(actor, {
      ids: [ghost.id],
      mode: 'archive',
      reason: 'test',
    })
    await synced.notes.edit(actor, {
      id: kept.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
      ],
    })
    await restore()
    await runInDurableObject(synced.sync, (_instance, state) => {
      state.storage.sql.exec('INSERT INTO files (path, note_id, version, blob_sha) VALUES (?, ?, 1, ?)', 'inbox/ghost.md', ghost.id, '0'.repeat(40))
    })
    const warn = vi.spyOn(console, 'warn')

    await synced.sync.run()
    await runAlarms(synced)

    expect(warn).toHaveBeenCalledWith('git sync skipped deletes of files that Git does not have', {
      vault: synced.vault,
      paths: ['inbox/ghost.md'],
    })
    expect(parseNoteFile((await repoFiles(synced))['inbox/kept.md']!)).toMatchObject({ id: kept.id, version: 2 })
    expect((await synced.sync.files()).map(row => row.note_id)).toEqual([kept.id])
    expect(await synced.sync.status()).toMatchObject({ pending_outbound: 0, last_error: null, synced_commit: await fakeGitHub().head(repoOwner, synced.repo) })
  })

  it('clears the row of a file that Git no longer has without a commit when nothing else changed', async () => {
    const synced = await seededVault()
    const restore = await dropNotifies(synced)
    const ghost = await created(synced.notes, note('Ghost', 'Ghost body.', { path: 'inbox/ghost' }))
    await synced.notes.forget(actor, {
      ids: [ghost.id],
      mode: 'archive',
      reason: 'test',
    })
    await restore()
    await runInDurableObject(synced.sync, (_instance, state) => {
      state.storage.sql.exec('INSERT INTO files (path, note_id, version, blob_sha) VALUES (?, ?, 1, ?)', 'inbox/ghost.md', ghost.id, '0'.repeat(40))
    })
    const updates = await refUpdates()

    await synced.sync.run()
    await runAlarms(synced)

    expect(await refUpdates()).toBe(updates)
    expect(await synced.sync.files()).toEqual([])
    expect(await synced.sync.status()).toMatchObject({ pending_outbound: 0, last_error: null })
  })

  it('enqueues nothing and makes no commit for a vault that Git already has', async () => {
    const synced = await seededVault()
    await syncedNote(synced, 'One', 'inbox/one')
    await syncedNote(synced, 'Two', 'inbox/two')
    const updates = await refUpdates()
    const warn = vi.spyOn(console, 'warn')

    await synced.sync.run()
    await runAlarms(synced)

    expect(await refUpdates()).toBe(updates)
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('git sync catch-up'), expect.anything())
    expect((await synced.sync.status()).pending_outbound).toBe(0)
  })

  it('compares one page of notes in each alarm run, so a large vault takes several bounded runs', async () => {
    const synced = await seededVault()
    const count = 501
    await runInDurableObject(synced.notes, (_instance, state) => {
      const now = new Date().toISOString()
      for (let index = 0; index < count; index++) {
        state.storage.sql.exec(
          `INSERT INTO notes (id, path, title, type, status, body, version, content_hash, created_at, updated_at) VALUES (?, ?, ?, 'fact', 'active', 'Body.', 1, ?, ?, ?)`,
          `01JC${String(index).padStart(22, '0')}`,
          `bulk/n${index}`,
          `Bulk ${index}`,
          `hash-${index}`,
          now,
          now,
        )
      }
    })

    await synced.sync.run()
    expect(await runDurableObjectAlarm(synced.sync)).toBe(true)
    expect((await synced.sync.status()).pending_outbound).toBe(500 - 100)
    await runAlarms(synced)

    const files = await repoFiles(synced)
    expect(Object.keys(files).filter(path => path.startsWith('bulk/'))).toHaveLength(count)
    expect((await synced.sync.status()).pending_outbound).toBe(0)
  })
})
