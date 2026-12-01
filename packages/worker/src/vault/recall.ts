import type { JsonValue } from '../markdown/note'
import type { NoteLang } from '../search/key'
import type { NoteFilter, SearchHit } from '../search/search'
import type { BodyLineSpan } from '../semantic/chunk'
import type { ReadOnly } from './collections'
import type { ContextParams, ListParams, SearchParams } from './inputs'
import type { NoteStatus, NoteType } from './model'
import { z } from 'zod'
import { searchNotes, searchPlan } from '../search/search'
import { snippetOf } from '../search/snippet'
import { chunkBody, estimateTokens } from '../semantic/chunk'
import { waitingForVectors } from './chunks'
import { readOnlyOf } from './collections'
import { listSorts } from './inputs'

export interface OutgoingLink { rel: string, to_id: string | null, to_title: string, to_path: string | null, context: string | null }
export interface IncomingLink { rel: string, from_id: string, from_title: string, from_path: string, context: string | null }

export function noteLinks(sql: SqlStorage, id: string): { outgoing: OutgoingLink[], incoming: IncomingLink[] } {
  const outgoing = sql.exec<{ rel: string, to_id: string | null, to_title: string, to_path: string | null, context: string | null }>(
    `SELECT links.rel, links.to_id, links.to_title, notes.path AS to_path, links.context
     FROM links LEFT JOIN notes ON notes.id = links.to_id
     WHERE links.from_id = ? ORDER BY links.seq`,
    id,
  ).toArray()
  const incoming = sql.exec<{ rel: string, from_id: string, from_title: string, from_path: string, context: string | null }>(
    `SELECT links.rel, links.from_id, notes.title AS from_title, notes.path AS from_path, links.context
     FROM links JOIN notes ON notes.id = links.from_id
     WHERE links.to_id = ? ORDER BY links.seq`,
    id,
  ).toArray()
  return { outgoing, incoming }
}

export interface NoteSummary {
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  tags: string[]
  pinned: boolean
  version: number
  created_at: string
  updated_at: string
  lang: NoteLang | null
}

export interface SummaryRow extends Record<string, SqlStorageValue> {
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  tags_json: string
  pinned: number
  version: number
  created_at: string
  updated_at: string
  lang: NoteLang | null
}

export const SUMMARY_COLUMNS = 'id, title, type, path, status, tags_json, pinned, version, created_at, updated_at, lang'

export function toSummary(row: SummaryRow): NoteSummary {
  const { tags_json, pinned, ...rest } = row
  return {
    ...rest,
    tags: JSON.parse(tags_json) as string[],
    pinned: pinned === 1,
  }
}

function pathPrefixFilter(prefix: string): NoteFilter {
  return {
    where: 'substr(notes.path, 1, length(?)) = ?',
    params: [prefix, prefix],
  }
}

export function noteFilters(input: { status: readonly NoteStatus[], type?: NoteType, path_prefix?: string }): NoteFilter[] {
  const filters: NoteFilter[] = [
    {
      where: 'notes.status IN (SELECT value FROM json_each(?))',
      params: [
        JSON.stringify(input.status),
      ],
    },
  ]
  if (input.type) {
    filters.push({
      where: 'notes.type = ?',
      params: [input.type],
    })
  }
  if (input.path_prefix)
    filters.push(pathPrefixFilter(input.path_prefix))
  return filters
}

export function combine(filters: NoteFilter[]): NoteFilter {
  return filters.length === 0
    ? { where: '1', params: [] }
    : {
        where: filters.map(filter => `(${filter.where})`).join(' AND '),
        params: filters.flatMap(filter => filter.params),
      }
}

const cursorSchema = z.tuple([
  z.enum(listSorts),
  z.string(),
  z.string(),
])

export const SORTS = {
  updated: {
    column: 'updated_at',
    field: 'updated_at',
    direction: 'DESC',
    compare: '<',
  },
  created: {
    column: 'created_at',
    field: 'created_at',
    direction: 'DESC',
    compare: '<',
  },
  title: {
    column: 'title COLLATE NOCASE',
    field: 'title',
    direction: 'ASC',
    compare: '>',
  },
} as const

function encodeCursor(sort: keyof typeof SORTS, value: string, id: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify([sort, value, id])))).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
}

function decodeCursor(cursor: string, sort: keyof typeof SORTS): [string, string] {
  try {
    const bytes = Uint8Array.from(atob(cursor.replace(/-/gu, '+').replace(/_/gu, '/')), char => char.charCodeAt(0))
    const [cursorSort, value, id] = cursorSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
    if (cursorSort === sort)
      return [value, id]
  }
  catch {}
  throw new Error('invalid cursor: pass the next_cursor of an earlier list call with the same sort')
}

