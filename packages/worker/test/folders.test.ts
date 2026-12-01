import type { VaultDurableObject } from '../src/vault'
import type { listSorts } from '../src/vault/inputs'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { FOLDERS_NOTES_MAX, foldersQueries } from '../src/vault/folders'
import { foldersInputSchema } from '../src/vault/inputs'
import { origin } from './fixtures/mcp'
import { api, dashboard, sessionBrowser } from './fixtures/session'
import { actor, created, note, openVault, rejection } from './fixtures/vault'

type Stub = DurableObjectStub<VaultDurableObject>

async function setTimestamps(vault: Stub, id: string, createdAt: string, updatedAt: string): Promise<void> {
  await runInDurableObject(vault, (_instance, state) => {
    state.storage.sql.exec('UPDATE notes SET created_at = ?, updated_at = ? WHERE id = ?', createdAt, updatedAt, id)
  })
}

async function seedPastCap(vault: Stub): Promise<void> {
  await runInDurableObject(vault, (_instance, state) => {
    const now = new Date().toISOString()
    for (let index = 0; index <= FOLDERS_NOTES_MAX; index++) {
      const id = `n${String(index).padStart(5, '0')}`
      state.storage.sql.exec(
        `INSERT INTO notes (id, path, title, type, status, body, version, content_hash, created_at, updated_at)
         VALUES (?, ?, ?, 'fact', ?, '', 1, ?, ?, ?)`,
        id,
        `bulk/${id}`,
        `Bulk ${id}`,
        index % 2 === 0
          ? 'active'
          : 'archived',
        id,
        now,
        now,
      )
    }
  })
}

