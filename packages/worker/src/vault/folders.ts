import type { FoldersParams } from './inputs'
import type { NoteSummary, SummaryRow } from './recall'
import { combine, noteFilters, SORTS, SUMMARY_COLUMNS, toSummary } from './recall'

export const FOLDERS_NOTES_MAX = 5_000

export interface FoldersResult {
  items: NoteSummary[]
  collections: string[]
  total: number
  truncated: boolean
}

export function listFolders(sql: SqlStorage, input: FoldersParams): FoldersResult {
  const sort = SORTS[input.sort]
  const filter = combine(noteFilters(input))
  const { total } = sql.exec<{ total: number }>(
    `SELECT count(*) AS total FROM notes WHERE ${filter.where}`,
    ...filter.params,
  ).one()
  const items = sql.exec<SummaryRow>(
    `SELECT ${SUMMARY_COLUMNS} FROM notes WHERE ${filter.where}
     ORDER BY ${sort.column} ${sort.direction}, id ${sort.direction} LIMIT ?`,
    ...filter.params,
    FOLDERS_NOTES_MAX,
  ).toArray().map(toSummary)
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
