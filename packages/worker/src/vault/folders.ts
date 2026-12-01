import type { NoteStatus, NoteType } from '../markdown/note'
import type { NoteLang } from '../search/key'
import type { FoldersParams } from './inputs'

export const FOLDERS_NOTES_MAX = 5_000

export interface FolderNoteSummary {
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  pinned: boolean
  lang: NoteLang | null
  created_at: string
  updated_at: string
}

export interface FoldersResult {
  items: FolderNoteSummary[]
  collections: string[]
  total: number
  truncated: boolean
}

interface FolderNoteRow extends Record<string, SqlStorageValue> {
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  pinned: number
  lang: NoteLang | null
  created_at: string
  updated_at: string
}

const FOLDER_COLUMNS = 'id, title, type, path, status, pinned, lang, created_at, updated_at'

const SORTS = {
  updated: { column: 'updated_at', direction: 'DESC' },
  created: { column: 'created_at', direction: 'DESC' },
  title: { column: 'title COLLATE NOCASE', direction: 'ASC' },
} as const

function noteFilter(input: FoldersParams): { where: string, params: SqlStorageValue[] } {
  const clauses = ['notes.status IN (SELECT value FROM json_each(?))']
  const params: SqlStorageValue[] = [
    JSON.stringify(input.status),
  ]
  if (input.type !== undefined) {
    clauses.push('notes.type = ?')
    params.push(input.type)
  }
  if (input.path_prefix !== undefined) {
    clauses.push('substr(notes.path, 1, length(?)) = ?')
    params.push(input.path_prefix, input.path_prefix)
  }
  return {
    where: clauses.map(clause => `(${clause})`).join(' AND '),
    params,
  }
}

export function listFolders(sql: SqlStorage, input: FoldersParams): FoldersResult {
  const sort = SORTS[input.sort]
  const filter = noteFilter(input)
  const { total } = sql.exec<{ total: number }>(
    `SELECT count(*) AS total FROM notes WHERE ${filter.where}`,
    ...filter.params,
  ).one()
  const rows = sql.exec<FolderNoteRow>(
    `SELECT ${FOLDER_COLUMNS} FROM notes WHERE ${filter.where}
     ORDER BY ${sort.column} ${sort.direction}, id ${sort.direction} LIMIT ?`,
    ...filter.params,
    FOLDERS_NOTES_MAX,
  ).toArray()
  const items: FolderNoteSummary[] = rows.map(({ pinned, ...rest }) => ({
    ...rest,
    pinned: pinned === 1,
  }))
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
