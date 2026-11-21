import { z } from 'zod'
import { editOpSchema } from './edit-ops'
import { notePathSchema, noteStatusSchema, noteTypeSchema, sourceSchema, tagsSchema, titleSchema, topicKeySchema } from './model'

const noteId = z.ulid()

function oneOrMany<T extends z.ZodType>(item: T) {
  return z.union([
    item,
    z.array(item).min(1),
  ]).transform(value => (Array.isArray(value)
    ? value
    : [value]) as z.output<T>[])
}

export const writeInputSchema = z.strictObject({
  title: titleSchema,
  body: z.string(),
  type: noteTypeSchema,
  tags: tagsSchema.default([]),
  path: notePathSchema.optional(),
  topic_key: topicKeySchema.optional(),
  supersedes: noteId.optional(),
  supersede_topic: z.boolean().default(false),
  on_duplicate: z.enum(['return', 'create']).default('return'),
  source: sourceSchema.default({}),
  pinned: z.boolean().default(false),
}).refine(input => !(input.supersedes && input.supersede_topic), 'use supersedes or supersede_topic, not both').refine(input => !input.supersede_topic || input.topic_key, 'supersede_topic needs a topic_key')

export const editInputSchema = z.strictObject({
  id: noteId,
  if_version: z.int().positive(),
  ops: z.array(editOpSchema).min(1).max(50),
})

export const readInputSchema = z.strictObject({
  refs: z.array(z.string().trim().min(1).max(400)).min(1).max(50),
  include_links: z.boolean().default(true),
  version: z.int().positive().optional(),
})

export const listSorts = ['updated', 'created', 'title'] as const

export const listInputSchema = z.strictObject({
  path_prefix: z.string().min(1).max(300).optional(),
  type: noteTypeSchema.optional(),
  status: noteStatusSchema.default('active'),
  sort: z.enum(listSorts).default('updated'),
  cursor: z.string().max(1000).optional(),
  limit: z.int().min(1).max(100).default(20),
})

export const searchInputSchema = z.strictObject({
  query: z.string().min(1).max(1000),
  filters: z.strictObject({
    type: oneOrMany(noteTypeSchema).optional(),
    tags: z.array(z.string().min(1).max(64)).max(16).optional(),
    path_prefix: z.string().min(1).max(300).optional(),
    status: oneOrMany(noteStatusSchema).default(['active']),
    since: z.iso.datetime({ offset: true }).optional(),
  }).default({
    status: ['active'],
  }),
  limit: z.int().min(1).max(50).default(10),
})

export const contextInputSchema = z.strictObject({
  topic: z.string().trim().min(1).max(300).optional(),
  depth: z.union([
    z.literal(1),
    z.literal(2),
  ]).default(1),
  timeframe: z.string().regex(/^[1-9]\d{0,3}[hdw]$/u, 'timeframe is a count and a unit: h, d or w, such as 7d').default('7d'),
  budget_tokens: z.int().min(100).max(50_000).default(2000),
})

export const forgetInputSchema = z.strictObject({
  ids: z.array(noteId).min(1).max(50),
  mode: z.enum(['archive', 'delete']),
  reason: z.string().trim().min(1).max(500),
})

export const applyDerivedInputSchema = z.strictObject({
  noteId,
  version: z.int().positive(),
  observations: z.array(z.strictObject({
    category: z.string().min(1).max(1000),
    text: z.string().max(64 * 1024),
    tags: z.array(z.string().min(1).max(1000)).max(10_000),
  })).max(10_000),
  links: z.array(z.strictObject({
    rel: z.string().min(1).max(1000),
    to_title: z.string().min(1).max(1000),
    context: z.string().max(64 * 1024).nullable(),
  })).max(10_000),
})

export type WriteInput = z.input<typeof writeInputSchema>
export type EditInput = z.input<typeof editInputSchema>
export type ReadInput = z.input<typeof readInputSchema>
export type ListInput = z.input<typeof listInputSchema>
export type SearchInput = z.input<typeof searchInputSchema>
export type ContextInput = z.input<typeof contextInputSchema>
export type ForgetInput = z.input<typeof forgetInputSchema>

export type WriteParams = z.output<typeof writeInputSchema>
export type ListParams = z.output<typeof listInputSchema>
export type SearchParams = z.output<typeof searchInputSchema>
export type ContextParams = z.output<typeof contextInputSchema>
