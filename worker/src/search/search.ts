import { reciprocalRankFusion } from './fuse'
import { codePointLength, escapeLike, LIKE_ESCAPE, MIN_TRIGRAM_LENGTH, splitTerms, toMatchExpression } from './query'

export interface SearchHit {
  id: string
  title: string
  score: number
  exactTitle: boolean
}

export interface NoteFilter {
  where: string
  params: SqlStorageValue[]
}

export interface SearchOptions {
  limit?: number
  filter?: NoteFilter
  titleOnly?: boolean
}

const LIST_LIMIT = 50
const BM25_WEIGHTS = '4.0, 1.0, 2.0'
const NO_FILTER: NoteFilter = { where: '1', params: [] }

function bm25Ids(sql: SqlStorage, table: 'notes_fts' | 'notes_fts_tri', terms: string[], filter: NoteFilter, titleOnly: boolean): string[] {
  if (terms.length === 0)
    return []
  const expression = toMatchExpression(terms)
  return sql.exec<{ id: string }>(
    `SELECT notes.id AS id FROM ${table}
     JOIN notes ON notes.seq = ${table}.rowid
     WHERE ${table} MATCH ? AND (${filter.where})
     ORDER BY bm25(${table}, ${BM25_WEIGHTS}), notes.id
     LIMIT ?`,
    titleOnly
      ? `title : (${expression})`
      : expression,
    ...filter.params,
    LIST_LIMIT,
  ).toArray().map(row => row.id)
}

function titleLikeIds(sql: SqlStorage, terms: string[], filter: NoteFilter): string[] {
  if (terms.length === 0)
    return []
  const where = terms.map(() => `title LIKE ? ESCAPE '${LIKE_ESCAPE}'`).join(' OR ')
  const prefix = `${escapeLike(terms[0]!)}%`
  return sql.exec<{ id: string }>(
    `SELECT id FROM notes WHERE (${where}) AND (${filter.where})
     ORDER BY title LIKE ? ESCAPE '${LIKE_ESCAPE}' DESC, length(title), id
     LIMIT ?`,
    ...terms.map(term => `%${escapeLike(term)}%`),
    ...filter.params,
    prefix,
    LIST_LIMIT,
  ).toArray().map(row => row.id)
}

function rankedLists(sql: SqlStorage, query: string, filter: NoteFilter, titleOnly: boolean): string[][] {
  if (codePointLength(query) < MIN_TRIGRAM_LENGTH) {
    return [
      titleLikeIds(sql, [query], filter),
    ]
  }
  const terms = splitTerms(query)
  const isShort = (term: string) => codePointLength(term) < MIN_TRIGRAM_LENGTH
  return [
    bm25Ids(sql, 'notes_fts', terms, filter, titleOnly),
    bm25Ids(sql, 'notes_fts_tri', terms.filter(term => !isShort(term)), filter, titleOnly),
    titleLikeIds(sql, terms.filter(isShort), filter),
  ]
}

export function cleanQuery(rawQuery: string): string {
  return rawQuery.replace(/\p{Cc}/gu, ' ').trim()
}

export function searchNotes(sql: SqlStorage, rawQuery: string, options: SearchOptions = {}): SearchHit[] {
  const { limit = 20, filter = NO_FILTER, titleOnly = false } = options
  const query = cleanQuery(rawQuery)
  if (query.length === 0)
    return []

  const scores = reciprocalRankFusion(rankedLists(sql, query, filter, titleOnly))
  const exactIds = new Set(
    sql.exec<{ id: string }>(
      `SELECT id FROM notes WHERE title = ? COLLATE NOCASE AND (${filter.where})`,
      query,
      ...filter.params,
    ).toArray().map(row => row.id),
  )
  for (const id of exactIds) {
    if (!scores.has(id))
      scores.set(id, 0)
  }

  const titles = new Map(
    sql.exec<{ id: string, title: string }>(
      `SELECT id, title FROM notes WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([
        ...scores.keys(),
      ]),
    ).toArray().map(row => [row.id, row.title]),
  )

  return [...scores]
    .map(([id, score]) => ({
      id,
      title: titles.get(id)!,
      score,
      exactTitle: exactIds.has(id),
    }))
    .sort((a, b) => Number(b.exactTitle) - Number(a.exactTitle) || b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
}
