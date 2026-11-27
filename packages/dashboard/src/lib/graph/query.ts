import type { LocationQuery } from 'vue-router'
import type { GraphParams, NoteStatus } from '../../api/types'
import type { GraphFilters } from './model'
import { noteStatuses, noteTypes } from '../../api/types'
import { cleanQuery, queryChoice, queryText } from '../route-query'
import { colorModes } from './model'

const depths = ['1', '2', '3'] as const

// The filters live in the address, so a graph can be bookmarked and shared: the defaults are left out.
export function parseGraphQuery(query: LocationQuery): GraphFilters {
  const status = (queryText(query.status) ?? '').split(',').filter((value): value is NoteStatus => noteStatuses.includes(value as NoteStatus))
  return {
    q: queryText(query.q),
    type: queryChoice(query.type, noteTypes),
    status: status.length > 0
      ? [
          ...new Set(status),
        ]
      : undefined,
    folder: queryText(query.folder),
    orphans: query.orphans !== 'hide',
    unresolved: query.unresolved === 'show',
    color: queryChoice(query.color, colorModes) ?? 'type',
    focus: queryText(query.focus),
    depth: Number(queryChoice(query.depth, depths) ?? 1),
  }
}

export function graphQuery(filters: GraphFilters): LocationQuery {
  const status = filters.status?.join(',')
  return cleanQuery({
    q: filters.q,
    type: filters.type,
    status: status === 'active'
      ? undefined
      : status,
    folder: filters.folder,
    orphans: filters.orphans ? undefined : 'hide',
    unresolved: filters.unresolved ? 'show' : undefined,
    color: filters.color === 'type'
      ? undefined
      : filters.color,
    focus: filters.focus,
    depth: filters.focus && filters.depth !== 1
      ? String(filters.depth)
      : undefined,
  })
}

// The part of the filters that the server applies.
export function graphParams(filters: GraphFilters): GraphParams {
  return {
    status: filters.status,
    type: filters.type,
    path_prefix: filters.folder,
    include_unresolved: filters.unresolved || undefined,
  }
}
