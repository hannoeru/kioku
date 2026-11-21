import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { vaultStub } from '../src/vault/stub'
import { actor, created, note, openVault, rejection, testVaultName } from './fixtures/vault'

describe('vault stub', () => {
  it('rejects a vault name outside ^[a-z][a-z0-9-]{0,31}$', () => {
    for (const name of [
      '',
      'Personal',
      '1vault',
      'a'.repeat(33),
      'my_vault',
    ])
      expect(() => vaultStub(env, name)).toThrow(/invalid vault name/)
    expect(() => vaultStub(env, 'personal')).not.toThrow()
  })
})

describe('migrations', () => {
  it('creates every table and both fts tables on a fresh vault', async () => {
    const tables = await runInDurableObject(openVault(), (_instance, state) =>
      state.storage.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).toArray().map(row => row.name))
    expect(tables).toEqual(expect.arrayContaining([
      'audit',
      'chunks',
      'links',
      'note_versions',
      'notes',
      'notes_fts',
      'notes_fts_tri',
      'observations',
      'tombstones',
    ]))
  })

  it('runs each migration one time and keeps notes when the object restarts', async () => {
    const name = testVaultName()
    const { id } = await created(openVault(name), note('Restart survivor', 'Body.'))
    await evictDurableObject(openVault(name))
    const vault = openVault(name)
    const migrations = await runInDurableObject(vault, (_instance, state) =>
      state.storage.sql.exec<{ count: number }>('SELECT count(*) AS count FROM __drizzle_migrations').one().count)
    expect(migrations).toBe(2)
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]?.title).toBe('Restart survivor')
  })
})

describe('write', () => {
  it('creates version 1 at <type>/<slug-of-title> and returns its id and path', async () => {
    const vault = openVault()
    const result = await vault.write(actor, note('Kioku uses one Durable Object per vault!', 'Body.', { type: 'decision' }))
    expect(result).toMatchObject({
      status: 'created',
      version: 1,
      path: 'decision/kioku-uses-one-durable-object-per-vault',
      duplicates: [],
    })
  })

  it('keeps Japanese letters in the default path', async () => {
    const { path } = await created(openVault(), note('東京の天気', '晴れ。'))
    expect(path).toBe('fact/東京の天気')
  })

  it('adds a short suffix when the path is taken', async () => {
    const vault = openVault()
    const first = await created(vault, note('Same slug', 'One.', { path: 'notes/same' }))
    const second = await created(vault, note('Other title', 'Two.', { path: 'notes/same' }))
    expect(first.path).toBe('notes/same')
    expect(second.path).toBe(`notes/same-${second.id.slice(-4).toLowerCase()}`)
  })

  it('rejects a body over 64 KB before anything else', async () => {
    const vault = openVault()
    expect(await rejection(vault.write(actor, note('Big', 'x'.repeat(64 * 1024 + 1))))).toMatch(/limit is 65536/)
  })

  it('rejects a title or body with a secret and audits only the rule ids', async () => {
    const vault = openVault()
    const key = `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`
    expect(await rejection(vault.write(actor, note('Deploy keys', `backup job token ${key}`)))).toMatch(/does not store secrets/)
    const rows = await runInDurableObject(vault, (_instance, state) => ({
      notes: state.storage.sql.exec('SELECT id FROM notes').toArray().length,
      audit: state.storage.sql.exec<{ op: string, summary: string }>('SELECT op, summary FROM audit').toArray(),
    }))
    expect(rows.notes).toBe(0)
    expect(rows.audit).toHaveLength(1)
    expect(rows.audit[0]!.op).toBe('write_rejected')
    expect(rows.audit[0]!.summary).toMatch(/^secret scan: [\w-]+(,[\w-]+)*$/)
    expect(rows.audit[0]!.summary).not.toContain(key.slice(4))
  })

  it('rejects invalid input with a readable message', async () => {
    const vault = openVault()
    expect(await rejection(vault.write(actor, {
      ...note('T', 'B'),
      type: 'memo' as 'note',
    }))).toMatch(/invalid input/)
    expect(await rejection(vault.write(actor, note('T', 'B', {
      tags: ['two words'],
    })))).toMatch(/no whitespace/)
    expect(await rejection(vault.write(actor, note('T', 'B', { supersede_topic: true })))).toMatch(/needs a topic_key/)
  })
})

