import { langOf, runGrams, searchKey, spacedWords } from './key'

export const SEARCH_VERSION = 2

export const ftsTables = ['notes_fts', 'notes_fts_tri', 'notes_fts_bigram'] as const
export type FtsTable = typeof ftsTables[number]

const derive: Record<FtsTable, (key: string) => string> = {
  notes_fts: spacedWords,
  notes_fts_tri: key => key,
  notes_fts_bigram: runGrams,
}

export interface SearchSource {
  seq: number
  title: string
  body: string
  tags: string | null
}

export function indexNote(sql: SqlStorage, { seq, title, body, tags }: SearchSource): void {
  const keys = [title, body, tags ?? ''].map(searchKey)
  for (const table of ftsTables) {
    sql.exec(`DELETE FROM ${table} WHERE rowid = ?`, seq)
    sql.exec(`INSERT INTO ${table} (rowid, title, body, tags) VALUES (?, ?, ?, ?)`, seq, ...keys.map(derive[table]))
  }
  sql.exec('UPDATE notes SET title_key = ?, search_version = ?, lang = ? WHERE seq = ?', keys[0]!, SEARCH_VERSION, langOf(`${title}\n${body}`), seq)
}

export function indexStaleNotes(sql: SqlStorage): number {
  const stale = sql.exec<SearchSource & Record<string, SqlStorageValue>>(
    'SELECT seq, title, body, tags FROM notes WHERE search_version < ?',
    SEARCH_VERSION,
  ).toArray()
  for (const row of stale)
    indexNote(sql, row)
  return stale.length
}
