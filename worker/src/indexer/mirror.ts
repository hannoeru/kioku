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

/**
 * Writes the note's mirror unless the object at its key already holds this
 * version or a newer one of the same note. Each put is conditional on the
 * etag that the version check saw, so a concurrent writer cannot slip in
 * between the check and the put.
 */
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

/** Deletes the object at `path` only if it is still this note's mirror. */
export async function deleteMirrorAt(bucket: R2Bucket, vault: string, path: string, noteId: string): Promise<void> {
  const key = mirrorKey(vault, path)
  const existing = await bucket.head(key)
  if (existing?.customMetadata?.id === noteId)
    await bucket.delete(key)
}

/** Deletes every mirror object of the note, wherever earlier paths left one. */
export async function deleteNoteMirrors(bucket: R2Bucket, vault: string, noteId: string): Promise<void> {
  const keys: string[] = []
  let cursor: string | undefined
  do {
    const page = await bucket.list({
      prefix: mirrorPrefix(vault),
      cursor,
      limit: LIST_PAGE,
      include: ['customMetadata'],
    })
    for (const object of page.objects) {
      if (object.customMetadata?.id === noteId)
        keys.push(object.key)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor)
  if (keys.length > 0)
    await bucket.delete(keys)
}
