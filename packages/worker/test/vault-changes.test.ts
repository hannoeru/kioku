import type { MirrorNote } from '../src/markdown/note'
import type { VaultDurableObject } from '../src/vault'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vite-plus/test'
import { extractDerived } from '../src/markdown/derived'
import { localTime } from '../src/ops/schedule'
import { actor, captureJobs, created, note, openVault, rejection } from './fixtures/vault'

const SECRET_BODY = 'The launch code is pineapple-42.'

function table<T>(vault: DurableObjectStub<VaultDurableObject>, query: string, ...params: SqlStorageValue[]): Promise<T[]> {
  return runInDurableObject(vault, (_instance, state) => state.storage.sql.exec(query, ...params).toArray() as T[])
}

describe('forget', () => {
  it('archives a note, keeps it readable and drops it from default search', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Archived plan', 'Old plan.'))
    const result = await vault.forget(actor, {
      ids: [id],
      mode: 'archive',
      reason: 'done',
    })
    expect(result.results).toEqual([
      { id, result: 'archived' },
    ])
    const archived = (await vault.read(actor, {
      refs: [id],
    })).notes[0]!
    expect([archived.status, archived.version]).toEqual(['archived', 2])
    expect((await vault.search(actor, { query: 'Archived plan' })).results).toEqual([])
    expect((await vault.forget(actor, {
      ids: [id],
      mode: 'archive',
      reason: 'again',
    })).results).toEqual([
      { id, result: 'unchanged' },
    ])
  })

  it('hard deletes the note and every derived row, and names the residual copies', async () => {
    const vault = openVault()
    const target = await created(vault, note('Target', 'Target body.'))
    const { id } = await created(vault, note('Secret plan', `${SECRET_BODY}\n- [fact] pineapple #code\n- part_of [[Target]]`))
    await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
      ],
    })
    const current = (await vault.exportNote(id))!
    await vault.applyDerived({
      noteId: id,
      version: current.version,
      ...extractDerived(current.body),
    })
    await runInDurableObject(vault, (_instance, state) => {
      state.storage.sql.exec(`INSERT INTO chunks (note_id, idx, text, hash) VALUES (?, 0, 'chunk', 'h')`, id)
    })
    const before = Date.now()

    const result = await vault.forget(actor, {
      ids: [id, '01JDZ8K4M2QX7V3T9N6B5R1C0A'],
      mode: 'delete',
      reason: 'contains a plan',
    })

    expect(result.results).toEqual([
      { id, result: 'deleted' },
      { id: '01JDZ8K4M2QX7V3T9N6B5R1C0A', result: 'not_found' },
    ])
    const days = (until: string | null) => (Date.parse(until!) - before) / 86_400_000
    expect(days(result.residual_copies.do_point_in_time_recovery_until)).toBeCloseTo(30, 1)
    const snapshotsUntil = result.residual_copies.r2_snapshots_until!
    expect(days(snapshotsUntil), 'the default retention of 30 days, then the wait for the next nightly run').toBeGreaterThanOrEqual(30)
    expect(days(snapshotsUntil)).toBeLessThanOrEqual(31)
    expect(localTime(Date.parse(snapshotsUntil), 'Asia/Tokyo').time, 'the nightly run at the default backup time').toBe('03:00')
    expect(result.residual_copies.github_backup_repository).toBeNull()
    for (const [name, column] of [
      ['notes', 'id'],
      ['note_versions', 'note_id'],
      ['observations', 'note_id'],
      ['links', 'from_id'],
      ['chunks', 'note_id'],
    ] as const)
      expect(await table(vault, `SELECT * FROM ${name} WHERE ${column} = ?`, id), name).toEqual([])
    expect((await vault.search(actor, {
      query: 'pineapple',
      filters: {
        status: ['active', 'superseded', 'archived'],
      },
    })).results).toEqual([])
    expect(await table(vault, 'SELECT reason FROM tombstones'), 'one tombstone for each of the two versions').toEqual([
      { reason: 'contains a plan' },
      { reason: 'contains a plan' },
    ])
    expect((await vault.read(actor, {
      refs: [target.id],
    })).notes[0]!.links!.incoming).toEqual([])
    await runInDurableObject(vault, (_instance, state) => {
      for (const fts of ['notes_fts', 'notes_fts_tri'])
        state.storage.sql.exec(`INSERT INTO ${fts} (${fts}, rank) VALUES ('integrity-check', 1)`)
    })
  })

  it('names the GitHub backup repository and no snapshot date when the owner keeps snapshots forever', async () => {
    const vault = openVault()
    await vault.updateBackupSettings({
      snapshot_retention_days: null,
      github: { repository: 'owner/kioku-backup', branch: 'main' },
    })
    const { id } = await created(vault, note('Plan', 'Plan body.'))

    const result = await vault.forget(actor, {
      ids: [id],
      mode: 'delete',
      reason: 'user asked',
    })

    expect(result.residual_copies).toMatchObject({
      r2_snapshots_until: null,
      github_backup_repository: 'owner/kioku-backup',
    })
  })
})

