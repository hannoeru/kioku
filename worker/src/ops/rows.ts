import type { RowPage, SnapshotTable } from './model'

const ROW_BATCH = 500
const PAGE_BYTES = 4 * 1024 * 1024
const encoder = new TextEncoder()

type Row = Record<string, SqlStorageValue> & { rowid_: number }

export function rowPage(sql: SqlStorage, table: SnapshotTable, after: number | null): RowPage {
  const lines: string[] = []
  let bytes = 0
  let cursor = after ?? 0
  for (;;) {
    const rows = sql.exec<Row>(`SELECT rowid AS rowid_, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`, cursor, ROW_BATCH).toArray()
    for (const { rowid_, ...row } of rows) {
      const line = `${JSON.stringify(row)}\n`
      lines.push(line)
      bytes += line.length
      cursor = rowid_
      if (bytes >= PAGE_BYTES) {
        return {
          data: encoder.encode(lines.join('')),
          rows: lines.length,
          next: cursor,
        }
      }
    }
    if (rows.length < ROW_BATCH) {
      return {
        data: encoder.encode(lines.join('')),
        rows: lines.length,
        next: null,
      }
    }
  }
}