async function listPlan(vault: Stub, sort: typeof listSorts[number]): Promise<string[]> {
  const { list } = foldersQueries(foldersInputSchema.parse({ sort }))
  return runInDurableObject(vault, (_instance, state) =>
    state.storage.sql.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${list.query}`, ...list.params).toArray().map(row => row.detail))
}

async function seed(vault: Stub) {
  const alpha = await created(vault, note('alpha note', 'First.', {
    path: 'projects/kioku/alpha',
    type: 'project',
    pinned: true,
  }))
  const beta = await created(vault, note('Beta note', 'Second.', {
    path: 'projects/beta',
    type: 'fact',
  }))
  const other = await created(vault, note('東京のメモ', '明日は晴れ。', {
    path: 'Projects/tokyo',
    type: 'note',
  }))
  const old = await created(vault, note('Archived plan', 'Old.', {
    path: 'projects/old',
    type: 'decision',
  }))
  await vault.forget(actor, {
    ids: [old.id],
    mode: 'archive',
    reason: 'old',
  })
  const replaced = await created(vault, note('V1 spec', 'Initial.', {
    path: 'projects/spec-v1',
    type: 'decision',
  }))
  const current = await created(vault, note('V2 spec', 'Updated.', {
    path: 'projects/spec-v2',
    type: 'decision',
    supersedes: replaced.id,
  }))

  await setTimestamps(vault, alpha.id, '2026-11-01T00:00:00.000Z', '2026-11-05T00:00:00.000Z')
  await setTimestamps(vault, beta.id, '2026-11-03T00:00:00.000Z', '2026-11-02T00:00:00.000Z')
  await setTimestamps(vault, other.id, '2026-11-02T00:00:00.000Z', '2026-11-04T00:00:00.000Z')
  await setTimestamps(vault, current.id, '2026-11-04T00:00:00.000Z', '2026-11-01T00:00:00.000Z')

  return {
    alpha,
    beta,
    other,
    old,
    replaced,
    current,
  }
}

describe('vault folders', () => {
  it('returns active folder summaries ordered by updated_at descending by default', async () => {
    const vault = openVault()
    const { alpha, beta, other, current } = await seed(vault)

    const result = await vault.folders({})
    expect(result).toEqual({
      items: [
        {
          id: alpha.id,
          title: 'alpha note',
          type: 'project',
          path: 'projects/kioku/alpha',
          status: 'active',
          tags: [],
          pinned: true,
          version: 1,
          lang: null,
          created_at: '2026-11-01T00:00:00.000Z',
          updated_at: '2026-11-05T00:00:00.000Z',
        },
        {
          id: other.id,
          title: '東京のメモ',
          type: 'note',
          path: 'Projects/tokyo',
          status: 'active',
          tags: [],
          pinned: false,
          version: 1,
          lang: 'ja',
          created_at: '2026-11-02T00:00:00.000Z',
          updated_at: '2026-11-04T00:00:00.000Z',
        },
        {
          id: beta.id,
          title: 'Beta note',
          type: 'fact',
          path: 'projects/beta',
          status: 'active',
          tags: [],
          pinned: false,
          version: 1,
          lang: null,
          created_at: '2026-11-03T00:00:00.000Z',
          updated_at: '2026-11-02T00:00:00.000Z',
        },
        {
          id: current.id,
          title: 'V2 spec',
          type: 'decision',
          path: 'projects/spec-v2',
          status: 'active',
          tags: [],
          pinned: false,
          version: 1,
          lang: null,
          created_at: '2026-11-04T00:00:00.000Z',
          updated_at: '2026-11-01T00:00:00.000Z',
        },
      ],
      collections: [],
      total: 4,
      truncated: false,
    })
  })

  it('sorts by created descending and title ascending without case', async () => {
    const vault = openVault()
    const { alpha, beta, other, current } = await seed(vault)

    const byCreated = await vault.folders({ sort: 'created' })
    expect(byCreated.items.map(item => item.id)).toEqual([
      current.id,
      beta.id,
      other.id,
      alpha.id,
    ])

    const byTitle = await vault.folders({ sort: 'title' })
    expect(byTitle.items.map(item => item.id)).toEqual([
      alpha.id,
      beta.id,
      current.id,
      other.id,
    ])
  })

  it('filters by status, type and case-sensitive path_prefix', async () => {
    const vault = openVault()
    const { alpha, beta, old, replaced, current } = await seed(vault)

    expect((await vault.folders({ status: 'archived' })).items.map(item => item.id)).toEqual([old.id])
    expect((await vault.folders({ status: 'superseded' })).items.map(item => item.id)).toEqual([replaced.id])
    expect((await vault.folders({ type: 'decision' })).items.map(item => item.id)).toEqual([current.id])
    expect((await vault.folders({ path_prefix: 'projects/' })).items.map(item => item.id)).toEqual([alpha.id, beta.id, current.id])
    expect((await vault.folders({ path_prefix: 'projects/kioku/' })).items.map(item => item.id)).toEqual([alpha.id])
  })

  it('lists collection names in alphabetical order', async () => {
    const vault = openVault()
    await vault.putCollection({ name: 'zeta-docs', description: 'Zeta', admin: true })
    await vault.putCollection({ name: 'alpha-docs', description: 'Alpha', admin: true })
    await vault.uploadCollectionFiles(actor, {
      name: 'alpha-docs',
      files: [
        { path: 'guide.md', content: '# Guide\n\nBody.\n' },
      ],
    })

    const result = await vault.folders({})
    expect(result.collections).toEqual(['alpha-docs', 'zeta-docs'])
    expect(result.items.map(item => item.path)).toEqual(['alpha-docs/guide'])
  })

  it.each([
    { sort: 'updated', index: 'notes_updated' },
    { sort: 'created', index: 'notes_created' },
  ] as const)('reads the $sort list in the order of the $index index, in one scan of notes and with no sort step', async ({ sort, index }) => {
    const vault = openVault()
    await seedPastCap(vault)

    const plan = await listPlan(vault, sort)

    expect(plan.filter(step => step.startsWith('SCAN notes'))).toEqual([`SCAN notes USING INDEX ${index}`])
    expect(plan.filter(step => step.includes('TEMP B-TREE'))).toEqual([])
    expect(plan.filter(step => step.includes('CORRELATED'))).toEqual([])
  })

  it('reads the title list in one scan of notes and sorts it once, because no index orders titles without case', async () => {
    const vault = openVault()
    await seedPastCap(vault)

    const plan = await listPlan(vault, 'title')

    expect(plan.filter(step => step.startsWith('SCAN notes'))).toEqual(['SCAN notes'])
    expect(plan.filter(step => step.includes('TEMP B-TREE'))).toEqual(['USE TEMP B-TREE FOR ORDER BY'])
    expect(plan.filter(step => step.includes('CORRELATED'))).toEqual([])
  })

  it(`caps items at ${FOLDERS_NOTES_MAX} and reports total and truncated`, async () => {
    const vault = openVault()
    await seedPastCap(vault)

    const result = await vault.folders({
      status: ['active', 'archived'],
    })
    expect(result.items).toHaveLength(FOLDERS_NOTES_MAX)
    expect(result.total).toBe(FOLDERS_NOTES_MAX + 1)
    expect(result.truncated).toBe(true)
  })

  it('returns only the archived notes for status archived, with their total and no truncation', async () => {
    const vault = openVault()
    await seedPastCap(vault)
    const archived = Math.floor((FOLDERS_NOTES_MAX + 1) / 2)

    const result = await vault.folders({ status: 'archived' })

    expect(result.items).toHaveLength(archived)
    expect(result.items.every(item => item.status === 'archived')).toBe(true)
    expect(result.total).toBe(archived)
    expect(result.truncated).toBe(false)
    expect((await vault.folders({})).total).toBe(FOLDERS_NOTES_MAX + 1 - archived)
  })

  it('refuses an input outside the schema', async () => {
    expect(await rejection(openVault().folders({ status: 'gone' } as never))).toMatch(/invalid input/)
  })
})

describe('gET /api/v1/folders', () => {
  it('returns matching notes, collections, total and truncated with query filters', async () => {
    const vault = openVault()
    const { alpha, beta, old } = await seed(vault)
    await vault.putCollection({ name: 'handbook', description: 'Handbook', admin: true })
    const session = await dashboard()

    const response = await api(session, '/folders?path_prefix=projects/&sort=title')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = await response.json<any>()
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([
      alpha.id,
      beta.id,
      expect.any(String),
    ])
    expect(body.collections).toEqual(['handbook'])
    expect(body.total).toBe(3)
    expect(body.truncated).toBe(false)

    const archived = await (await api(session, '/folders?status=archived&type=decision')).json<any>()
    expect(archived.items.map((item: { id: string }) => item.id)).toEqual([old.id])
    expect(archived.total).toBe(1)
  })

  it('answers 400 for an invalid status, type, sort or extra parameter', async () => {
    const session = await dashboard()
    for (const query of [
      'status=gone',
      'status=',
      'type=thing',
      'sort=size',
      'limit=10',
    ])
      expect((await api(session, `/folders?${query}`)).status, query).toBe(400)
  })

  it('refuses a request without an owner session', async () => {
    const stranger = await sessionBrowser({ githubId: 42, login: 'stranger' })
    expect((await stranger.fetch(`${origin}/api/v1/folders`)).status).toBe(401)
  })
})