describe('audit', () => {
  it('writes one audit row per committed change with the actor and no note text', async () => {
    const vault = openVault()
    const old = await created(vault, note('Secret plan', SECRET_BODY, { topic_key: 'plans/secret' }))
    const next = await created(vault, note('Secret plan v2', `${SECRET_BODY} Updated.`, { topic_key: 'plans/secret', supersede_topic: true }))
    await vault.edit(actor, {
      id: next.id,
      if_version: 1,
      ops: [
        { op: 'find_replace', find: 'pineapple', replace: 'mango' },
        { op: 'set_frontmatter', title: 'Mango plan' },
      ],
    })
    await vault.forget(actor, {
      ids: [old.id],
      mode: 'archive',
      reason: 'old',
    })
    await vault.forget(actor, {
      ids: [next.id],
      mode: 'delete',
      reason: 'gone',
    })

    const rows = await table<{ op: string, actor_client: string, token_id: string, note_id: string, summary: string }>(vault, 'SELECT op, actor_client, token_id, note_id, summary FROM audit ORDER BY id')
    expect(rows.map(row => [row.op, row.note_id])).toEqual([
      ['create', old.id],
      ['create', next.id],
      ['supersede', old.id],
      ['edit', next.id],
      ['archive', old.id],
      ['delete', next.id],
      ['supersede_undone', old.id],
    ])
    for (const row of rows) {
      expect(row).toMatchObject({ actor_client: actor.clientId, token_id: actor.tokenId })
      for (const text of [
        'pineapple',
        'mango',
        'Mango',
        'Secret',
        'launch',
      ])
        expect(row.summary).not.toContain(text)
    }
    expect(rows[3]!.summary).toBe('edit v2: find_replace,set_frontmatter; changed body,title')
    const versions = await table<{ note_id: string, version: number }>(vault, 'SELECT note_id, version FROM note_versions ORDER BY note_id, version')
    expect(versions).toEqual([
      { note_id: old.id, version: 1 },
      { note_id: old.id, version: 2 },
      { note_id: old.id, version: 3 },
      { note_id: old.id, version: 4 },
    ])
  })
})

describe('index jobs', () => {
  it('sends one job per committed change after the commit', async () => {
    const vault = openVault()
    const { result: first, sent } = await captureJobs(vault, instance => instance.write(actor, note('Jobs', 'Body.', { topic_key: 'jobs' })))
    const id = (first as { id: string }).id
    expect(sent).toEqual([
      {
        job: {
          noteId: id,
          version: 1,
          op: 'upsert',
        },
        committedVersion: 1,
      },
    ])

    const { result: second, jobs: supersede } = await captureJobs(vault, instance => instance.write(actor, note('Jobs 2', 'Body 2.', { topic_key: 'jobs', supersede_topic: true })))
    const nextId = (second as { id: string }).id
    expect(supersede).toEqual([
      {
        noteId: nextId,
        version: 1,
        op: 'upsert',
      },
      {
        noteId: id,
        version: 2,
        op: 'upsert',
      },
    ])

    const { sent: rename } = await captureJobs(vault, instance => instance.edit(actor, {
      id: nextId,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', path: 'jobs/renamed' },
      ],
    }))
    expect(rename).toEqual([
      {
        job: {
          noteId: nextId,
          version: 2,
          op: 'upsert',
          previousPath: 'fact/jobs-2',
        },
        committedVersion: 2,
      },
    ])

    const { sent: deleted } = await captureJobs(vault, instance => instance.forget(actor, {
      ids: [nextId],
      mode: 'delete',
      reason: 'x',
    }))
    expect(deleted).toEqual([
      {
        job: {
          noteId: nextId,
          version: 3,
          op: 'delete',
          paths: ['fact/jobs-2', 'jobs/renamed'],
        },
        committedVersion: null,
      },
      {
        job: {
          noteId: id,
          version: 3,
          op: 'upsert',
        },
        committedVersion: 3,
      },
    ])
  })

  it('sends nothing when nothing is committed', async () => {
    const vault = openVault()
    await created(vault, note('Only once', 'Body.'))
    const { jobs, result } = await captureJobs(vault, instance => instance.write(actor, note('Only once', 'Again.')))
    expect(result.status).toBe('duplicates')
    expect(jobs).toEqual([])
  })

  it('keeps the commit and logs the error when the send fails', async () => {
    const vault = openVault()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = await captureJobs(vault, instance => instance.write(actor, note('Queue down', 'Body.')), true)
    expect(result.status).toBe('created')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('index job send failed'), expect.anything())
    log.mockRestore()
    expect((await vault.list(actor, {})).items.map(item => item.title)).toEqual(['Queue down'])
  })
})

