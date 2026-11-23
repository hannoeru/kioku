import { z } from 'zod'
import { extraSchema } from '../markdown/note'
import { bodySchema, forgetReasonSchema, noteIdSchema, versionSchema } from './inputs'
import { notePathSchema, noteTypeSchema, tagsSchema, titleSchema, topicKeySchema } from './model'

export const syncedFileInputSchema = z.strictObject({
  id: noteIdSchema.nullable(),
  base_version: versionSchema.nullable(),
  tracked: z.boolean(),
  path: notePathSchema,
  fields: z.strictObject({
    title: titleSchema,
    type: noteTypeSchema,
    tags: tagsSchema,
    topic_key: topicKeySchema.nullable(),
    pinned: z.boolean(),
  }),
  extra_frontmatter: extraSchema,
  body: bodySchema,
})

export const syncedRemoveInputSchema = z.strictObject({
  id: noteIdSchema,
  base_version: versionSchema,
  reason: forgetReasonSchema,
})
