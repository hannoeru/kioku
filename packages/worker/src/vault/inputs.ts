import type { SubSearch } from '../search/search'
import { z } from 'zod'
import { DERIVED_LIMITS } from '../markdown/derived'
import { extraSchema } from '../markdown/note'
import { subSearchTypes } from '../search/search'
import { EMBEDDING_DIMENSIONS } from '../semantic/embed'
import { unitVector } from '../semantic/vectors'
import { editOpSchema } from './edit-ops'
import { notePathSchema, noteStatusSchema, noteTypeSchema, sourceSchema, tagsSchema, titleSchema, topicKeySchema } from './model'

export const INVALID_INPUT = 'invalid input:'

export const noteIdSchema = z.ulid()

export function oneOrMany<T extends z.ZodType>(item: T) {
  return z.union([
    item,
    z.array(item).min(1),
  ])
}

function asList<T extends z.ZodType>(item: T) {
  return oneOrMany(item).transform(value => (Array.isArray(value)
    ? value
    : [value]) as z.output<T>[])
}

export const bodySchema = z.string()
export const editOpsSchema = z.array(editOpSchema).min(1).max(50)
export const versionSchema = z.int().positive().max(2_147_483_647)
export const refsSchema = z.array(z.string().trim().min(1).max(400)).min(1).max(50)
export const pathPrefixSchema = z.string().min(1).max(300)
export const listCursorSchema = z.string().max(1000)
export const listLimitSchema = z.int().min(1).max(100)
export const searchQuerySchema = z.string().min(1).max(1000)
export const searchTagsSchema = z.array(z.string().min(1).max(64)).max(16)
export const sinceSchema = z.iso.datetime({ offset: true })
export const searchLimitSchema = z.int().min(1).max(50)
export const subSearchSchema = z.strictObject({
  type: z.enum(subSearchTypes),
  query: z.string().min(1).max(2000),
})
export const searchesSchema = z.array(subSearchSchema).min(1).max(10)
export const contextTopicSchema = z.string().trim().min(1).max(300)
export const contextDepthSchema = z.union([
  z.literal(1),
  z.literal(2),
])
export const timeframeSchema = z.string().regex(/^[1-9]\d{0,3}[hdw]$/u, 'timeframe is a count and a unit: h, d or w, such as 7d')
export const budgetTokensSchema = z.int().min(100).max(50_000)
export const forgetIdsSchema = z.array(noteIdSchema).min(1).max(50)
export const forgetModes = ['archive', 'delete'] as const
export const forgetReasonSchema = z.string().trim().min(1).max(500)
export const onDuplicateModes = ['return', 'create'] as const

export const queryVectorSchema = z.array(z.number()).length(EMBEDDING_DIMENSIONS).transform(unitVector)

export const writeInputSchema = z.strictObject({
  title: titleSchema,
  body: bodySchema,
  type: noteTypeSchema,
  tags: tagsSchema.default([]),
  path: notePathSchema.optional(),
  topic_key: topicKeySchema.optional(),
  supersedes: noteIdSchema.optional(),
  supersede_topic: z.boolean().default(false),
  on_duplicate: z.enum(onDuplicateModes).default('return'),
  source: sourceSchema.default({}),
  pinned: z.boolean().default(false),
  vector: queryVectorSchema.optional(),
  extra_frontmatter: extraSchema.default({}),
}).refine(input => !(input.supersedes && input.supersede_topic), 'use supersedes or supersede_topic, not both').refine(input => !input.supersede_topic || input.topic_key, 'supersede_topic needs a topic_key')

export const editInputSchema = z.strictObject({
  id: noteIdSchema,
  if_version: versionSchema,
  ops: editOpsSchema,
})

export const readGlobSchema = z.string().trim().min(1).max(300)
export const fromLineSchema = z.int().min(1).max(100_000)
export const maxLinesSchema = z.int().min(1).max(100_000)
export const readMaxBytesSchema = z.int().min(1_000).max(1_000_000)
export const READ_MAX_BYTES_DEFAULT = 50_000

export const readInputSchema = z.strictObject({
  refs: refsSchema.optional(),
  glob: readGlobSchema.optional(),
  include_links: z.boolean().default(true),
  version: z.int().positive().optional(),
  from_line: fromLineSchema.optional(),
  max_lines: maxLinesSchema.optional(),
  max_bytes: readMaxBytesSchema.default(READ_MAX_BYTES_DEFAULT),
}).refine(input => (input.refs === undefined) !== (input.glob === undefined), 'pass ids or glob, not both and not neither').refine(input => input.glob === undefined || input.version === undefined, 'version needs ids, not glob')

export const listSorts = ['updated', 'created', 'title'] as const