export function listNotes(sql: SqlStorage, input: ListParams): { items: NoteSummary[], next_cursor: string | null } {
  const sort = SORTS[input.sort]
  const filters = noteFilters(input)
  if (input.since) {
    filters.push({
      where: 'notes.updated_at >= ?',
      params: [
        new Date(input.since).toISOString(),
      ],
    })
  }
  if (input.cursor) {
    const [value, id] = decodeCursor(input.cursor, input.sort)
    filters.push({
      where: `(${sort.column} ${sort.compare} ? OR (${sort.column} = ? AND id ${sort.compare} ?))`,
      params: [value, value, id],
    })
  }
  const filter = combine(filters)
  const rows = sql.exec<SummaryRow>(
    `SELECT ${SUMMARY_COLUMNS} FROM notes WHERE ${filter.where}
     ORDER BY ${sort.column} ${sort.direction}, id ${sort.direction} LIMIT ?`,
    ...filter.params,
    input.limit + 1,
  ).toArray()
  const items = rows.slice(0, input.limit).map(toSummary)
  const last = items.at(-1)
  const next_cursor = rows.length > input.limit && last
    ? encodeCursor(input.sort, last[sort.field], last.id)
    : null
  return { items, next_cursor }
}

export interface SearchResult {
  read_only: ReadOnly | null
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  updated_at: string
  score: number
  line: number
  snippet: string[]
  lang: NoteLang | null
}

export interface VaultSearch {
  results: SearchResult[]
  waiting_for_vectors: number
}

export function searchVault(sql: SqlStorage, input: SearchParams): VaultSearch {
  const { filters } = input
  const parts: NoteFilter[] = [
    {
      where: 'notes.status IN (SELECT value FROM json_each(?))',
      params: [
        JSON.stringify(filters.status),
      ],
    },
  ]
  if (filters.type) {
    parts.push({
      where: 'notes.type IN (SELECT value FROM json_each(?))',
      params: [
        JSON.stringify(filters.type),
      ],
    })
  }
  for (const tag of filters.tags ?? []) {
    parts.push({
      where: 'EXISTS (SELECT 1 FROM json_each(notes.tags_json) WHERE value = ?)',
      params: [tag],
    })
  }
  if (filters.path_prefix)
    parts.push(pathPrefixFilter(filters.path_prefix))
  if (filters.since) {
    parts.push({
      where: 'notes.updated_at >= ?',
      params: [
        new Date(filters.since).toISOString(),
      ],
    })
  }
  const plan = searchPlan(input.query === undefined
    ? { searches: input.searches!, vectors: input.vectors }
    : { query: input.query, vector: input.vectors[0] })
  const hits = searchNotes(sql, plan, {
    limit: input.limit,
    filter: combine(parts),
  })
  const waiting_for_vectors = plan.vectors.length > 0
    ? waitingForVectors(sql)
    : 0
  if (hits.length === 0)
    return { results: [], waiting_for_vectors }
  const rows = new Map(sql.exec<{ id: string, type: NoteType, path: string, status: NoteStatus, updated_at: string, body: string, lang: NoteLang | null }>(
    `SELECT id, type, path, status, updated_at, body, lang FROM notes WHERE id IN (SELECT value FROM json_each(?))`,
    JSON.stringify(hits.map(hit => hit.id)),
  ).toArray().map(row => [row.id, row]))
  const results = hits.map((hit) => {
    const { body, ...row } = rows.get(hit.id)!
    return {
      ...row,
      title: hit.title,
      read_only: readOnlyOf(sql, row.path),
      score: Math.round(hit.score * 10_000) / 10_000,
      ...snippetOf(body, plan.snippetTerms, bestChunkLines(sql, hit, body)),
    }
  })
  return { results, waiting_for_vectors }
}

function bestChunkLines(sql: SqlStorage, hit: SearchHit, body: string): BodyLineSpan | undefined {
  if (hit.keyword || hit.chunk === null)
    return undefined
  const text = sql.exec<{ text: string }>('SELECT text FROM chunks WHERE note_id = ? AND idx = ?', hit.id, hit.chunk).toArray()[0]?.text
  const chunk = chunkBody(body)[hit.chunk]
  return text && chunk?.text === text
    ? chunk.lines
    : undefined
}

export interface ContextItem {
  id: string
  title: string
  type: NoteType
  path: string
  version: number
  updated_at: string
  source: JsonValue | null
  text: string
  hop?: number
}

