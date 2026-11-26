import type { NoteType } from '../markdown/note'

export const RANKING = {
  rrfK: 5,
  keyword: 1,
  vector: 4,
  exactMatch: 1,
  vectorMinScore: 0.4,
  firstSearch: 2,
  pinned: 1.2,
  recency: {
    types: ['event', 'task'] as readonly NoteType[],
    halfLifeDays: 30,
    floor: 0.5,
  },
}

// Typed searches: the agent puts its strongest search first, so the lists of the first item count more.
export function searchWeight(position: number): number {
  return position === 0
    ? RANKING.firstSearch
    : 1
}

export interface RankedList {
  ids: string[]
  weight: number
}

export function reciprocalRankFusion(lists: RankedList[], k = RANKING.rrfK): Map<string, number> {
  const scores = new Map<string, number>()
  for (const { ids, weight } of lists) {
    ids.forEach((id, index) => {
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + index + 1))
    })
  }
  return scores
}

export interface BoostedNote {
  type: NoteType
  pinned: boolean
  updated_at: string
}

const DAY_MS = 86_400_000

export function boost(note: BoostedNote, now: number): number {
  let factor = note.pinned
    ? RANKING.pinned
    : 1
  const { types, halfLifeDays, floor } = RANKING.recency
  if (types.includes(note.type)) {
    const ageDays = Math.max(0, now - Date.parse(note.updated_at)) / DAY_MS
    factor *= floor + (1 - floor) * 0.5 ** (ageDays / halfLifeDays)
  }
  return factor
}
