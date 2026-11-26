import type { NoteType } from '../markdown/note'
import type { RankedList } from './fuse'
import { nearestNotes } from '../semantic/vectors'
import { boost, RANKING, reciprocalRankFusion } from './fuse'
import { codePointLength, escapeLike, keywordTerms, LIKE_ESCAPE, MIN_TRIGRAM_LENGTH, toMatchExpression } from './query'

export interface SearchHit {
  id: string
  title: string
  score: number
  exact: boolean
  keyword: boolean
  chunk: number | null
}

export interface VectorHit {
  id: string
  score: number
  chunk: number
}

export interface NoteFilter {
  where: string
  params: SqlStorageValue[]
}

export interface SearchOptions {
  limit?: number
  filter?: NoteFilter
  titleOnly?: boolean
  keyword?: boolean
  vector?: Float32Array
  now?: number
}

const LIST_LIMIT = 50
const VECTOR_LIST_LIMIT = 100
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
  const terms = keywordTerms(query)
  const isShort = (term: string) => codePointLength(term) < MIN_TRIGRAM_LENGTH
  return [
    bm25Ids(sql, 'notes_fts', terms, filter, titleOnly),
    bm25Ids(sql, 'notes_fts_tri', terms.filter(term => !isShort(term)), filter, titleOnly),
    titleLikeIds(sql, terms.filter(isShort), filter),
  ]
}

function cleanQuery(rawQuery: string): string {
  return rawQuery.replace(/\p{Cc}/gu, ' ').trim()
}

interface CandidateRow extends Record<string, SqlStorageValue> {
  id: string
  title: string
  type: NoteType
  pinned: number
  updated_at: string
  exact: number
}

export function searchNotes(sql: SqlStorage, rawQuery: string, options: SearchOptions = {}): SearchHit[] {
  const { limit = 20, filter = NO_FILTER, titleOnly = false, keyword = true, vector, now = Date.now() } = options
  const query = cleanQuery(rawQuery)
  if (query.length === 0)
    return []

  const vectorHits = vector
    ? nearestNotes(sql, vector, filter, VECTOR_LIST_LIMIT).filter(hit => hit.score >= RANKING.vectorMinScore)
    : []
  const keywordLists = keyword
    ? rankedLists(sql, query, filter, titleOnly)
    : []
  const lists: RankedList[] = [
    ...keywordLists.map(ids => ({ ids, weight: RANKING.keyword })),
    {
      ids: vectorHits.map(hit => hit.id),
      weight: RANKING.vector,
    },
  ]
  const scores = reciprocalRankFusion(lists)
  const keywordIds = new Set(keywordLists.flat())
  const chunks = new Map(vectorHits.map(hit => [hit.id, hit.chunk]))
  const rows = sql.exec<CandidateRow>(
    `SELECT id, title, type, pinned, updated_at,
       (?1 AND (title = ?2 COLLATE NOCASE OR topic_key = ?2 COLLATE NOCASE)) AS exact
     FROM notes
     WHERE (id IN (SELECT value FROM json_each(?3)) OR (?1 AND (title = ?2 COLLATE NOCASE OR topic_key = ?2 COLLATE NOCASE)))
       AND (${filter.where})`,
    Number(keyword),
    query,
    JSON.stringify([
      ...scores.keys(),
    ]),
    ...filter.params,
  ).toArray()

  return rows
    .map((row) => {
      const exact = row.exact === 1
      const fused = (scores.get(row.id) ?? 0) + (exact
        ? RANKING.exactMatch
        : 0)
      return {
        id: row.id,
        title: row.title,
        score: fused * boost({ type: row.type, pinned: row.pinned === 1, updated_at: row.updated_at }, now),
        exact,
        keyword: exact || keywordIds.has(row.id),
        chunk: chunks.get(row.id) ?? null,
      }
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
}