export interface ContextResult {
  pinned: ContextItem[]
  recent: ContextItem[]
  related: ContextItem[]
  budget_tokens: number
  used_tokens: number
  omitted: number
  token_estimate: 'CJK characters + other characters / 4'
}

const EXCERPT_CHARS = 600
const TOPIC_SEEDS = 5
const UNIT_MS = { h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const

interface ContextRow extends Record<string, SqlStorageValue> { id: string, title: string, type: NoteType, path: string, version: number, updated_at: string, source_json: string, body: string }

const CONTEXT_COLUMNS = 'id, title, type, path, version, updated_at, source_json, body'

function excerpt(body: string): string {
  const chars = [...body]
  return chars.length <= EXCERPT_CHARS
    ? body
    : `${chars.slice(0, EXCERPT_CHARS).join('')}…`
}

function neighbors(sql: SqlStorage, ids: string[]): string[] {
  return sql.exec<{ id: string }>(
    `SELECT DISTINCT neighbor AS id FROM (
       SELECT to_id AS neighbor FROM links WHERE from_id IN (SELECT value FROM json_each(?1)) AND to_id IS NOT NULL
       UNION SELECT from_id AS neighbor FROM links WHERE to_id IN (SELECT value FROM json_each(?1))
     ) JOIN notes ON notes.id = neighbor AND notes.status = 'active'
     ORDER BY notes.updated_at DESC, notes.id DESC`,
    JSON.stringify(ids),
  ).toArray().map(row => row.id)
}

export function buildContext(sql: SqlStorage, input: ContextParams, now = Date.now()): ContextResult {
  const unit = input.timeframe.at(-1) as keyof typeof UNIT_MS
  const since = new Date(now - Number(input.timeframe.slice(0, -1)) * UNIT_MS[unit]).toISOString()
  const rowsFor = (ids: string[]): ContextRow[] => {
    const byId = new Map(sql.exec<ContextRow>(
      `SELECT ${CONTEXT_COLUMNS} FROM notes WHERE id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids),
    ).toArray().map(row => [row.id, row]))
    return ids.flatMap(id => byId.get(id) ?? [])
  }

  const related: { row: ContextRow, hop: number }[] = []
  if (input.topic) {
    let frontier = searchNotes(sql, searchPlan({ query: input.topic, vector: input.vector }), {
      limit: TOPIC_SEEDS,
      filter: { where: `notes.status = 'active'`, params: [] },
      now,
    }).map(hit => hit.id)
    const seen = new Set(frontier)
    related.push(...rowsFor(frontier).map(row => ({ row, hop: 0 })))
    for (let hop = 1; hop <= input.depth && frontier.length > 0; hop++) {
      frontier = neighbors(sql, frontier).filter(id => !seen.has(id))
      frontier.forEach(id => seen.add(id))
      related.push(...rowsFor(frontier).map(row => ({ row, hop })))
    }
  }

  const result: ContextResult = {
    pinned: [],
    recent: [],
    related: [],
    budget_tokens: input.budget_tokens,
    used_tokens: 0,
    omitted: 0,
    token_estimate: 'CJK characters + other characters / 4',
  }
  const included = new Set<string>()
  let full = false
  const take = (section: ContextItem[], row: ContextRow, text: string, hop?: number) => {
    if (included.has(row.id))
      return
    if (full) {
      result.omitted++
      return
    }
    const item: ContextItem = {
      id: row.id,
      title: row.title,
      type: row.type,
      path: row.path,
      version: row.version,
      updated_at: row.updated_at,
      source: JSON.parse(row.source_json) as JsonValue | null,
      text,
      ...(hop !== undefined && { hop }),
    }
    const tokens = estimateTokens(JSON.stringify(item))
    if (result.used_tokens + tokens > input.budget_tokens) {
      full = true
      result.omitted++
      return
    }
    included.add(row.id)
    result.used_tokens += tokens
    section.push(item)
  }
  for (const row of sql.exec<ContextRow>(
    `SELECT ${CONTEXT_COLUMNS} FROM notes WHERE status = 'active' AND pinned = 1
     ORDER BY updated_at DESC, id DESC`,
  )) {
    take(result.pinned, row, row.body)
  }
  for (const row of sql.exec<ContextRow>(
    `SELECT ${CONTEXT_COLUMNS} FROM notes WHERE status = 'active' AND pinned = 0 AND updated_at >= ?
     ORDER BY updated_at DESC, id DESC`,
    since,
  )) {
    take(result.recent, row, excerpt(row.body))
  }
  related.forEach(({ row, hop }) => take(result.related, row, excerpt(row.body), hop))
  return result
}