describe('exportNote and applyDerived', () => {
  it('exports the current note as a MirrorNote with ISO timestamps', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Export', 'Body.', {
      tags: ['x'],
    }))
    const exported: MirrorNote = (await vault.exportNote(id))!
    expect(Object.keys(exported).sort()).toEqual([
      'body',
      'created_at',
      'extra_frontmatter',
      'id',
      'path',
      'pinned',
      'source',
      'status',
      'superseded_by',
      'supersedes',
      'tags',
      'title',
      'topic_key',
      'type',
      'updated_at',
      'version',
    ])
    expect(exported).toMatchObject({
      id,
      tags: ['x'],
      pinned: false,
      extra_frontmatter: {},
      source: { client: 'test' },
    })
    expect(new Date(exported.created_at).toISOString()).toBe(exported.created_at)
    expect(await vault.exportNote('01JDZ8K4M2QX7V3T9N6B5R1C0A')).toBeNull()
  })

  it('refuses chunks for a note ID that is not a ULID, as applyDerived does', async () => {
    const vault = openVault()
    for (const noteId of [
      'fact/some-path',
      'x'.repeat(26),
    ]) {
      expect(await rejection(vault.applyChunks({
        noteId,
        version: 1,
        chunks: [],
        vectors: {},
      })), noteId).toMatch(/^invalid input/)
      expect(await rejection(vault.applyDerived({
        noteId,
        version: 1,
        observations: [],
        links: [],
      })), noteId).toMatch(/^invalid input/)
    }
  })

  it('ignores derived data for an older version', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Derived', '- [fact] one'))
    await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: '- [fact] two' },
      ],
    })
    expect(await vault.applyDerived({
      noteId: id,
      version: 1,
      observations: [
        { category: 'fact', text: 'one', tags: [] },
      ],
      links: [],
    })).toEqual({ status: 'stale' })
    expect(await table(vault, 'SELECT * FROM observations')).toEqual([])
    const current = (await vault.exportNote(id))!
    expect(await vault.applyDerived({
      noteId: id,
      version: 2,
      ...extractDerived(current.body),
    })).toEqual({ status: 'applied' })
    expect(await table(vault, 'SELECT category, text FROM observations ORDER BY seq')).toEqual([
      { category: 'fact', text: 'one' },
      { category: 'fact', text: 'two' },
    ])
  })

  it('resolves targets by title in any case or by path, and resolves earlier links when the target appears', async () => {
    const vault = openVault()
    const byPath = await created(vault, note('Path target', 'Body.', { path: 'projects/kioku' }))
    const source = await created(vault, note('Source', '- uses [[path target]]\n- part_of [[projects/kioku]]\n- relates_to [[Future note]]'))
    await vault.applyDerived({
      noteId: source.id,
      version: 1,
      ...extractDerived('- uses [[path target]]\n- part_of [[projects/kioku]]\n- relates_to [[Future note]]'),
    })
    const before = (await vault.read(actor, {
      refs: [source.id],
    })).notes[0]!.links!.outgoing
    expect(before.map(link => link.to_id)).toEqual([byPath.id, byPath.id, null])

    const future = await created(vault, note('Future Note', 'Here now.'))
    await vault.applyDerived({
      noteId: future.id,
      version: 1,
      observations: [],
      links: [],
    })
    const after = (await vault.read(actor, {
      refs: [source.id],
    })).notes[0]!.links!.outgoing
    expect(after.map(link => link.to_id)).toEqual([byPath.id, byPath.id, future.id])
  })
})
