import type { NoteType } from '../markdown/note'
import type { RankedList } from './fuse'
import type { KeywordPlan } from './query'
import { nearestNotes } from '../semantic/vectors'
import { boost, RANKING, reciprocalRankFusion, searchWeight } from './fuse'
import { escapeLike, keywordTerms, lexKeywords, LIKE_ESCAPE, plainKeywords } from './query'

export const subSearchTypes = ['lex', 'vec', 'hyde'] as const

export interface SubSearch {
  type: typeof subSearchTypes[number]
  query: string
}

// A plain query is keyword and vector search of the same text. Typed searches give one vector for each vec and hyde item, in order,
// or no vectors when the embedding failed: then each vec and hyde item searches its text with the plain keyword rules.
export type SearchRequest
  = | { query: string, vector?: Float32Array }
    | { searches: readonly SubSearch[], vectors: readonly Float32Array[] }

export interface SearchPlan {
  keyword: { plan: KeywordPlan, weight: number }[]
  vectors: { vector: Float32Array, weight: number }[]
  exact: string[]
  snippetTerms: string[]
}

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
  now?: number
}

const LIST_LIMIT = 50
const VECTOR_LIST_LIMIT = 100
const BM25_WEIGHTS = '4.0, 1.0, 2.0'
const NO_FILTER: NoteFilter = { where: '1', params: [] }

function cleanQuery(rawQuery: string): string {
  return rawQuery.replace(/\p{Cc}/gu, ' ').trim()
}

export function searchPlan(request: SearchRequest): SearchPlan {
  const plan: SearchPlan = {
    keyword: [],
    vectors: [],
    exact: [],
    snippetTerms: [],
  }
  if ('query' in request) {
    const query = cleanQuery(request.query)
    if (query.length === 0)
      return plan
    const keywords = plainKeywords(query)
    plan.keyword.push({ plan: keywords, weight: 1 })
    if (request.vector)
      plan.vectors.push({ vector: request.vector, weight: 1 })
    plan.exact.push(query)
    plan.snippetTerms.push(...keywords.snippetTerms)
    return plan
  }
  let vectorAt = 0
  request.searches.forEach(({ type, query: raw }, position) => {
    const weight = searchWeight(position)
    const vector = type === 'lex'
      ? undefined
      : request.vectors[vectorAt++]
    const query = cleanQuery(raw)
    if (query.length === 0)
      return
    if (type === 'lex') {
      const keywords = lexKeywords(query)
      plan.keyword.push({ plan: keywords, weight })
      plan.exact.push(query)
      plan.snippetTerms.push(...keywords.snippetTerms)
      return
    }
    if (vector) {
      plan.vectors.push({ vector, weight })
      if (type === 'vec')
        plan.snippetTerms.push(...keywordTerms(query))
      return
    }
    const keywords = plainKeywords(query)
    plan.keyword.push({ plan: keywords, weight })
    plan.snippetTerms.push(...keywords.snippetTerms)
  })
  return plan
}

function bm25Ids(sql: SqlStorage, table: 'notes_fts' | 'notes_fts_tri', fragments: string[], filter: NoteFilter, titleOnly: boolean): string[] {
  if (fragments.length === 0)
    return []
  const expression = fragments.join(' OR ')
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

function excluding(filter: NoteFilter, { excludeWord, excludeTrigram, excludeSubstring }: KeywordPlan): NoteFilter {
  const parts = [
    filter,
    ...(excludeWord.length > 0
      ? [
          {
            where: 'notes.seq NOT IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?)',
            params: [
              excludeWord.join(' OR '),
            ],
          },
        ]
      : []),
    ...(excludeTrigram.length > 0
      ? [
          {
            where: 'notes.seq NOT IN (SELECT rowid FROM notes_fts_tri WHERE notes_fts_tri MATCH ?)',
            params: [
              excludeTrigram.join(' OR '),
            ],
          },
        ]
      : []),
    ...excludeSubstring.map(text => ({
      where: 'instr(lower(notes.title), lower(?)) = 0 AND instr(lower(notes.body), lower(?)) = 0',
      params: [
        text,
        text,
      ],
    })),
  ]
  return {
    where: parts.map(part => `(${part.where})`).join(' AND '),
    params: parts.flatMap(part => part.params),
  }
}

function keywordLists(sql: SqlStorage, plan: KeywordPlan, filter: NoteFilter, titleOnly: boolean): string[][] {
  const scoped = excluding(filter, plan)
  return [
    bm25Ids(sql, 'notes_fts', plan.word, scoped, titleOnly),
    bm25Ids(sql, 'notes_fts_tri', plan.trigram, scoped, titleOnly),
    titleLikeIds(sql, plan.titleLike, scoped),
  ]
}

interface CandidateRow extends Record<string, SqlStorageValue> {
  id: string
  title: string
  type: NoteType
  pinned: number
  updated_at: string
  exact: number
}

export function searchNotes(sql: SqlStorage, plan: SearchPlan, options: SearchOptions = {}): SearchHit[] {
  const { limit = 20, filter = NO_FILTER, titleOnly = false, now = Date.now() } = options
  if (plan.keyword.length === 0 && plan.vectors.length === 0)
    return []

  const vectorHits = nearestNotes(sql, plan.vectors.map(({ vector }) => vector), filter, VECTOR_LIST_LIMIT)
    .map(hits => hits.filter(hit => hit.score >= RANKING.vectorMinScore))
  const keywordRuns = plan.keyword.map(({ plan: keywords, weight }) => ({
    weight,
    lists: keywordLists(sql, keywords, filter, titleOnly),
  }))
  const lists: RankedList[] = [
    ...keywordRuns.flatMap(({ weight, lists }) => lists.map(ids => ({ ids, weight: RANKING.keyword * weight }))),
    ...vectorHits.map((hits, at) => ({
      ids: hits.map(hit => hit.id),
      weight: RANKING.vector * plan.vectors[at]!.weight,
    })),
  ]
  const scores = reciprocalRankFusion(lists)
  const keywordIds = new Set(keywordRuns.flatMap(({ lists }) => lists.flat()))
  const bestChunks = new Map<string, VectorHit>()
  for (const hit of vectorHits.flat()) {
    const known = bestChunks.get(hit.id)
    if (!known || hit.score > known.score)
      bestChunks.set(hit.id, hit)
  }
  const rows = sql.exec<CandidateRow>(
    `SELECT id, title, type, pinned, updated_at,
       (title COLLATE NOCASE IN (SELECT value FROM json_each(?1)) OR topic_key COLLATE NOCASE IN (SELECT value FROM json_each(?1))) AS exact
     FROM notes
     WHERE (id IN (SELECT value FROM json_each(?2))
         OR title COLLATE NOCASE IN (SELECT value FROM json_each(?1))
         OR topic_key COLLATE NOCASE IN (SELECT value FROM json_each(?1)))
       AND (${filter.where})`,
    JSON.stringify(plan.exact),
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
        chunk: bestChunks.get(row.id)?.chunk ?? null,
      }
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
}