describe('dedup before commit', () => {
  it('returns candidates and writes nothing when the same title exists in another case', async () => {
    const vault = openVault()
    const first = await created(vault, note('Primary store', 'Durable Objects.'))
    const result = await vault.write(actor, note('PRIMARY STORE', 'D1.'))
    expect(result).toEqual({
      status: 'duplicates',
      duplicates: [
        expect.objectContaining({ id: first.id, score: 1, reason: 'title' }),
      ],
    })
    expect((await vault.list(actor, {})).items).toHaveLength(1)
  })

  it('returns an active note with the same topic_key as a candidate', async () => {
    const vault = openVault()
    const first = await created(vault, note('Store choice', 'DO.', { topic_key: 'kioku/primary-store' }))
    const result = await vault.write(actor, note('Totally different words', 'D1.', { topic_key: 'kioku/primary-store' }))
    expect(result.duplicates).toEqual([
      expect.objectContaining({ id: first.id, reason: 'topic_key', score: 1 }),
    ])
    expect(result.status).toBe('duplicates')
  })

  it('returns similar titles from fts with a trigram similarity score', async () => {
    const vault = openVault()
    const first = await created(vault, note('Cloudflare Workers CPU limits', 'Ten ms.'))
    const result = await vault.write(actor, note('Cloudflare Workers CPU limit', 'Thirty seconds.'))
    expect(result.status).toBe('duplicates')
    expect(result.duplicates[0]).toMatchObject({ id: first.id, reason: 'similar_title' })
    expect(result.duplicates[0]!.score).toBeGreaterThanOrEqual(0.6)
    expect(result.duplicates[0]!.score).toBeLessThan(1)
  })

  it('does not return a note whose title shares only one word', async () => {
    const vault = openVault()
    await created(vault, note('Cloudflare Workers CPU limits', 'Ten ms.'))
    expect((await vault.write(actor, note('Cloudflare R2 lifecycle rules', 'Thirty days.'))).status).toBe('created')
  })

  it('ignores superseded and archived notes', async () => {
    const vault = openVault()
    const first = await created(vault, note('Coffee preference', 'Black.'))
    await vault.forget(actor, {
      ids: [first.id],
      mode: 'archive',
      reason: 'old',
    })
    expect((await vault.write(actor, note('Coffee preference', 'Latte.'))).status).toBe('created')
  })

  it('writes anyway with on_duplicate create and still lists the candidates', async () => {
    const vault = openVault()
    const first = await created(vault, note('Primary store', 'DO.'))
    const result = await vault.write(actor, note('Primary store', 'Again.', { on_duplicate: 'create' }))
    expect(result).toMatchObject({
      status: 'created',
      duplicates: [
        expect.objectContaining({ id: first.id }),
      ],
    })
    expect((await vault.list(actor, {})).items).toHaveLength(2)
  })
})

describe('supersession', () => {
  it('supersedes the note named by supersedes and links both ways', async () => {
    const vault = openVault()
    const old = await created(vault, note('Primary store', 'D1.', { topic_key: 'kioku/primary-store' }))
    const result = await vault.write(actor, note('Primary store', 'Durable Objects.', { supersedes: old.id }))
    expect(result).toMatchObject({
      status: 'created',
      superseded: [old.id],
      duplicates: [],
    })
    const { notes } = await vault.read(actor, {
      refs: [old.id, (result as { id: string }).id],
    })
    expect(notes[0]).toMatchObject({ status: 'superseded', superseded_by: notes[1]!.id, version: 2 })
    expect(notes[1]).toMatchObject({ status: 'active', supersedes: old.id, topic_key: 'kioku/primary-store' })
  })

  it('supersedes the active note with the topic_key when supersede_topic is true', async () => {
    const vault = openVault()
    const old = await created(vault, note('Editor', 'Vim.', { topic_key: 'me/editor' }))
    const result = await vault.write(actor, note('Editor of choice', 'Helix.', { topic_key: 'me/editor', supersede_topic: true }))
    expect(result).toMatchObject({
      status: 'created',
      superseded: [old.id],
    })
    expect((await vault.read(actor, {
      refs: [old.id],
    })).notes[0]!.status).toBe('superseded')
  })

  it('refuses to supersede a note that is not active', async () => {
    const vault = openVault()
    const old = await created(vault, note('Editor', 'Vim.'))
    await vault.forget(actor, {
      ids: [old.id],
      mode: 'archive',
      reason: 'old',
    })
    expect(await rejection(vault.write(actor, note('Editor 2', 'Helix.', { supersedes: old.id })))).toMatch(/is archived, not active/)
  })

  it('drops superseded notes from default search and shows them with a status filter', async () => {
    const vault = openVault()
    const old = await created(vault, note('Preferred database', 'Postgres everywhere.'))
    const next = await created(vault, note('Preferred database', 'SQLite in Durable Objects.', { supersedes: old.id }))
    expect((await vault.search(actor, { query: 'Preferred database' })).map(hit => hit.id)).toEqual([next.id])
    const history = await vault.search(actor, {
      query: 'Preferred database',
      filters: { status: 'superseded' },
    })
    expect(history.map(hit => [hit.id, hit.status])).toEqual([
      [old.id, 'superseded'],
    ])
  })
})

describe('tombstones', () => {
  it('blocks a write of hard-deleted content, even with other case and spacing', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Old address', '1-2-3 Shibuya\n'))
    await vault.forget(actor, {
      ids: [id],
      mode: 'delete',
      reason: 'moved',
    })
    const result = await vault.write(actor, note('  old   ADDRESS ', '1-2-3 Shibuya'))
    expect(result).toMatchObject({ status: 'tombstoned', reason: 'moved', duplicates: [] })
    expect((await vault.list(actor, {})).items).toEqual([])
    expect((await vault.write(actor, note('Old address', '4-5-6 Meguro'))).status).toBe('created')
  })
})
