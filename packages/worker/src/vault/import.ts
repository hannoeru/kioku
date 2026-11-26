import type { JsonValue, MirrorNote, NoteType } from '../markdown/note'
import { parse } from 'yaml'
import { z } from 'zod'
import { extraSchema, fixedKeys, jsonSchema, noteTypes, parseNoteFile } from '../markdown/note'
import { noteIdSchema, queryVectorSchema } from './inputs'
import { notePathSchema, noteStatusSchema, noteTypeSchema, tagsSchema, titleSchema, topicKeySchema } from './model'
import { slugify } from './text'

export const importFormats = ['kioku', 'basic-memory', 'obsidian'] as const
export type ImportFormat = typeof importFormats[number]

export interface ImportFile {
  path: string
  content: string
}

export interface MarkdownNote {
  title: string
  body: string
  type: NoteType
  tags: string[]
  path: string
  extra_frontmatter: Record<string, JsonValue>
  source: Record<string, string>
}

export type ImportCandidate
  = | { format: 'kioku', note: MirrorNote }
    | { format: 'basic-memory' | 'obsidian', note: MarkdownNote }

export type ImportNoteResult
  = | { status: 'created' | 'unchanged', id: string }
    | { status: 'skipped', reason: 'tombstoned' | 'rejected' | 'duplicate', message: string }

const isoSchema = z.iso.datetime({ offset: true })

export const kiokuNoteSchema = z.strictObject({
  id: noteIdSchema,
  title: titleSchema,
  type: noteTypeSchema,
  tags: tagsSchema,
  path: notePathSchema,
  topic_key: topicKeySchema.nullable(),
  status: noteStatusSchema,
  version: z.int().positive(),
  supersedes: noteIdSchema.nullable(),
  superseded_by: noteIdSchema.nullable(),
  pinned: z.boolean(),
  source: jsonSchema.nullable(),
  created_at: isoSchema,
  updated_at: isoSchema,
  extra_frontmatter: extraSchema,
  body: z.string(),
})

export const importNoteInputSchema = z.discriminatedUnion('format', [
  z.strictObject({
    format: z.literal('kioku'),
    note: kiokuNoteSchema,
  }),
  z.strictObject({
    format: z.enum(['basic-memory', 'obsidian']),
    note: z.strictObject({
      title: titleSchema,
      body: z.string(),
      type: noteTypeSchema,
      tags: tagsSchema,
      path: notePathSchema,
      extra_frontmatter: extraSchema,
      source: z.record(z.string(), z.string().max(2000)),
    }),
    on_duplicate: z.enum(['return', 'create']),
    vector: queryVectorSchema.optional(),
  }),
])

export type ImportNoteInput = z.input<typeof importNoteInputSchema>

const typeAliases: Record<string, NoteType> = {
  meeting: 'event',
  todo: 'task',
}

const OPEN = '---\n'

function splitFrontmatter(text: string): { data: Record<string, unknown>, body: string } {
  if (!text.startsWith(OPEN))
    return { data: {}, body: text }
  const close = text.indexOf('\n---\n', OPEN.length - 1)
  const end = close === -1 && text.endsWith('\n---')
    ? text.length - 4
    : close
  if (end === -1)
    throw new Error('the frontmatter has no closing --- line')
  const data: unknown = parse(text.slice(OPEN.length, end + 1))
  if (data !== null && (typeof data !== 'object' || Array.isArray(data)))
    throw new Error('the frontmatter is not a YAML mapping')
  const rest = text.slice(end + 5)
  return {
    data: (data ?? {}) as Record<string, unknown>,
    body: rest.startsWith('\n')
      ? rest.slice(1)
      : rest,
  }
}

function fileStem(path: string): string {
  return (path.split('/').at(-1) ?? path).replace(/\.md$/iu, '')
}

function derivedPath(path: string): string {
  return path.replace(/\.md$/iu, '').split('/').filter(Boolean).map(slugify).join('/')
}

function mapType(value: unknown): { type: NoteType, original?: JsonValue } {
  if (value === undefined || value === null)
    return { type: 'note' }
  const key = String(value).trim().toLowerCase()
  const type = (noteTypes as readonly string[]).includes(key)
    ? key as NoteType
    : typeAliases[key] ?? 'note'
  return type === key
    ? { type }
    : { type, original: value as JsonValue }
}

function mapTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.map(String)
    : typeof value === 'string' || typeof value === 'number'
      ? String(value).split(/[,\s]+/u)
      : []
  return [
    ...new Set(raw.map(tag => tag.trim().replace(/^#+/u, '').replace(/\s+/gu, '-')).filter(Boolean)),
  ]
}

function mapMarkdown(file: ImportFile, format: 'basic-memory' | 'obsidian', data: Record<string, unknown>, body: string): MarkdownNote {
  const { title, type, tags, permalink, ...rest } = data
  const mappedType = mapType(type)
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rest)) {
    extra[fixedKeys.has(key)
      ? `original_${key}`
      : key] = value
  }
  if (permalink !== undefined)
    extra.permalink = permalink
  if (mappedType.original !== undefined)
    extra.original_type = mappedType.original
  const parsedExtra = extraSchema.safeParse(extra)
  if (!parsedExtra.success)
    throw new Error('the frontmatter has values that are not JSON, such as .inf or .nan')
  const permalinkPath = typeof permalink === 'string' && notePathSchema.safeParse(permalink).success
    ? permalink
    : undefined
  return {
    title: typeof title === 'string' && title.trim()
      ? title.trim()
      : fileStem(file.path),
    body,
    type: mappedType.type,
    tags: mapTags(tags),
    path: permalinkPath ?? derivedPath(file.path),
    extra_frontmatter: parsedExtra.data,
    source: { import: format, file: file.path },
  }
}

// A collection file: the frontmatter title, else the first "# " heading, else the file name; the frontmatter tags; the body without frontmatter.
export function parseCollectionFile(path: string, content: string): { title: string, body: string, tags: string[] } {
  const { data, body } = splitFrontmatter(content.replace(/\r\n?/gu, '\n'))
  const heading = /^# (.+)$/mu.exec(body)?.[1]?.trim()
  return {
    title: typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : heading || fileStem(path),
    body,
    tags: mapTags(data.tags),
  }
}

export function detectFormat(data: Record<string, unknown>): ImportFormat {
  if ('id' in data && 'version' in data)
    return 'kioku'
  return 'permalink' in data
    ? 'basic-memory'
    : 'obsidian'
}

export function parseImportFile(file: ImportFile): ImportCandidate {
  const text = file.content.replace(/\r\n?/gu, '\n')
  const { data, body } = splitFrontmatter(text)
  const format = detectFormat(data)
  if (format === 'kioku') {
    let note: MirrorNote
    try {
      note = parseNoteFile(file.content)
    }
    catch (error) {
      throw new Error(`the file has Kioku id and version fields but is not a Kioku note file: ${error instanceof z.ZodError
        ? z.prettifyError(error)
        : (error as Error).message}`)
    }
    const parsed = kiokuNoteSchema.safeParse(note)
    if (!parsed.success)
      throw new Error(`the Kioku note is not valid: ${z.prettifyError(parsed.error)}`)
    return { format, note: parsed.data }
  }
  return {
    format,
    note: mapMarkdown(file, format, data, body),
  }
}
