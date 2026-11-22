import type { AuditEntry, VersionSummary } from '../api/v1/contract'
import type { AuditParams } from './inputs'
import type { Actor } from './model'

const VERSION_IN_SUMMARY = /^\S+ v(\d+)\b/u
const CURSOR = /^[1-9]\d{0,15}$/u

interface VersionRow extends Record<string, SqlStorageValue> {
  version: number
  created_at: string
  actor: string
}

interface AuditRow extends Record<string, SqlStorageValue> {
  id: number
  at: string
  op: string
  note_id: string | null
  actor_client: string
  actor_name: string | null
  token_id: string | null
  summary: string
}

export function versionSummaries(sql: SqlStorage, noteId: string): VersionSummary[] {
  const summaries = new Map<number, string>()
  for (const row of sql.exec<{ summary: string }>(
    `SELECT summary FROM audit WHERE note_id = ? AND op NOT LIKE '%\\_rejected' ESCAPE '\\' ORDER BY id`,
    noteId,
  )) {
    const version = VERSION_IN_SUMMARY.exec(row.summary)?.[1]
    if (version !== undefined && !summaries.has(Number(version)))
      summaries.set(Number(version), row.summary)
  }
  return sql.exec<VersionRow>(
    'SELECT version, created_at, actor FROM note_versions WHERE note_id = ? ORDER BY version DESC',
    noteId,
  ).toArray().map((row) => {
    const actor = JSON.parse(row.actor) as Actor
    return {
      version: row.version,
      created_at: row.created_at,
      actor: actor.clientId,
      actor_name: actor.clientName,
      summary: summaries.get(row.version) ?? '',
    }
  })
}

export function auditPage(sql: SqlStorage, { note_id, cursor, limit }: AuditParams): { items: AuditEntry[], next_cursor: string | null } {
  if (cursor !== undefined && !CURSOR.test(cursor))
    throw new Error('invalid cursor: pass the next_cursor of an earlier audit call')
  const where = [
    ...(note_id === undefined
      ? []
      : ['note_id = ?']),
    ...(cursor === undefined
      ? []
      : ['id < ?']),
  ]
  const rows = sql.exec<AuditRow>(
    `SELECT id, at, op, note_id, actor_client, actor_name, token_id, summary FROM audit
     ${where.length > 0
        ? `WHERE ${where.join(' AND ')}`
        : ''} ORDER BY id DESC LIMIT ?`,
    ...(note_id === undefined
      ? []
      : [note_id]),
    ...(cursor === undefined
      ? []
      : [
          Number(cursor),
        ]),
    limit + 1,
  ).toArray()
  const items = rows.slice(0, limit)
  return {
    items,
    next_cursor: rows.length > limit
      ? String(items.at(-1)!.id)
      : null,
  }
}
