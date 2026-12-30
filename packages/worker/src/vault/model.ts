import type { MirrorNote } from '../markdown/note'
import { z } from 'zod'
import { noteStatuses, noteTypes } from '../markdown/note'

export type { IndexJob } from '../indexer/consumer'
export type { NoteStatus, NoteType } from '../markdown/note'

export interface Actor {
  clientId: string
  clientName: string
  clientDomain?: string
  tokenId?: string
  githubId: number
}

export type Note = MirrorNote & { content_hash: string }

export const NOTE_BODY_MAX_BYTES = 64 * 1024

export const actorSchema = z.strictObject({
  clientId: z.string().min(1).max(512),
  clientName: z.string().min(1).max(512),
  clientDomain: z.string().min(1).max(253).optional(),
  tokenId: z.string().min(1).max(128).optional(),
  githubId: z.int().positive(),
})

export const noteTypeSchema = z.enum(noteTypes)
export const noteStatusSchema = z.enum(noteStatuses)

export const titleSchema = z.string().trim().min(1).max(300)
// eslint-disable-next-line no-control-regex -- OpenAI function calling refuses \p{Cc} in a tool schema, so the control characters are spelled out.
const tagSchema = z.string().trim().min(1).max(64).regex(/^[^\s"\\\x00-\x1F\x7F-\x9F]+$/, 'a tag has no whitespace, quotes or backslashes')
export const tagsSchema = z.array(tagSchema).max(32)
export const topicKeySchema = z.string().trim().min(1).max(200)
/** Spaces (U+0020 and the ideographic U+3000) are allowed inside a segment so that Obsidian file names keep their names. The refused characters are the ones Windows refuses in file names. https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file */
const refusedInSegment = /[\p{Cc}\\:*?"<>|]|[^\S \u3000]/u

export const notePathSchema = z.string().max(300).refine(
  path => path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..' && segment.trim() === segment && !refusedInSegment.test(segment)),
  'path must be relative segments joined by "/", without empty, "." or ".." segments, without a space at the start or end of a segment, without whitespace other than spaces, and without \\ : * ? " < > |',
)
export const sourceSchema = z.record(z.string().max(64), z.union([
  z.string().max(2000),
  z.number(),
  z.boolean(),
]))
