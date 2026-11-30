import type { SearchHit } from '../src/search/search'
import type { VaultDurableObject } from '../src/vault'
import type { FixtureNote } from './fixtures/notes'
import { runInDurableObject } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { ftsTables, indexStaleNotes } from '../src/search/fts'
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
    indexStaleNotes(state.storage.sql)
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

describe('japanese search', () => {
  it('ranks 東京都庁 first for the 3-character query 東京都 and the 4-character query 東京都庁', async () => {
    expect((await ids('東京都'))[0]).toBe('tocho')
    expect((await ids('東京都庁'))[0]).toBe('tocho')
  })

  it('finds a katakana word inside a title and keeps voicing marks distinct', async () => {
    expect(await ids('データセンター')).toEqual(['cf-tokyo'])
    expect(await ids('カード')).toEqual(['card'])
    expect(await ids('カート')).toEqual(['cart'])
  })
})

describe('terms shorter than 3 code points', () => {
  it('finds 東京 in titles and bodies, with the exact title first', async () => {
    const hits = await search('東京')
    expect(hits[0]).toMatchObject({ id: 'tokyo', exact: true })
    expect(hits.map(hit => hit.id).sort()).toEqual([
      'cf-tokyo',
      'tocho',
      'tokyo',
      'tokyo-station',
      'trip',
    ])
  })

  it('finds every note that contains a 1-character query, also at the end of a run', async () => {
    expect((await ids('東')).sort()).toEqual([
      'cf-tokyo',
      'tocho',
      'tokyo',
      'tokyo-station',
      'trip',
    ])
    expect(await ids('寺')).toEqual(['kyoto'])
  })

  it('counts code points, so a surrogate pair is one character', async () => {
    await putNote({
      id: 'yoshinoya',
      title: '𠮷野家の牛丼',
      body: '並盛り。',
      tags: [],
    })
    expect(await ids('𠮷野')).toEqual(['yoshinoya'])
  })

  it('matches a short Latin term as a whole word', async () => {
    expect(await ids('go')).toEqual(['go'])
  })
})

describe('mixed queries', () => {
  it('fuses the word, trigram and bigram lists for "Cloudflare 東京", with the note that has both terms first', async () => {
    const found = await ids('Cloudflare 東京')
    expect(found[0]).toBe('cf-tokyo')
    expect(found).toEqual(expect.arrayContaining([
      'cf-workers',
      'do',
      'tokyo',
      'tocho',
      'tokyo-station',
      'trip',
    ]))
  })
})

describe('chinese search', () => {
  const chinese: FixtureNote[] = [
    {
      id: 'hans-db',
      title: '向量数据库选型',
      body: '我们使用向量数据库存储记忆，模型是 bge-m3。',
      tags: [],
    },
    {
      id: 'hant-db',
      title: '向量資料庫選型',
      body: '我們使用向量資料庫儲存記憶，模型是 bge-m3。',
      tags: [],
    },
    {
      id: 'hant-weather',
      title: '臺北天氣',
      body: '今天台北下雨，記得帶傘。',
      tags: [],
    },
    {
      id: 'hant-cache',
      title: '快取設定',
      body: '這份筆記說明記憶體與快取的設定。',
      tags: [],
    },
    {
      id: 'fullwidth',
      title: '金鑰輪替',
      body: '每九十天輪替一次ＡＰＩ金鑰。',
      tags: [],
    },
    {
      id: 'roc',
      title: '歷史筆記',
      body: '中華民國的國旗。',
      tags: ['歷史'],
    },
  ]

  beforeEach(async () => {
    for (const note of chinese)
      await putNote(note)
  })

  it('finds a 2-character Traditional word that is only in the body', async () => {
    expect(await ids('記憶')).toEqual(expect.arrayContaining(['hant-cache', 'hant-db', 'hans-db']))
  })

  it('finds the same notes for 记忆 and 記憶', async () => {
    expect((await ids('记忆')).sort()).toEqual((await ids('記憶')).sort())
  })

  it('finds 臺北 for 台北, and gives 台北天氣 the exact title match of 臺北天氣', async () => {
    expect(await ids('台北')).toEqual(['hant-weather'])
    const hits = await search('台北天氣')
    expect(hits[0]).toMatchObject({ id: 'hant-weather', exact: true })
  })

  it('finds a note that has every word of an unspaced question, and leaves a question with words that no note has to search by meaning', async () => {
    expect((await ids('今天台北會下雨嗎'))[0]).toBe('hant-weather')
    expect(await ids('我想找關於向量資料庫的筆記')).toEqual([])
  })

  it('finds full-width ＡＰＩ for API and api', async () => {
    expect((await ids('API金鑰'))[0]).toBe('fullwidth')
    expect((await ids('api金钥'))[0]).toBe('fullwidth')
  })

  it('finds a word inside a longer word through the bigram table', async () => {
    expect(await ids('民國')).toEqual(['roc'])
    expect(await ids('民国')).toEqual(['roc'])
  })

  it('removes notes through a negated Chinese term in a lex item', async () => {
    const lex = (query: string) => runInDurableObject(vault, (_instance, state) =>
      searchNotes(state.storage.sql, searchPlan({
        searches: [
          { type: 'lex', query },
        ],
        vectors: [],
      })).map(hit => hit.id))
    expect((await lex('記憶')).sort()).toEqual(['hans-db', 'hant-cache', 'hant-db'])
    expect((await lex('記憶 -快取')).sort()).toEqual(['hans-db', 'hant-db'])
    expect(await lex('記憶 -资料库 -数据库')).toEqual(['hant-cache'])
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

describe('sync between notes and the fts tables', () => {
  async function integrityCheck(): Promise<void> {
    await runInDurableObject(vault, (_instance, state) => {
      for (const table of ftsTables)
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

  it('removes a deleted note from every table', async () => {
    await deleteNote('cafe')
    expect(await ids('cafe')).toEqual([])
    expect(await ids('opening hours')).toEqual([])
    await integrityCheck()
  })

  it('passes the integrity check after the fixture load', async () => {
    await expect(integrityCheck()).resolves.toBeUndefined()
  })

  it('reindexes a note that a direct UPDATE changed, at the next indexStaleNotes', async () => {
    const found = await runInDurableObject(vault, (_instance, state) => {
      state.storage.sql.exec('UPDATE notes SET body = ? WHERE id = ?', '新しい本文', 'tokyo')
      const stale = state.storage.sql.exec<{ version: number }>('SELECT search_version AS version FROM notes WHERE id = ?', 'tokyo').one().version
      return {
        stale,
        reindexed: indexStaleNotes(state.storage.sql),
      }
    })
    expect(found).toEqual({ stale: 0, reindexed: 1 })
    expect(await ids('新しい本文')).toEqual(['tokyo'])
    await integrityCheck()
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
