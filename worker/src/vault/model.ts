import type { MirrorNote } from '../markdown/note'
import { z } from 'zod'
import { noteStatuses, noteTypes } from '../markdown/note'

export type { IndexJob } from '../indexer/consumer'
export type { NoteStatus, NoteType } from '../markdown/note'

export interface Actor {
  clientId: string
  tokenId?: string
  githubId: number
}

type JsonLeaf = string | number | boolean | null
type Json1 = JsonLeaf | JsonLeaf[] | { [key: string]: JsonLeaf }
type Json2 = JsonLeaf | Json1[] | { [key: string]: Json1 }
type Json3 = JsonLeaf | Json2[] | { [key: string]: Json2 }
// A recursive JSON type through the Durable Object RPC stub types fails with TS2589, so RPC results use JSON four levels deep. It stays assignable to MirrorNote.
export type RpcJson = JsonLeaf | Json3[] | { [key: string]: Json3 }

export type VaultMirrorNote = Omit<MirrorNote, 'source' | 'frontmatter'> & {
  source: RpcJson | null
  frontmatter: Record<string, RpcJson>
}

export type Note = VaultMirrorNote & { content_hash: string }

export const NOTE_BODY_MAX_BYTES = 64 * 1024

export const actorSchema = z.strictObject({
  clientId: z.string().min(1).max(512),
  tokenId: z.string().min(1).max(128).optional(),
  githubId: z.int().positive(),
})

export const noteTypeSchema = z.enum(noteTypes)
export const noteStatusSchema = z.enum(noteStatuses)

export const titleSchema = z.string().trim().min(1).max(300)
export const tagSchema = z.string().trim().min(1).max(64).regex(/^[^\s"\\\p{Cc}]+$/u, 'a tag has no whitespace, quotes or backslashes')
export const tagsSchema = z.array(tagSchema).max(32)
export const topicKeySchema = z.string().trim().min(1).max(200)
export const notePathSchema = z.string().max(300).refine(
  path => path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..' && !/[\p{Cc}\s]/u.test(segment)),
  'path must be relative segments joined by "/", without empty, "." or ".." segments or whitespace',
)
export const sourceSchema = z.record(z.string().max(64), z.union([
  z.string().max(2000),
  z.number(),
  z.boolean(),
]))
