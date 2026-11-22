import type { MirrorNote } from '../src/markdown/note'
import type { Actor } from '../src/vault/model'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { actor, created, note, openVault, rejection } from './fixtures/vault'

const gitSync: Actor = { clientId: 'git-sync', clientName: 'Git sync', githubId: 1001 }

function token(): string {
  return `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`
}

async function auditRows(vault: ReturnType<typeof openVault>): Promise<{ op: string, summary: string }[]> {
  return runInDurableObject(vault, (_instance, state) =>
    state.storage.sql.exec<{ op: string, summary: string }>('SELECT op, summary FROM audit ORDER BY id').toArray())
}

function kiokuNote(overrides: Partial<MirrorNote>): MirrorNote {
  return {
    id: '01JDZ8K4M2QX7V3T9N6B5R1C0A',
    title: 'Imported note',
    type: 'fact',
    tags: [],
    path: 'fact/imported-note',
    topic_key: null,
    status: 'active',
    version: 1,
    supersedes: null,
    superseded_by: null,
    pinned: false,
    source: {},
    created_at: '2026-11-21T04:19:33.229Z',
    updated_at: '2026-11-21T04:19:33.229Z',
    extra_frontmatter: {},
    body: 'Body.\n',
    ...overrides,
  }
}

describe('secret scan of every note field', () => {
  it('rejects a write with a token in path, topic_key, tags, source or extra frontmatter, and stores nothing', async () => {
    for (const fields of [
      { path: `ci/${token()}` },
      { topic_key: `ci/${token()}` },
      {
        tags: [
          token(),
        ],
      },
      {
        source: { url: `https://ci.example.com/hook?t=${token()}` },
      },
      {
        extra_frontmatter: {
          deploy: token(),
        },
      },
    ]) {
      const vault = openVault()
      const result = await vault.write(actor, note('Deploy notes', 'No secret here.', fields))
      expect(result, JSON.stringify(fields)).toMatchObject({
        status: 'rejected',
        rules: ['github-pat'],
      })
      expect((await vault.list(actor, {})).items, JSON.stringify(fields)).toEqual([])
      expect(await auditRows(vault)).toEqual([
        { op: 'write_rejected', summary: 'secret scan: github-pat' },
      ])
    }
  })

  it('rejects an edit whose set_frontmatter puts a token in topic_key, path or tags, and keeps the note as it was', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Deploy notes', 'No secret here.'))
    for (const patch of [
      { topic_key: `ci/${token()}` },
      { path: `ci/${token()}` },
      {
        tags: [
          token(),
        ],
      },
    ]) {
      const result = await vault.edit(actor, {
        id,
        if_version: 1,
        ops: [
          { op: 'set_frontmatter', ...patch },
        ],
      })
      expect(result, JSON.stringify(patch)).toMatchObject({
        status: 'rejected',
        rules: ['github-pat'],
      })
    }
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({
      version: 1,
      topic_key: null,
      tags: [],
      path: 'fact/deploy-notes',
    })
  })

  it('rejects a restore of a version whose topic_key holds a token', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Deploy notes', 'No secret here.'))
    await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
      ],
    })
    const secret = `ci/${token()}`
    await runInDurableObject(vault, (_instance, state) => {
      state.storage.sql.exec(`UPDATE note_versions SET frontmatter_json = json_set(frontmatter_json, '$.topic_key', ?) WHERE note_id = ? AND version = 1`, secret, id)
    })
    expect(await vault.restore(actor, { id, version: 1, if_version: 2 })).toMatchObject({
      status: 'rejected',
      rules: ['github-pat'],
    })
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ version: 2, topic_key: null })
  })

  it('skips a Kioku import file with a token in topic_key or tags', async () => {
    for (const overrides of [
      { topic_key: `ci/${token()}` },
      {
        tags: [
          token(),
        ],
      },
    ]) {
      const vault = openVault()
      expect(await vault.importNote(actor, {
        format: 'kioku',
        note: kiokuNote(overrides),
      }), JSON.stringify(overrides)).toMatchObject({ status: 'skipped', reason: 'rejected' })
      expect((await vault.list(actor, {})).items).toEqual([])
    }
  })

  it('rejects a synced file with a token in topic_key or tags', async () => {
    for (const fields of [
      { topic_key: `ci/${token()}`, tags: [] },
      {
        topic_key: null,
        tags: [
          token(),
        ],
      },
    ]) {
      const vault = openVault()
      const result = await vault.applySyncedFile(gitSync, {
        id: null,
        base_version: null,
        tracked: false,
        path: 'inbox/Deploy notes',
        fields: {
          title: 'Deploy notes',
          type: 'note',
          pinned: false,
          ...fields,
        },
        extra_frontmatter: {},
        body: 'No secret here.',
      })
      expect(result, JSON.stringify(fields)).toMatchObject({
        status: 'rejected',
        rules: ['github-pat'],
      })
    }
  })
})

describe('secret scan of a forget or un-archive reason', () => {
  it('refuses an archive whose reason holds a token, keeps the note active and audits only the rule id', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Deploy notes', 'No secret here.'))
    const secret = token()
    expect(await rejection(vault.forget(actor, {
      ids: [id],
      mode: 'archive',
      reason: `rotated ${secret}`,
    }))).toMatch(/^invalid input: reason: .*does not store secrets/)
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ status: 'active', version: 1 })
    const rows = await auditRows(vault)
    expect(rows.at(-1)).toEqual({ op: 'archive_rejected', summary: 'secret scan: github-pat' })
    expect(JSON.stringify(rows)).not.toContain(secret.slice(4))
  })

  it('refuses a hard delete whose reason holds a token, before the note or the tombstone changes', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Deploy notes', 'No secret here.'))
    expect(await rejection(vault.forget(actor, {
      ids: [id],
      mode: 'delete',
      reason: `has ${token()}`,
    }))).toMatch(/^invalid input: reason:/)
    expect((await vault.read(actor, {
      refs: [id],
    })).notes).toHaveLength(1)
    const tombstones = await runInDurableObject(vault, (_instance, state) => state.storage.sql.exec('SELECT * FROM tombstones').toArray())
    expect(tombstones).toEqual([])
    expect((await auditRows(vault)).at(-1)).toEqual({ op: 'delete_rejected', summary: 'secret scan: github-pat' })
  })

  it('refuses an un-archive whose reason holds a token and keeps the note archived', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Deploy notes', 'No secret here.'))
    await vault.forget(actor, {
      ids: [id],
      mode: 'archive',
      reason: 'old',
    })
    expect(await rejection(vault.unarchive(actor, { id, if_version: 2, reason: `back ${token()}` }))).toMatch(/^invalid input: reason:/)
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ status: 'archived', version: 2 })
    expect((await auditRows(vault)).at(-1)).toEqual({ op: 'unarchive_rejected', summary: 'secret scan: github-pat' })
  })
})
