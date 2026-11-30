import type { VaultDurableObject } from '../src/vault'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { vectorOf } from './fixtures/semantic'
import { actor, created, derive, note, openVault, rejection } from './fixtures/vault'

async function setUpdatedAt(vault: DurableObjectStub<VaultDurableObject>, id: string, at: string): Promise<void> {
  await runInDurableObject(vault, (_instance, state) => {
    state.storage.sql.exec('UPDATE notes SET updated_at = ? WHERE id = ?', at, id)
  })
}

describe('read', () => {
  it('reads a note by id, by path and by memory:// url', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('東京の天気', '晴れ。'))
    for (const ref of [
      id,
      path,
      `memory://${path}`,
      `memory://${encodeURIComponent('fact')}/${encodeURIComponent('東京の天気')}`,
    ]) {
      const { notes, missing } = await vault.read(actor, {
        refs: [ref],
      })
      expect(missing).toEqual([])
      expect(notes.map(found => found.id)).toEqual([id])
    }
  })

  it('lists refs it cannot find, also a memory:// url with a vault name in front of the path', async () => {
    const vault = openVault()
    expect(await vault.read(actor, {
      refs: ['nope/missing'],
    })).toEqual({
      notes: [],
      missing: ['nope/missing'],
      skipped: [],
      skipped_total: 0,
    })
    const { path } = await created(vault, note('Kioku', 'A memory server.'))
    expect(await vault.read(actor, {
      refs: [`memory://personal/${path}`],
    })).toMatchObject({
      notes: [],
      missing: [`memory://personal/${path}`],
    })
  })

  it('returns outgoing and incoming links, with unresolved targets as null', async () => {
    const vault = openVault()
    const kioku = await created(vault, note('Kioku', 'A memory server.', { type: 'project' }))
    const decision = await created(vault, note('One DO per vault', '- part_of [[Kioku]]\n- relates_to [[Cloudflare Queues]]', { type: 'decision' }))
    await derive(vault, decision.id)
    const { notes } = await vault.read(actor, {
      refs: [decision.id, kioku.id],
    })
    expect(notes[0]!.links!.outgoing).toEqual([
      {
        rel: 'part_of',
        to_id: kioku.id,
        to_title: 'Kioku',
        to_path: kioku.path,
        context: null,
      },
      {
        rel: 'relates_to',
        to_id: null,
        to_title: 'Cloudflare Queues',
        to_path: null,
        context: null,
      },
    ])
    expect(notes[1]!.links!.incoming).toEqual([
      {
        rel: 'part_of',
        from_id: decision.id,
        from_title: 'One DO per vault',
        from_path: decision.path,
        context: null,
      },
    ])
  })
})

describe('list', () => {
  it('pages with a stable keyset cursor even when notes are added between pages', async () => {
    const vault = openVault()
    const ids: string[] = []
    for (const [index, title] of ['e', 'a', 'd', 'b', 'c'].entries()) {
      const { id } = await created(vault, note(`Note ${title}`, 'Body.'))
      await setUpdatedAt(vault, id, `2026-11-0${index + 1}T00:00:00.000Z`)
      ids.push(id)
    }
    const first = await vault.list(actor, { limit: 2 })
    await created(vault, note('Note z', 'Added between pages.'))
    const second = await vault.list(actor, { limit: 2, cursor: first.next_cursor! })
    const third = await vault.list(actor, { limit: 2, cursor: second.next_cursor! })
    expect([
      ...first.items,
      ...second.items,
      ...third.items,
    ].map(item => item.id)).toEqual([...ids].reverse())
    expect(third.next_cursor).toBeNull()

    const byTitle = await vault.list(actor, { sort: 'title', limit: 4 })
    const rest = await vault.list(actor, { sort: 'title', limit: 4, cursor: byTitle.next_cursor! })
    expect([
      ...byTitle.items,
      ...rest.items,
    ].map(item => item.title)).toEqual([
      'Note a',
      'Note b',
      'Note c',
      'Note d',
      'Note e',
      'Note z',
    ])
  })

  it('filters by path prefix, type and status, and rejects a cursor from another sort', async () => {
    const vault = openVault()
    await created(vault, note('In projects', 'Body.', { path: 'projects/kioku/a', type: 'project' }))
    await created(vault, note('Elsewhere', 'Body.', { path: 'Projects/other' }))
    const old = await created(vault, note('Old', 'Body.', { path: 'projects/old' }))
    await vault.forget(actor, {
      ids: [old.id],
      mode: 'archive',
      reason: 'old',
    })
    expect((await vault.list(actor, { path_prefix: 'projects/' })).items.map(item => item.title)).toEqual(['In projects'])
    expect((await vault.list(actor, { type: 'fact' })).items.map(item => item.title)).toEqual(['Elsewhere'])
    expect((await vault.list(actor, { status: 'archived' })).items.map(item => item.title)).toEqual(['Old'])
    const page = await vault.list(actor, { limit: 1 })
    expect(await rejection(vault.list(actor, { sort: 'title', cursor: page.next_cursor! }))).toMatch(/invalid cursor/)
  })
})

