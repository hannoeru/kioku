import { Document, isCollection, parse } from 'yaml'
import { z } from 'zod'

export const noteTypes = [
  'fact',
  'decision',
  'preference',
  'instruction',
  'event',
  'person',
  'project',
  'note',
  'task',
] as const
export const noteStatuses = ['active', 'superseded', 'archived'] as const

export type NoteType = typeof noteTypes[number]
export type NoteStatus = typeof noteStatuses[number]
type JsonLeaf = string | number | boolean | null
type Json1 = JsonLeaf | JsonLeaf[] | { [key: string]: JsonLeaf }
type Json2 = JsonLeaf | Json1[] | { [key: string]: Json1 }
type Json3 = JsonLeaf | Json2[] | { [key: string]: Json2 }
/** A recursive JSON type through the Durable Object RPC stub types fails with TS2589, so the static type stops four levels deep. Deeper runtime values stay intact. https://github.com/microsoft/TypeScript/issues/34933 */
export type JsonValue = JsonLeaf | Json3[] | { [key: string]: Json3 }

export const jsonSchema = z.json() as z.ZodType<JsonValue>

export interface MirrorNote {
  id: string
  title: string
  type: NoteType
  tags: string[]
  path: string
  topic_key: string | null
  status: NoteStatus
  version: number
  supersedes: string | null
  superseded_by: string | null
  pinned: boolean
  source: JsonValue | null
  created_at: string
  updated_at: string
  extra_frontmatter: Record<string, JsonValue>
  body: string
}

const frontmatterSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  type: z.enum(noteTypes),
  tags: z.array(z.string()),
  path: z.string().min(1),
  topic_key: z.string().nullable().default(null),
  status: z.enum(noteStatuses),
  version: z.int().positive(),
  supersedes: z.string().nullable().default(null),
  superseded_by: z.string().nullable().default(null),
  pinned: z.boolean(),
  source: jsonSchema.nullable().default(null),
  created_at: z.string(),
  updated_at: z.string(),
})

export const fixedKeys: ReadonlySet<string> = new Set(Object.keys(frontmatterSchema.shape))
export const extraSchema = z.record(z.string(), jsonSchema)

const OPEN = '---\n'
const CLOSE = '\n---\n'

export function renderNote(note: MirrorNote): string {
  const { body, extra_frontmatter } = note
  const values = new Map<string, unknown>(Object.entries(note))
  const fields: Record<string, unknown> = {}
  for (const key of fixedKeys) {
    const value = values.get(key)
    if (value !== null && value !== undefined)
      fields[key] = value
  }
  for (const [key, value] of Object.entries(extra_frontmatter)) {
    if (!fixedKeys.has(key))
      fields[key] = value
  }
  const doc = new Document(fields)
  for (const key of ['tags', 'source']) {
    const node = doc.get(key, true)
    if (isCollection(node))
      node.flow = true
  }
  return `${OPEN}${doc.toString({ lineWidth: 0, flowCollectionPadding: false })}---\n\n${body}`
}

export function parseNoteFile(text: string): MirrorNote {
  if (!text.startsWith(OPEN))
    throw new Error('note file must start with a --- frontmatter line')
  const close = text.indexOf(CLOSE, OPEN.length - 1)
  if (close === -1)
    throw new Error('note file has no closing --- frontmatter line')
  const data: unknown = parse(text.slice(OPEN.length, close + 1))
  const fixed = frontmatterSchema.parse(data)
  const rest = Object.fromEntries(Object.entries(data as object).filter(([key]) => !fixedKeys.has(key)))
  const afterFence = text.slice(close + CLOSE.length)
  return {
    ...fixed,
    extra_frontmatter: extraSchema.parse(rest),
    body: afterFence.startsWith('\n')
      ? afterFence.slice(1)
      : afterFence,
  }
}
