import type { NoteType } from '../../src/markdown/note'
import type { SubSearch } from '../../src/search/search'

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
  'short_zh',
  'variant_zh',
  'negative',
] as const
export type QueryKind = typeof queryKinds[number]

export interface EvalQuery {
  id: string
  kind: QueryKind
  query: string
  relevant: string[]
  /** The typed searches that an agent could write for the query. They are written from the query alone, without the wording of the notes. https://github.com/hannoeru/kioku/blob/main/docs/eval.md */
  searches: SubSearch[]
}

export const lex = (query: string): SubSearch => ({ type: 'lex', query })
export const vec = (query: string): SubSearch => ({ type: 'vec', query })
export const hyde = (query: string): SubSearch => ({ type: 'hyde', query })

export interface DedupProbe {
  id: string
  title: string
  body: string
  type: NoteType
  existing: string
  duplicate: boolean
}