describe('search', () => {
  it('returns snippet-first results with 1 or 2 matching lines and the body line of the first one', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Cloudflare 東京 データセンター', 'Intro.\nCloudflare has a data center in 東京 (NRT).\nOther line.\nAlso 東京 again.\nLast 東京.', {
      tags: ['cloudflare'],
    }))
    const [hit] = (await vault.search(actor, { query: '東京' })).results
    expect(hit).toEqual({
      id,
      title: 'Cloudflare 東京 データセンター',
      type: 'fact',
      path: expect.any(String),
      status: 'active',
      updated_at: expect.any(String),
      score: expect.any(Number),
      line: 2,
      snippet: ['Cloudflare has a data center in 東京 (NRT).', 'Also 東京 again.'],
      read_only: null,
      lang: 'ja',
    })
  })

  it('counts the line of the snippet in the body, blank lines included, and gives the first line when no line matches', async () => {
    const vault = openVault()
    await created(vault, note('Release steps', '# Release\n\nTag the commit.\n\n  Then publish the package.'))
    const [byBody] = (await vault.search(actor, {
      searches: [
        { type: 'lex', query: 'publish' },
      ],
    })).results
    expect(byBody).toMatchObject({
      line: 5,
      snippet: ['Then publish the package.'],
    })
    const [byTitle] = (await vault.search(actor, { query: 'Release steps' })).results
    expect(byTitle).toMatchObject({
      line: 1,
      snippet: ['# Release'],
    })
  })

  it('refuses a search with both query and searches, or with neither', async () => {
    const vault = openVault()
    expect(await rejection(vault.search(actor, {
      query: 'a',
      searches: [
        { type: 'lex', query: 'a' },
      ],
    }))).toMatch(/exactly one of query and searches/u)
    expect(await rejection(vault.search(actor, {}))).toMatch(/exactly one of query and searches/u)
  })

  it('refuses a vector count that does not match the vec and hyde items', async () => {
    const vault = openVault()
    expect(await rejection(vault.search(actor, {
      searches: [
        { type: 'lex', query: 'a' },
        { type: 'vec', query: 'b' },
        { type: 'hyde', query: 'c' },
      ],
      vectors: [
        vectorOf(1),
      ],
    }))).toMatch(/one query vector for each/u)
  })

  it('still runs english and japanese search through both fts tables', async () => {
    const vault = openVault()
    const run = await created(vault, note('Morning run routine', 'I run 5 km before work.'))
    const tocho = await created(vault, note('東京都庁の展望台', '東京都庁は新宿にある。'))
    expect((await vault.search(actor, { query: 'running' })).results.map(hit => hit.id)).toEqual([run.id])
    expect((await vault.search(actor, { query: '東京都' })).results.map(hit => hit.id)).toEqual([tocho.id])
  })

  it('applies type, tags, path_prefix and since filters', async () => {
    const vault = openVault()
    const a = await created(vault, note('Alpha rollout plan', 'deploy steps', {
      type: 'decision',
      tags: ['ops', 'cf'],
      path: 'ops/alpha',
    }))
    const b = await created(vault, note('Beta release checklist', 'deploy steps', {
      tags: ['ops'],
      path: 'dev/beta',
    }))
    await setUpdatedAt(vault, b.id, '2026-01-01T00:00:00.000Z')
    const ids = async (filters: object) => (await vault.search(actor, { query: 'deploy', filters })).results.map(hit => hit.id).sort()
    expect(await ids({})).toEqual([a.id, b.id].sort())
    expect(await ids({ type: 'decision' })).toEqual([a.id])
    expect(await ids({
      tags: ['ops', 'cf'],
    })).toEqual([a.id])
    expect(await ids({ path_prefix: 'dev/' })).toEqual([b.id])
    expect(await ids({ since: '2026-06-01T00:00:00Z' })).toEqual([a.id])
    expect(await ids({
      status: ['active', 'archived'],
    })).toEqual([a.id, b.id].sort())
  })
})

