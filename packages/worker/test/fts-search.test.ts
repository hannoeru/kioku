import type { SearchHit } from '../src/search/search'
import type { VaultDurableObject } from '../src/vault'
import type { FixtureNote } from './fixtures/notes'
import { runInDurableObject } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import { RANKING } from '../src/search/fuse'
import { searchNotes, searchPlan } from '../src/search/search'
import { unitVector, vectorBlob } from '../src/semantic/vectors'
import { notes } from './fixtures/notes'
import { vectorOf } from './fixtures/semantic'
import { openVault } from './fixtures/vault'

let vault: DurableObjectStub<VaultDurableObject>

function putNote(note: FixtureNote): Promise<void> {
  return runInDurableObject(vault, (_instance, state) => {
    state.storage.sql.exec(
      `INSERT INTO notes (id, path, title, type, status, body, tags_json, version, content_hash, created_at, updated_at)
       VALUES (?1, ?1, ?2, 'note', 'active', ?3, ?4, 1, ?1, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, body = excluded.body, tags_json = excluded.tags_json`,
      note.id,
      note.title,
      note.body,
      JSON.stringify(note.tags),
    )
  })
}

function deleteNote(id: string): Promise<void> {
  return runInDurableObject(vault, (_instance, state) => {
    state.storage.sql.exec('DELETE FROM notes WHERE id = ?', id)
  })
}

// Gives the note one chunk whose cosine similarity to the query vector of `searchNear` is `score`.
function putVector(id: string, score: number): Promise<void> {
  return runInDurableObject(vault, (_instance, state) => {
    state.storage.sql.exec(
      `INSERT INTO chunks (note_id, idx, text, hash, vector, embedded_version) VALUES (?, 0, 'chunk', 'hash', ?, 1)`,
      id,
      vectorBlob(vectorOf(score, Math.sqrt(1 - score * score))),
    )
  })
}

function search(query: string): Promise<SearchHit[]> {
  return runInDurableObject(vault, (_instance, state) => searchNotes(state.storage.sql, searchPlan({ query })))
}

function searchNear(query: string): Promise<SearchHit[]> {
  return runInDurableObject(vault, (_instance, state) => searchNotes(state.storage.sql, searchPlan({
    query,
    vector: unitVector(vectorOf(1)),
  })))
}

async function ids(query: string): Promise<string[]> {
  return (await search(query)).map(hit => hit.id)
}

beforeEach(async () => {
  vault = openVault()
  for (const note of notes)
    await putNote(note)
})

describe('english search through porter', () => {
  it('finds "run" and "runs" for the query "running"', async () => {
    expect(await ids('running')).toEqual(['run', 'marathon'])
  })

  it('folds diacritics, so "cafe" finds "Café"', async () => {
    expect(await ids('cafe')).toEqual(['cafe'])
  })

  it('ranks an exact title match first even when BM25 prefers another note', async () => {
    const hits = await search('durable objects')
    expect(hits.map(hit => [hit.id, hit.exact])).toEqual([
      ['do', true],
      ['do-limits', false],
    ])
  })

  it('ranks a year-old task with the exact title first, above a fresh note that tops the vector hits', async () => {
    await putNote({
      id: 'passport',
      title: 'Renew passport',
      body: 'Book an appointment.',
      tags: [],
    })
    await putNote({
      id: 'travel',
      title: 'Travel checklist',
      body: 'Passport renewal and visas.',
      tags: [],
    })
    await runInDurableObject(vault, (_instance, state) => {
      state.storage.sql.exec(`UPDATE notes SET type = 'task', updated_at = ? WHERE id = 'passport'`, new Date(Date.now() - 365 * 86_400_000).toISOString())
    })
    await putVector('travel', 0.9)
    const hits = await searchNear('Renew passport')
    expect(hits.map(hit => [hit.id, hit.exact]).slice(0, 2)).toEqual([
      ['passport', true],
      ['travel', false],
    ])
  })
})

describe('japanese search through trigram', () => {
  it('finds 東京都庁 for the 3-character query 東京都', async () => {
    expect(await ids('東京都')).toEqual(['tocho'])
  })

  it('finds 東京都庁 for the 4-character query 東京都庁', async () => {
    expect(await ids('東京都庁')).toEqual(['tocho'])
  })

  it('finds a katakana word inside a title and keeps voicing marks distinct', async () => {
    expect(await ids('データセンター')).toEqual(['cf-tokyo'])
    expect(await ids('カード')).toEqual(['card'])
    expect(await ids('カート')).toEqual(['cart'])
  })
})

describe('like fallback on titles for queries shorter than 3 code points', () => {
  it('orders 東京 by exact title, then title prefix, then shorter title', async () => {
    const hits = await search('東京')
    expect(hits.map(hit => hit.id)).toEqual([
      'tokyo',
      'tocho',
      'tokyo-station',
      'cf-tokyo',
    ])
    expect(hits[0]!.exact).toBe(true)
  })

  it('does not search bodies, so a note with 東京 only in the body is missed', async () => {
    expect(await ids('東京')).not.toContain('trip')
  })

  it('handles a 1-character query', async () => {
    expect(await ids('東')).toEqual([
      'tokyo',
      'tocho',
      'tokyo-station',
      'cf-tokyo',
    ])
  })

  it('counts code points, so a 2-code-point query with a surrogate pair uses the fallback', async () => {
    await putNote({
      id: 'yoshinoya',
      title: '𠮷野家の牛丼',
      body: '並盛り。',
      tags: [],
    })
    expect(await ids('𠮷野')).toEqual(['yoshinoya'])
  })

  it('treats %, _ and the escape character as literal text', async () => {
    expect(await ids('%')).toEqual(['percent'])
    expect(await ids('_')).toEqual(['snake'])
    expect(await ids('\\')).toEqual([])
  })

  it('matches ASCII case-insensitively and puts the exact title first', async () => {
    expect(await ids('go')).toEqual(['go', 'percent'])
  })
})

