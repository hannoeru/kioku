import type { NoteStatus, NoteType } from '../markdown/note'
import type { GraphParams } from './inputs'

export const GRAPH_NODES_MAX = 5_000

export interface GraphNode {
  id: string
  title: string
  path: string
  type: NoteType
  status: NoteStatus
  collection: string | null
  degree: number
}

export interface GraphEdge {
  from: string
  to: string
}

export interface GraphUnresolved {
  title: string
  from: string[]
}

export interface Graph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  unresolved: GraphUnresolved[]
  truncated: boolean
}

interface NoteRow extends Record<string, SqlStorageValue> {
  id: string
  title: string
  path: string
  type: NoteType
  status: NoteStatus
}

function noteFilter({ status, type, path_prefix }: GraphParams): { where: string, args: SqlStorageValue[] } {
  const clauses = [`status IN (${status.map(() => '?').join(', ')})`]
  const args: SqlStorageValue[] = [...status]
  if (type !== undefined) {
    clauses.push('type = ?')
    args.push(type)
  }
  if (path_prefix !== undefined) {
    clauses.push('substr(path, 1, length(?)) = ?')
    args.push(path_prefix, path_prefix)
  }
  return {
    where: clauses.join(' AND '),
    args,
  }
}

function degrees(edges: GraphEdge[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { from, to } of edges) {
    counts.set(from, (counts.get(from) ?? 0) + 1)
    counts.set(to, (counts.get(to) ?? 0) + 1)
  }
  return counts
}

function collectionOfPath(path: string, collections: Set<string>): string | null {
  const slash = path.indexOf('/')
  const top = slash < 0
    ? null
    : path.slice(0, slash)
  return top !== null && collections.has(top)
    ? top
    : null
}

// The notes that match the filters with the links between them. Above GRAPH_NODES_MAX notes (or unresolved titles), the most linked stay.
export function buildGraph(sql: SqlStorage, params: GraphParams): Graph {
  const { where, args } = noteFilter(params)
  const rows = sql.exec<NoteRow>(`SELECT id, title, path, type, status FROM notes WHERE ${where}`, ...args).toArray()
  const allEdges = sql.exec<{ from_id: string, to_id: string }>(
    `WITH picked AS (SELECT id FROM notes WHERE ${where})
     SELECT DISTINCT from_id, to_id FROM links
     WHERE to_id IS NOT NULL AND from_id <> to_id AND from_id IN (SELECT id FROM picked) AND to_id IN (SELECT id FROM picked)`,
    ...args,
  ).toArray().map(row => ({ from: row.from_id, to: row.to_id }))

  const allDegrees = degrees(allEdges)
  const ranked = rows.sort((a, b) => (allDegrees.get(b.id) ?? 0) - (allDegrees.get(a.id) ?? 0) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  const kept = ranked.slice(0, GRAPH_NODES_MAX)
  const keptIds = new Set(kept.map(row => row.id))
  const edges = allEdges.filter(edge => keptIds.has(edge.from) && keptIds.has(edge.to))
  const keptDegrees = degrees(edges)
  const collections = new Set(sql.exec<{ name: string }>('SELECT name FROM collections').toArray().map(row => row.name))
  const nodes = kept.map(row => ({
    ...row,
    collection: collectionOfPath(row.path, collections),
    degree: keptDegrees.get(row.id) ?? 0,
  })).sort((a, b) => b.degree - a.degree)

  const unresolved = params.include_unresolved
    ? unresolvedLinks(sql, where, args, keptIds)
    : []
  return {
    nodes,
    edges,
    unresolved: unresolved.slice(0, GRAPH_NODES_MAX),
    truncated: rows.length > kept.length || unresolved.length > GRAPH_NODES_MAX,
  }
}

// Link targets without a note, grouped without case like the title match of a link, most linked first.
function unresolvedLinks(sql: SqlStorage, where: string, args: SqlStorageValue[], keptIds: Set<string>): GraphUnresolved[] {
  const groups = new Map<string, { title: string, from: Set<string> }>()
  const rows = sql.exec<{ to_title: string, from_id: string }>(
    `WITH picked AS (SELECT id FROM notes WHERE ${where})
     SELECT to_title, from_id FROM links WHERE to_id IS NULL AND from_id IN (SELECT id FROM picked) ORDER BY seq`,
    ...args,
  )
  for (const row of rows) {
    if (!keptIds.has(row.from_id))
      continue
    const key = row.to_title.toLowerCase()
    const group = groups.get(key) ?? {
      title: row.to_title,
      from: new Set(),
    }
    group.from.add(row.from_id)
    groups.set(key, group)
  }
  return [
    ...groups.values(),
  ]
    .map(group => ({
      title: group.title,
      from: [...group.from],
    }))
    .sort((a, b) => b.from.length - a.from.length || a.title.localeCompare(b.title))
}