describe('context', () => {
  it('orders pinned notes, then recent changes, then topic notes and their link neighbors', async () => {
    const vault = openVault()
    const profile = await created(vault, note('My profile', 'Lives in Tokyo.', { type: 'person', pinned: true }))
    const kioku = await created(vault, note('Kioku project', 'Memory server.\n- uses [[SQLite storage]]', { type: 'project' }))
    const sqlite = await created(vault, note('SQLite storage', 'One DO per vault.\n- part_of [[Storage layer]]'))
    const layer = await created(vault, note('Storage layer', 'Layer.'))
    const recent = await created(vault, note('Groceries', 'Milk.'))
    for (const id of [kioku.id, sqlite.id])
      await derive(vault, id)
    for (const id of [kioku.id, sqlite.id, layer.id])
      await setUpdatedAt(vault, id, '2026-01-01T00:00:00.000Z')

    const one = await vault.context(actor, { topic: 'Kioku project', depth: 1, budget_tokens: 5000 })
    expect(one.pinned.map(item => item.id)).toEqual([profile.id])
    expect(one.recent.map(item => item.id)).toEqual([recent.id])
    expect(one.related.map(item => [item.id, item.hop])).toEqual([
      [kioku.id, 0],
      [sqlite.id, 1],
    ])
    expect(one.token_estimate).toBe('CJK characters + other characters / 4')

    const two = await vault.context(actor, { topic: 'Kioku project', depth: 2, budget_tokens: 5000 })
    expect(two.related.map(item => [item.id, item.hop])).toEqual([
      [kioku.id, 0],
      [sqlite.id, 1],
      [layer.id, 2],
    ])
  })

  it('stops at the token budget and counts the omitted notes', async () => {
    const vault = openVault()
    const pinned = await created(vault, note('Pinned profile', 'p'.repeat(800), { pinned: true }))
    await created(vault, note('Recent one', 'r'.repeat(800)))
    const result = await vault.context(actor, { budget_tokens: 300 })
    expect(result.pinned.map(item => item.id)).toEqual([pinned.id])
    expect(result.recent).toEqual([])
    expect(result.omitted).toBe(1)
    expect(result.used_tokens).toBeLessThanOrEqual(300)
    expect(result.used_tokens).toBe(Math.ceil(JSON.stringify(result.pinned[0]).length / 4))
  })

  it('gives every pinned and recent note that fits the budget, and counts the rest as omitted', async () => {
    const vault = openVault()
    for (let index = 0; index < 25; index++) {
      await created(vault, note(`Standing preference ${index}`, `Preference ${index}: ${'p'.repeat(400)}`, { pinned: true, on_duplicate: 'create' }))
      await created(vault, note(`Recent change ${index}`, `Change ${index}: ${'r'.repeat(400)}`, { on_duplicate: 'create' }))
    }

    const large = await vault.context(actor, { budget_tokens: 50_000 })
    expect(large.pinned).toHaveLength(25)
    expect(large.recent).toHaveLength(25)
    expect(large.omitted).toBe(0)

    const small = await vault.context(actor, { budget_tokens: 1000 })
    expect(small.pinned.length).toBeGreaterThan(0)
    expect(small.pinned.length).toBeLessThan(25)
    expect(small.recent).toEqual([])
    expect(small.omitted, 'each note that did not fit is counted').toBe(50 - small.pinned.length)
    expect(small.used_tokens).toBeLessThanOrEqual(1000)
  })

  it('counts each CJK character as one token, so Chinese notes fill the budget at their real size', async () => {
    const vault = openVault()
    const pinned = await created(vault, note('繁體中文筆記', '記'.repeat(200), { pinned: true }))
    await created(vault, note('简体中文笔记', '记'.repeat(200)))
    const result = await vault.context(actor, { budget_tokens: 300 })
    expect(result.pinned.map(item => item.id)).toEqual([pinned.id])
    expect(result.recent).toEqual([])
    expect(result.omitted).toBe(1)
    expect(result.used_tokens).toBeGreaterThanOrEqual(200)
    expect(result.used_tokens).toBeLessThanOrEqual(300)
  })
})
