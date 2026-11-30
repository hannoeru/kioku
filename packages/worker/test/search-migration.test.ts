/// <reference types="vite/client" />
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import ftsMigration from '../drizzle/0001_fts.sql?raw'
import drizzleMigrations from '../drizzle/migrations.js'
import { ftsTables, SEARCH_VERSION } from '../src/search/fts'
import { searchNotes, searchPlan } from '../src/search/search'
import { openVault } from './fixtures/vault'

const oldNotes = [
  ['hant', '臺北天氣', '今天台北下雨，記得帶傘。'],
  ['hans', '向量数据库选型', '我们用向量数据库存储记忆。'],
  ['ja', '東京の天気', '明日の東京は晴れ。'],
  ['en', 'Running shoes', 'Light shoes for running.'],
] as const

const migrationTime = (tag: string): number => drizzleMigrations.journal.entries.find(entry => entry.tag === tag)!.when

function insertOldNotes(sql: SqlStorage): void {
  for (const [id, title, body] of oldNotes) {
    sql.exec(
      `INSERT INTO notes (id, path, title, type, status, body, version, content_hash, created_at, updated_at)
       VALUES (?1, ?1, ?2, 'note', 'active', ?3, 1, ?1, '2026-11-21T00:00:00.000Z', '2026-11-21T00:00:00.000Z')`,
      id,
      title,
      body,
    )
  }
}

function restorePreSearchKeyVault(sql: SqlStorage): void {
  for (const table of ftsTables)
    sql.exec(`DROP TABLE ${table}`)
  sql.exec('DROP TRIGGER notes_search_ad')
  sql.exec('DROP TRIGGER notes_search_au')
  sql.exec('DROP INDEX notes_search_version')
  sql.exec('ALTER TABLE notes DROP COLUMN title_key')
  sql.exec('ALTER TABLE notes DROP COLUMN search_version')
  sql.exec('ALTER TABLE notes DROP COLUMN lang')
  for (const statement of ftsMigration.split('--> statement-breakpoint'))
    sql.exec(statement)
  sql.exec('DELETE FROM __drizzle_migrations WHERE created_at IN (?, ?)', migrationTime('0007_search_keys'), migrationTime('0008_note_lang'))
  insertOldNotes(sql)
}

function restoreVaultWithoutLang(sql: SqlStorage): void {
  sql.exec('ALTER TABLE notes DROP COLUMN lang')
  sql.exec('DELETE FROM __drizzle_migrations WHERE created_at = ?', migrationTime('0008_note_lang'))
  insertOldNotes(sql)
  sql.exec('UPDATE notes SET search_version = 1')
}

interface VaultState {
  migrations: number
  stale: number
  searchTables: string[]
  oldTriggers: number
  found: Record<string, string[]>
  langs: Record<string, string | null>
}

function vaultState(): Promise<VaultState> {
  return runInDurableObject(openVault(), (_instance, state) => {
    const sql = state.storage.sql
    const search = (query: string) => searchNotes(sql, searchPlan({ query })).map(hit => hit.id)
    for (const table of ftsTables)
      sql.exec(`INSERT INTO ${table} (${table}, rank) VALUES ('integrity-check', 1)`)
    return {
      migrations: sql.exec<{ count: number }>('SELECT count(*) AS count FROM __drizzle_migrations').one().count,
      stale: sql.exec<{ count: number }>('SELECT count(*) AS count FROM notes WHERE search_version < ?', SEARCH_VERSION).one().count,
      searchTables: sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%' ORDER BY name`).toArray().map(row => row.name),
      oldTriggers: sql.exec<{ count: number }>(`SELECT count(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'notes\\_fts%' ESCAPE '\\'`).one().count,
      found: Object.fromEntries(['台北', '记忆', '東京', 'running'].map(query => [
        query,
        search(query),
      ])),
      langs: Object.fromEntries(sql.exec<{ id: string, lang: string | null }>('SELECT id, lang FROM notes ORDER BY id').toArray().map(row => [row.id, row.lang])),
    }
  })
}

describe('search key migration', () => {
  it('rebuilds the fts tables of a vault from before the search key and indexes its notes once, at the next start', async () => {
    await runInDurableObject(openVault(), (_instance, state) => restorePreSearchKeyVault(state.storage.sql))
    await evictDurableObject(openVault())
    const first = await vaultState()
    expect(first).toEqual({
      migrations: drizzleMigrations.journal.entries.length,
      stale: 0,
      searchTables: ['notes_fts', 'notes_fts_bigram', 'notes_fts_tri'],
      oldTriggers: 0,
      found: {
        台北: ['hant'],
        记忆: ['hans'],
        東京: ['ja'],
        running: ['en'],
      },
      langs: {
        en: null,
        hans: 'zh-Hans',
        hant: 'zh-Hant',
        ja: 'ja',
      },
    })

    await evictDurableObject(openVault())
    expect(await vaultState()).toEqual(first)
  })

  it('fills the language of each note of a vault at search version 1, at the next start', async () => {
    await runInDurableObject(openVault(), (_instance, state) => restoreVaultWithoutLang(state.storage.sql))
    await evictDurableObject(openVault())
    const restarted = await runInDurableObject(openVault(), (_instance, state) =>
      state.storage.sql.exec<{ id: string, lang: string | null, search_version: number }>('SELECT id, lang, search_version FROM notes ORDER BY id').toArray())
    expect(restarted).toEqual([
      { id: 'en', lang: null, search_version: 2 },
      { id: 'hans', lang: 'zh-Hans', search_version: 2 },
      { id: 'hant', lang: 'zh-Hant', search_version: 2 },
      { id: 'ja', lang: 'ja', search_version: 2 },
    ])
  })
})
