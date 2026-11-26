import type { MirrorNote } from '../markdown/note'
import type { ChangedFile, SyncAction, SyncedFileInput, SyncFile, SyncIssue } from './model'
import { z } from 'zod'
import { parseImportFile } from '../vault/import'
import { NOTE_BODY_MAX_BYTES, notePathSchema } from '../vault/model'
import { syncedFileInputSchema } from '../vault/synced'

type Issue = Omit<SyncIssue, 'commit' | 'at'>

const NOTE_FILE = /\.md$/u
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

// Kioku reads only `*.md` files outside dot folders, and never the README.md that GitHub adds to a new repository.
export function isNoteFile(path: string): boolean {
  return NOTE_FILE.test(path) && path !== 'README.md' && !path.split('/').some(segment => segment.startsWith('.'))
}

function notePathOf(file: string): string {
  return file.replace(NOTE_FILE, '')
}

function skip(path: string, reason: Issue['reason'], message: string): SyncAction {
  return {
    kind: 'skip',
    issue: { path, reason, message },
  }
}

function upsert(change: { path: string, blob_sha: string }, row: SyncFile | undefined, moved?: SyncFile): SyncAction {
  if (row?.blob_sha === change.blob_sha)
    return { kind: 'echo', path: change.path }
  if (!notePathSchema.safeParse(notePathOf(change.path)).success)
    return skip(change.path, 'invalid', 'the file name is not a valid note path: a folder or file name must not start or end with a space or hold \\ : * ? " < > |')
  return {
    kind: 'apply',
    path: change.path,
    blob_sha: change.blob_sha,
    note_id: (moved ?? row)?.note_id ?? null,
    ...(moved && { previous_path: moved.path }),
  }
}

// The inbound rules, before any blob is read. `files` is the sync state; `changes` is the diff from the synced commit to the new head.
// A tracked file that moved is applied to its note at the new path, also when the content changed in the same push.
// Archives come last: an added file with the same `id` moves the note first.
export function planInbound(files: readonly SyncFile[], changes: readonly ChangedFile[]): SyncAction[] {
  const rows = new Map(files.map(row => [row.path, row]))
  const actions = changes.flatMap((change): SyncAction[] => {
    const from = change.status === 'renamed'
      ? change.previous_path!
      : change.path
    const tracked = change.status === 'removed' || change.status === 'renamed'
      ? rows.get(from)
      : undefined
    if (change.status === 'removed' || (change.status === 'renamed' && !isNoteFile(change.path))) {
      return tracked && isNoteFile(from)
        ? [
            { kind: 'archive', path: from, note_id: tracked.note_id },
          ]
        : []
    }
    if (!isNoteFile(change.path))
      return []
    return [
      upsert(change, rows.get(change.path), tracked && isNoteFile(from)
        ? tracked
        : undefined),
    ]
  })
  return [
    ...actions.filter(action => action.kind !== 'archive'),
    ...actions.filter(action => action.kind === 'archive'),
  ]
}

export type ParsedFile
  = | { kind: 'input', input: SyncedFileInput }
    | { kind: 'skip', issue: Issue }

function fieldsOf(note: MirrorNote): SyncedFileInput['fields'] {
  return {
    title: note.title,
    type: note.type,
    tags: note.tags,
    topic_key: note.topic_key,
    pinned: note.pinned,
  }
}

// Turns one blob into the vault RPC input. `path` comes from the file location, never from the frontmatter, and the
// sync state's note wins over the frontmatter `id`.
export function parseSyncedFile(action: Extract<SyncAction, { kind: 'apply' }>, bytes: Uint8Array): ParsedFile {
  const fail = (reason: Issue['reason'], message: string): ParsedFile => ({
    kind: 'skip',
    issue: { path: action.path, reason, message },
  })
  if (bytes.byteLength > NOTE_BODY_MAX_BYTES)
    return fail('too_large', `the file is ${bytes.byteLength} bytes; the limit is ${NOTE_BODY_MAX_BYTES}. Split it into linked notes.`)
  let text: string
  try {
    text = decoder.decode(bytes).replace(/\r\n?/gu, '\n')
  }
  catch {
    return fail('invalid', 'the file is not UTF-8 text')
  }
  let candidate
  try {
    candidate = parseImportFile({ path: action.path, content: text })
  }
  catch (error) {
    return fail('invalid', (error as Error).message)
  }
  const input = candidate.format === 'kioku'
    ? {
        id: action.note_id ?? candidate.note.id,
        fields: fieldsOf(candidate.note),
        extra_frontmatter: candidate.note.extra_frontmatter,
        body: candidate.note.body,
      }
    : {
        id: action.note_id,
        fields: {
          title: candidate.note.title,
          type: candidate.note.type,
          tags: candidate.note.tags,
          topic_key: null,
          pinned: false,
        },
        extra_frontmatter: candidate.note.extra_frontmatter,
        body: candidate.note.body,
      }
  const parsed = syncedFileInputSchema.safeParse({
    ...input,
    path: notePathOf(action.path),
  })
  return parsed.success
    ? { kind: 'input', input: parsed.data }
    : fail('invalid', z.prettifyError(parsed.error))
}
