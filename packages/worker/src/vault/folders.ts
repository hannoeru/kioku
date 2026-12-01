import type { NoteFilter } from '../search/search'
import type { FoldersParams } from './inputs'
import type { NoteSummary, SummaryRow } from './recall'
import { combine, pathPrefixFilter, SORTS, SUMMARY_COLUMNS, toSummary } from './recall'

export const FOLDERS_NOTES_MAX = 5_000

export interface FoldersResult {
  items: NoteSummary[]
  collections: string[]
  total: number
  truncated: boolean
}

export function listFolders(sql: SqlStorage, input: FoldersParams): FoldersResult {
  const sort = SORTS[input.sort]
  const filters: NoteFilter[] = [
    {
      where: 'notes.status IN (SELECT value FROM json_each(?))',
      params: [
        JSON.stringify(input.status),
      ],
    },
  ]
  if (input.type !== undefined) {
    filters.push({
      where: 'notes.type = ?',
      params: [input.type],
    })
  }
  if (input.path_prefix !== undefined)
    filters.push(pathPrefixFilter(input.path_prefix))
  const filter = combine(filters)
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
