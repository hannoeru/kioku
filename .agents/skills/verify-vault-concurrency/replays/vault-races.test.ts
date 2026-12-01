import type { VaultDurableObject } from '../src/vault'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { parseCollectionFile } from '../src/vault/import'
import { actor, created, note, openVault } from './fixtures/vault'

describe('vault race replays', () => {
  it('breaks CollectionFolderHoldsOnlyCollectionNotes: an agent write lands in a new collection folder, and a file takes the note over', async () => {
    const vault = openVault()
    const out = await runInDurableObject(vault, async (instance: VaultDurableObject) => {
      const pending = instance.write(actor, note('Agent plan', 'agent text', { path: 'plans/x' }))
      const put = instance.putCollection({ name: 'plans', admin: true })
      const written = await pending
      return { put, written }
    })
    expect(out.put.status).toBe('ok')
    expect(out.written).toMatchObject({ status: 'created', path: 'plans/x' })
    const read = await vault.read(actor, {
      refs: ['plans/x'],
    })
    expect(read.notes[0]).toMatchObject({
      read_only: { collection: 'plans' },
      source: { client: 'test' },
    })
    const up = await vault.uploadCollectionFiles(actor, {
      name: 'plans',
      files: [
        { path: 'x.md', content: '# Public plan\n\nfile text\n' },
      ],
    })
    expect(up![0]).toMatchObject({ status: 'updated', id: (out.written as { id: string }).id })
  })

  it('breaks CollectionFolderHoldsOnlyCollectionNotes: an edit of body and path moves an agent note into a new collection folder', async () => {
    const vault = openVault()
    const a = await created(vault, note('Agent plan', 'agent text', { path: 'fact/a' }))
    const out = await runInDurableObject(vault, async (instance: VaultDurableObject) => {
      const pending = instance.edit(actor, {
        id: a.id,
        if_version: 1,
        ops: [
          { op: 'append', text: 'more' },
          { op: 'set_frontmatter', path: 'plans/a' },
        ],
      })
      const put = instance.putCollection({ name: 'plans', admin: true })
      return { put, edited: await pending }
    })
    expect(out.put.status).toBe('ok')
    expect(out.edited).toMatchObject({ status: 'updated', path: 'plans/a' })
  })

  it('breaks DeleteTombstonesEveryVersion: two edits in the hash window of a hard delete leave one version without a tombstone', async () => {
    const vault = openVault()
    const a = await created(vault, note('T', 'v1'))
    const result = await runInDurableObject(vault, async (instance: VaultDurableObject) => {
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, data) => {
        await gate
        return digest(algorithm, data)
      })
      const del = instance.forget(actor, {
        ids: [a.id],
        mode: 'delete',
        reason: 'gone',
      })
      spy.mockRestore()
      const e1 = await instance.edit(actor, {
        id: a.id,
        if_version: 1,
        ops: [
          { op: 'append', text: 'v2' },
        ],
      })
      const e2 = await instance.edit(actor, {
        id: a.id,
        if_version: 2,
        ops: [
          { op: 'append', text: 'v3' },
        ],
      })
      const bodies = [1, 2, 3].map(v => instance.version(a.id, v)!.body)
      release()
      return {
        bodies,
        e1: e1.status,
        e2: e2.status,
        del: (await del).results,
      }
    })
    expect(result).toMatchObject({
      e1: 'updated',
      e2: 'updated',
      del: [
        { id: a.id, result: 'deleted' },
      ],
    })
    const [b1, b2, b3] = result.bodies
    expect((await vault.write(actor, note('T', b1!))).status).toBe('tombstoned')
    expect((await vault.write(actor, note('T', b3!))).status).toBe('tombstoned')
    expect((await vault.write(actor, note('T', b2!))).status).toBe('created')
  })

  it('breaks TombstoneStopsContent: a collection sync commits content that a hard delete tombstoned in its commit hash window', async () => {
    const vault = openVault()
    const file = '---\ntitle: Leak\n---\nleaked text\n'
    const parsed = parseCollectionFile('x.md', file)
    const agent = await created(vault, note(parsed.title, parsed.body))
    await vault.putCollection({ name: 'plans', admin: true })
    const first = await vault.uploadCollectionFiles(actor, {
      name: 'plans',
      files: [
        { path: 'x.md', content: '# First\n\nfirst\n' },
      ],
    })
    expect(first![0]!.status).toBe('created')
    const result = await runInDurableObject(vault, async (instance: VaultDurableObject) => {
      const digest = crypto.subtle.digest.bind(crypto.subtle)
      let calls = 0
      let release!: () => void
      let reached!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const atGate = new Promise<void>((resolve) => {
        reached = resolve
      })
      const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
        calls += 1
        if (calls === 3) {
          reached()
          await gate
        }
        return digest(algorithm, data)
      })
      const upload = instance.uploadCollectionFiles(actor, {
        name: 'plans',
        files: [
          { path: 'x.md', content: file },
        ],
      })
      await atGate
      const deleted = await instance.forget(actor, {
        ids: [agent.id],
        mode: 'delete',
        reason: 'gone',
      })
      release()
      const uploaded = await upload
      spy.mockRestore()
      return { deleted: deleted.results, uploaded }
    })
    expect(result.deleted).toEqual([
      { id: agent.id, result: 'deleted' },
    ])
    expect(result.uploaded![0]).toMatchObject({ status: 'updated' })
    expect((await vault.write(actor, note(parsed.title, parsed.body))).status).toBe('tombstoned')
    const read = await vault.read(actor, {
      refs: ['plans/x'],
    })
    expect(read.notes[0]).toMatchObject({ title: 'Leak', status: 'active' })
  })
})