describe('mixed queries', () => {
  it('fuses porter, trigram and the short-term title list for "Cloudflare 東京"', async () => {
    expect(await ids('Cloudflare 東京')).toEqual([
      'cf-tokyo',
      'tokyo',
      'cf-workers',
      'do',
      'd1',
      'hyperdrive',
      'do-limits',
      'tocho',
      'tokyo-station',
    ])
  })
})

describe('hostile query strings', () => {
  const hostile = [
    '"',
    '""',
    '*',
    '-',
    ':',
    '(',
    ')',
    'NEAR',
    'NEAR(a b)',
    'AND',
    'OR',
    'NOT',
    'a AND',
    '^run',
    'run*',
    '{title body}: run',
    '\'; DROP TABLE notes; --',
    '\u0000x',
    '\u0000',
    '😀😀😀',
    'x'.repeat(10_000),
  ]

  it.each(hostile)('does not throw for %j', async (query) => {
    await expect(search(query)).resolves.toBeInstanceOf(Array)
  })

  it('does not let a NUL character turn the like pattern into a match-all', async () => {
    expect(await ids('\u0000zz')).toEqual([])
  })

  it('does not apply NOT, so the excluded term still matches', async () => {
    expect(await ids('Cloudflare NOT 東京')).toContain('cf-tokyo')
  })

  it('does not apply a column filter', async () => {
    expect(await ids('title:cafe')).not.toContain('cafe')
  })

  it('does not apply a prefix query, so run* matches the token run and not runner', async () => {
    await putNote({
      id: 'runner',
      title: 'Runner shoes',
      body: 'Light runner shoes.',
      tags: [],
    })
    expect(await ids('run*')).not.toContain('runner')
  })

  it('keeps the notes table after a SQL injection attempt', async () => {
    await search('\'; DROP TABLE notes; --')
    expect(await ids('cafe')).toEqual(['cafe'])
  })
})

describe('sync between notes and both fts tables', () => {
  async function integrityCheck(): Promise<void> {
    await runInDurableObject(vault, (_instance, state) => {
      for (const table of ['notes_fts', 'notes_fts_tri'])
        state.storage.sql.exec(`INSERT INTO ${table} (${table}, rank) VALUES ('integrity-check', 1)`)
    })
  }

  it('replaces old terms with new terms after an update', async () => {
    await putNote({
      id: 'sushi',
      title: 'ラーメンの好み',
      body: '味噌ラーメンが好き。',
      tags: ['preference'],
    })
    expect(await ids('寿司の')).toEqual([])
    expect(await ids('サーモン')).toEqual([])
    expect(await ids('味噌ラーメン')).toEqual(['sushi'])
    expect(await ids('preference')).toEqual(['sushi'])
    await integrityCheck()
  })

  it('removes a deleted note from both tables', async () => {
    await deleteNote('cafe')
    expect(await ids('cafe')).toEqual([])
    expect(await ids('opening hours')).toEqual([])
    await integrityCheck()
  })

  it('passes the integrity check against the content table after the fixture load', async () => {
    await expect(integrityCheck()).resolves.toBeUndefined()
  })

  it('fails the integrity check when an update skips the triggers', async () => {
    await runInDurableObject(vault, (_instance, state) => {
      state.storage.sql.exec('DROP TRIGGER notes_fts_tri_au')
      state.storage.sql.exec('UPDATE notes SET body = ? WHERE id = ?', '新しい本文', 'tokyo')
    })
    await expect(integrityCheck()).rejects.toThrow()
  })
})

describe('natural-language queries', () => {
  it('does not match notes through stopwords such as "the" or "I"', async () => {
    await putNote({
      id: 'storage',
      title: 'The vault storage choice',
      body: 'I picked the SQLite store for the vault.',
      tags: [],
    })
    await putNote({
      id: 'sushi',
      title: 'Sushi preference',
      body: 'Favorite fish: salmon and tuna.',
      tags: [],
    })
    expect(await ids('what fish do I like')).toEqual(['sushi'])
  })
})

describe('vector hits', () => {
  it('drops vector hits that score below RANKING.vectorMinScore and keeps the rest', async () => {
    await putVector('close', RANKING.vectorMinScore + 0.001)
    await putVector('far', RANKING.vectorMinScore - 0.001)
    await putNote({
      id: 'close',
      title: 'Close in meaning',
      body: 'x',
      tags: [],
    })
    await putNote({
      id: 'far',
      title: 'Far in meaning',
      body: 'x',
      tags: [],
    })
    const hits = await searchNear('zzz-no-keyword-match')
    expect(hits.map(hit => hit.id)).toEqual(['close'])
  })
})