export const listInputSchema = z.strictObject({
  path_prefix: pathPrefixSchema.optional(),
  type: noteTypeSchema.optional(),
  status: asList(noteStatusSchema).default(['active']),
  since: sinceSchema.optional(),
  sort: z.enum(listSorts).default('updated'),
  cursor: listCursorSchema.optional(),
  limit: listLimitSchema.default(20),
})

export const graphInputSchema = z.strictObject({
  status: asList(noteStatusSchema).default(['active']),
  type: noteTypeSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  include_unresolved: z.boolean().default(false),
})

export const foldersInputSchema = z.strictObject({
  path_prefix: pathPrefixSchema.optional(),
  type: noteTypeSchema.optional(),
  status: asList(noteStatusSchema).default(['active']),
  sort: z.enum(listSorts).default('updated'),
})

export function semanticTexts(input: { query?: string, searches?: readonly SubSearch[] }): string[] {
  return input.query === undefined
    ? (input.searches ?? []).filter(item => item.type !== 'lex').map(item => item.query)
    : [input.query]
}

export const searchInputSchema = z.strictObject({
  query: searchQuerySchema.optional(),
  searches: searchesSchema.optional(),
  filters: z.strictObject({
    type: asList(noteTypeSchema).optional(),
    tags: searchTagsSchema.optional(),
    path_prefix: pathPrefixSchema.optional(),
    status: asList(noteStatusSchema).default(['active']),
    since: sinceSchema.optional(),
  }).default({
    status: ['active'],
  }),
  limit: searchLimitSchema.default(10),
  vectors: z.array(queryVectorSchema).max(10).default([]),
}).refine(input => (input.query === undefined) !== (input.searches === undefined), 'pass exactly one of query and searches').refine(input => input.vectors.length === 0 || input.vectors.length === semanticTexts(input).length, 'pass one query vector for each semantic text, or none')

export const contextInputSchema = z.strictObject({
  topic: contextTopicSchema.optional(),
  depth: contextDepthSchema.default(1),
  timeframe: timeframeSchema.default('7d'),
  budget_tokens: budgetTokensSchema.default(2000),
  vector: queryVectorSchema.optional(),
}).refine(input => input.topic !== undefined || input.vector === undefined, 'a query vector needs a topic')

export const forgetInputSchema = z.strictObject({
  ids: forgetIdsSchema,
  mode: z.enum(forgetModes),
  reason: forgetReasonSchema,
})

export const restoreInputSchema = z.strictObject({
  id: noteIdSchema,
  version: versionSchema,
  if_version: versionSchema,
})

export const unarchiveInputSchema = z.strictObject({
  id: noteIdSchema,
  if_version: versionSchema,
  reason: forgetReasonSchema.optional(),
})

export const unarchiveManyInputSchema = z.strictObject({
  ids: forgetIdsSchema,
  reason: forgetReasonSchema.optional(),
})

export const auditInputSchema = z.strictObject({
  note_id: noteIdSchema.optional(),
  cursor: listCursorSchema.optional(),
  limit: listLimitSchema.default(50),
})

export const applyDerivedInputSchema = z.strictObject({
  noteId: noteIdSchema,
  version: z.int().positive(),
  observations: z.array(z.strictObject({
    category: z.string().min(1).max(DERIVED_LIMITS.label),
    text: z.string().max(DERIVED_LIMITS.text),
    tags: z.array(z.string().min(1).max(DERIVED_LIMITS.label)).max(DERIVED_LIMITS.items),
  })).max(DERIVED_LIMITS.items),
  links: z.array(z.strictObject({
    rel: z.string().min(1).max(DERIVED_LIMITS.label),
    to_title: z.string().min(1).max(DERIVED_LIMITS.label),
    context: z.string().max(DERIVED_LIMITS.text).nullable(),
  })).max(DERIVED_LIMITS.items),
})

export type WriteInput = z.input<typeof writeInputSchema>
export type EditInput = z.input<typeof editInputSchema>
export type ReadInput = z.input<typeof readInputSchema>
export type ListInput = z.input<typeof listInputSchema>
export type SearchInput = z.input<typeof searchInputSchema>
export type ContextInput = z.input<typeof contextInputSchema>
export type ForgetInput = z.input<typeof forgetInputSchema>
export type RestoreInput = z.input<typeof restoreInputSchema>
export type UnarchiveInput = z.input<typeof unarchiveInputSchema>
export type UnarchiveManyInput = z.input<typeof unarchiveManyInputSchema>
export type AuditInput = z.input<typeof auditInputSchema>
export type GraphInput = z.input<typeof graphInputSchema>
export type FoldersInput = z.input<typeof foldersInputSchema>

export type ListParams = z.output<typeof listInputSchema>
export type SearchParams = z.output<typeof searchInputSchema>
export type ContextParams = z.output<typeof contextInputSchema>
export type AuditParams = z.output<typeof auditInputSchema>
export type GraphParams = z.output<typeof graphInputSchema>
export type FoldersParams = z.output<typeof foldersInputSchema>
