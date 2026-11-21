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

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index])
}

export function editOps(base: NoteFields, draft: NoteFields): EditOp[] {
  const frontmatter: Omit<Extract<EditOp, { op: 'set_frontmatter' }>, 'op'> = {}
  if (draft.title !== base.title)
    frontmatter.title = draft.title
  if (draft.type !== base.type)
    frontmatter.type = draft.type
  if (!sameTags(draft.tags, base.tags))
    frontmatter.tags = draft.tags
  if (draft.path !== base.path)
    frontmatter.path = draft.path
  if (draft.topic_key !== base.topic_key)
    frontmatter.topic_key = draft.topic_key
  if (draft.pinned !== base.pinned)
    frontmatter.pinned = draft.pinned

  const ops: EditOp[] = []
  if (Object.keys(frontmatter).length > 0)
    ops.push({ op: 'set_frontmatter', ...frontmatter })
  if (draft.body !== base.body) {
    ops.push(base.body === ''
      ? { op: 'append', text: draft.body }
      : { op: 'find_replace', find: base.body, replace: draft.body })
  }
  return ops
}
