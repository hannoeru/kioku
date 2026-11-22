import type { MirrorNote } from '../markdown/note'
import { renderNote } from '../markdown/note'

const CAS_ATTEMPTS = 5
const LIST_PAGE = 1000

export function mirrorPrefix(vault: string): string {
  return `notes/${vault}/`
}

export function mirrorKey(vault: string, path: string): string {
  return `${mirrorPrefix(vault)}${path}.md`
}

export async function writeMirror(bucket: R2Bucket, vault: string, note: MirrorNote): Promise<'written' | 'current'> {
  const key = mirrorKey(vault, note.path)
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const existing = await bucket.head(key)
    if (existing?.customMetadata?.id === note.id && Number(existing.customMetadata.version) >= note.version)
      return 'current'
    const written = await bucket.put(key, renderNote(note), {
      onlyIf: existing
        ? { etagMatches: existing.etag }
        : new Headers({ 'If-None-Match': '*' }),
      customMetadata: {
        id: note.id,
        version: String(note.version),
      },
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    })
    if (written)
      return 'written'
  }
  throw new Error(`mirror write to ${key} lost ${CAS_ATTEMPTS} races in a row`)
}

export async function deleteOwnMirrorAt(bucket: R2Bucket, vault: string, path: string, noteId: string): Promise<void> {
  const key = mirrorKey(vault, path)
  const existing = await bucket.head(key)
  if (existing?.customMetadata?.id === noteId)
    await bucket.delete(key)
}

export interface MirrorObject {
  id: string | undefined
  version: number
  etag: string
}

export async function listMirrors(bucket: R2Bucket, vault: string): Promise<Map<string, MirrorObject>> {
  const found = new Map<string, MirrorObject>()
  let cursor: string | undefined
  do {
    const page = await bucket.list({
      prefix: mirrorPrefix(vault),
      cursor,
      limit: LIST_PAGE,
      include: ['customMetadata'],
    })
    for (const object of page.objects) {
      found.set(object.key, {
        id: object.customMetadata?.id,
        version: Number(object.customMetadata?.version),
        etag: object.etag,
      })
    }
    cursor = page.truncated
      ? page.cursor
      : undefined
  } while (cursor)
  return found
}

export async function deleteNoteMirrors(bucket: R2Bucket, vault: string, noteId: string): Promise<void> {
  const keys = [
    ...await listMirrors(bucket, vault),
  ].filter(([, mirror]) => mirror.id === noteId).map(([key]) => key)
  if (keys.length > 0)
    await bucket.delete(keys)
}
