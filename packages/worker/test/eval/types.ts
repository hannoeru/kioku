import type { NoteType } from '../../src/markdown/note'

export interface EvalNote {
  path: string
  title: string
  type: NoteType
  body: string
  tags?: string[]
  topic_key?: string
  supersedes?: string
}

export const queryKinds = [
  'exact',
  'paraphrase',
  'cross_lingual',
  'short_ja',
  'negative',
] as const
export type QueryKind = typeof queryKinds[number]

export interface EvalQuery {
  id: string
  kind: QueryKind
  query: string
  relevant: string[]
}

export interface DedupProbe {
  id: string
  title: string
  body: string
  type: NoteType
  existing: string
  duplicate: boolean
}
