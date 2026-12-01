import type { FoldersParams } from './inputs'
import type { NoteSummary, SummaryRow } from './recall'
import { combine, noteFilters, SORTS, SUMMARY_COLUMNS, toSummary } from './recall'

export const FOLDERS_NOTES_MAX = 5_000

interface SqlQuery {
  query: string
  params: SqlStorageValue[]
}

export interface FoldersResult {
  items: NoteSummary[]
  collections: string[]
  total: number
  truncated: boolean
}

export function foldersQueries(input: FoldersParams): { count: SqlQuery, list: SqlQuery } {
  const sort = SORTS[input.sort]
  const filter = combine(noteFilters(input))
  return {
    count: {
      query: `SELECT count(*) AS total FROM notes WHERE ${filter.where}`,
      params: filter.params,
    },
    list: {
      query: `SELECT ${SUMMARY_COLUMNS} FROM notes WHERE ${filter.where}
     ORDER BY ${sort.column} ${sort.direction}, id ${sort.direction} LIMIT ?`,
      params: [
        ...filter.params,
        FOLDERS_NOTES_MAX,
      ],
    },
  }
}

export function listFolders(sql: SqlStorage, input: FoldersParams): FoldersResult {
  const { count, list } = foldersQueries(input)
  const { total } = sql.exec<{ total: number }>(count.query, ...count.params).one()
  const items = sql.exec<SummaryRow>(list.query, ...list.params).toArray().map(toSummary)
  const collections = sql.exec<{ name: string }>(
    'SELECT name FROM collections ORDER BY name',
  ).toArray().map(row => row.name)
  return {
    items,
    collections,
    total,
    truncated: total > items.length,
  }
}
