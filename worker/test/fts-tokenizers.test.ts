import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'

function probe<R>(run: (sql: SqlStorage) => R): Promise<R> {
  return runInDurableObject(env.VAULT.getByName(crypto.randomUUID()), (_instance, state) => run(state.storage.sql))
}

function matches(sql: SqlStorage, table: string, query: string): string[] {
  return sql.exec<{ x: string }>(`SELECT x FROM ${table} WHERE ${table} MATCH ? ORDER BY rowid`, query)
    .toArray()
    .map(row => row.x)
}

describe('fts5 tokenizers in the local workerd build', () => {
  it('creates a trigram table and finds a Japanese substring', async () => {
    const found = await probe((sql) => {
      sql.exec(`CREATE VIRTUAL TABLE tri USING fts5(x, tokenize='trigram')`)
      sql.exec(`INSERT INTO tri (x) VALUES ('東京都庁の展望台')`)
      return matches(sql, 'tri', '"東京都"')
    })
    expect(found).toEqual(['東京都庁の展望台'])
  })

  it('accepts the trigram case_sensitive and remove_diacritics options', async () => {
    const found = await probe((sql) => {
      sql.exec(`CREATE VIRTUAL TABLE ci USING fts5(x, tokenize='trigram case_sensitive 0 remove_diacritics 1')`)
      sql.exec(`CREATE VIRTUAL TABLE cs USING fts5(x, tokenize='trigram case_sensitive 1')`)
      for (const table of ['ci', 'cs'])
        sql.exec(`INSERT INTO ${table} (x) VALUES ('Café Cloudflare')`)
      return {
        insensitive: matches(sql, 'ci', '"cloudflare"'),
        folded: matches(sql, 'ci', '"cafe"'),
        sensitive: matches(sql, 'cs', '"cloudflare"'),
      }
    })
    expect(found).toEqual({
      insensitive: ['Café Cloudflare'],
      folded: ['Café Cloudflare'],
      sensitive: [],
    })
  })

  it('keeps kana voicing marks distinct with trigram remove_diacritics 1', async () => {
    const found = await probe((sql) => {
      sql.exec(`CREATE VIRTUAL TABLE tri USING fts5(x, tokenize='trigram remove_diacritics 1')`)
      sql.exec(`INSERT INTO tri (x) VALUES ('ショッピングカート')`)
      return {
        cart: matches(sql, 'tri', '"カート"'),
        card: matches(sql, 'tri', '"カード"'),
      }
    })
    expect(found).toEqual({
      cart: ['ショッピングカート'],
      card: [],
    })
  })

  it('matches no rows for a trigram phrase shorter than 3 characters', async () => {
    const found = await probe((sql) => {
      sql.exec(`CREATE VIRTUAL TABLE tri USING fts5(x, tokenize='trigram')`)
      sql.exec(`INSERT INTO tri (x) VALUES ('東京都庁')`)
      return matches(sql, 'tri', '"東京"')
    })
    expect(found).toEqual([])
  })

  it('does not segment Japanese with porter unicode61', async () => {
    const found = await probe((sql) => {
      sql.exec(`CREATE VIRTUAL TABLE en USING fts5(x, tokenize='porter unicode61 remove_diacritics 2')`)
      sql.exec(`INSERT INTO en (x) VALUES ('東京都庁は新宿にある'), ('running fast')`)
      return {
        japanese: matches(sql, 'en', '"東京都"'),
        stem: matches(sql, 'en', '"run"'),
      }
    })
    expect(found).toEqual({
      japanese: [],
      stem: ['running fast'],
    })
  })
})
