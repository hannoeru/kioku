import type { EditOp, Note, NoteType } from '../api/types'

export interface NoteFields {
  title: string
  type: NoteType
  tags: string[]
  path: string
  topic_key: string | null
  pinned: boolean
  body: string
}

type Field = keyof NoteFields
type Frontmatter = Omit<Extract<EditOp, { op: 'set_frontmatter' }>, 'op'>

const frontmatterFields = [
  'title',
  'type',
  'tags',
  'path',
  'topic_key',
  'pinned',
] as const satisfies Field[]

export const fieldLabels: Record<Field, string> = {
  title: 'title',
  type: 'type',
  tags: 'tags',
  path: 'path',
  topic_key: 'topic key',
  pinned: 'pinned',
  body: 'text',
}

export function noteFields(note: Note): NoteFields {
  return {
    title: note.title,
    type: note.type,
    tags: [...note.tags],
    path: note.path,
    topic_key: note.topic_key,
    pinned: note.pinned,
    body: note.body,
  }
}

function sameValue(a: NoteFields[Field], b: NoteFields[Field]): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((tag, index) => tag === b[index])
  return a === b
}

export function changedFields(base: NoteFields, draft: NoteFields): Field[] {
  return [...frontmatterFields, 'body' as const].filter(field => !sameValue(base[field], draft[field]))
}

export function editOps(base: NoteFields, draft: NoteFields): EditOp[] {
  const changed = changedFields(base, draft)
  const frontmatter: Frontmatter = Object.fromEntries(
    frontmatterFields.filter(field => changed.includes(field)).map(field => [field, draft[field]]),
  )
  const ops: EditOp[] = []
  if (Object.keys(frontmatter).length > 0)
    ops.push({ op: 'set_frontmatter', ...frontmatter })
  if (changed.includes('body')) {
    ops.push(base.body === ''
      ? { op: 'append', text: draft.body }
      : { op: 'find_replace', find: base.body, replace: draft.body })
  }
  return ops
}

// Puts the owner's changes since `original` on top of `current`, so fields that only someone else changed keep their new values.
export function rebaseDraft(original: NoteFields, draft: NoteFields, current: NoteFields): NoteFields {
  const mine = Object.fromEntries(changedFields(original, draft).map(field => [field, draft[field]]))
  return {
    ...current,
    ...mine,
  }
}
