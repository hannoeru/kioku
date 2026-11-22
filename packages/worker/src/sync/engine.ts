import type { MirrorNote } from '../markdown/note'
import type { ChangedFile, NoteState, OutboundPlan, PendingNote, SyncAction, SyncedFileInput, SyncFile, SyncIssue } from './model'
import { z } from 'zod'
import { renderNote } from '../markdown/note'
import { parseImportFile } from '../vault/import'
import { NOTE_BODY_MAX_BYTES, notePathSchema } from '../vault/model'
import { syncedFileInputSchema } from '../vault/synced'

type Issue = Omit<SyncIssue, 'commit' | 'at'>

const NOTE_FILE = /\.md$/u
const CONFLICT_COPY = /\.conflict-[^/]*\.md$/u
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

// Kioku reads only `*.md` files outside dot folders, and never conflict copies or the README.md that GitHub adds to a new repository.
export function isNoteFile(path: string): boolean {
  return NOTE_FILE.test(path) && path !== 'README.md' && !CONFLICT_COPY.test(path) && !path.split('/').some(segment => segment.startsWith('.'))
}

export function noteFilePath(notePath: string): string {
  return `${notePath}.md`
}

function notePathOf(file: string): string {
  return file.replace(NOTE_FILE, '')
}

// `<path>.conflict-<UTC yyyymmddThhmmss>.md` next to the file, with `-2`, `-3` and so on when a path in `taken` has that name.
// Inbound sync ignores it.
export function conflictCopyPath(file: string, at: Date, taken: ReadonlySet<string>): string {
  const stamp = at.toISOString().replace(/[-:]/gu, '').slice(0, 15)
  const base = `${notePathOf(file)}.conflict-${stamp}`
  let copy = `${base}.md`
  for (let count = 2; taken.has(copy); count++)
    copy = `${base}-${count}.md`
  return copy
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
  const base = moved ?? row
  return {
    kind: 'apply',
    path: change.path,
    blob_sha: change.blob_sha,
    note_id: base?.note_id ?? null,
    base_version: base?.version ?? null,
    ...(moved && { previous_path: moved.path }),
  }
}

// The inbound rules, before any blob is read. `files` is the sync state; `changes` is the diff from the synced commit to the new head.
// A tracked file that moved is applied at its new path with the old row as the base, so a rename that also changed the content
// goes through the same version check. Archives come last: an added file with the same `id` moves the note first.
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

// The outbound rules. An active note is written at `<path>.md` and its other files are deleted (a rename); a superseded,
// archived or deleted note loses its files. A note whose sync state already holds its version at its path is not written:
// that is the inbound edit that made the version, so writing it back would loop. A note at a path that inbound never reads
// is skipped and loses its files, because Kioku would write over each edit of that file.
export function planOutbound(pending: readonly PendingNote[], notes: ReadonlyMap<string, MirrorNote>, files: readonly SyncFile[]): OutboundPlan {
  const plan: OutboundPlan = { writes: [], deletes: [], skipped: [] }
  for (const { note_id, force } of pending) {
    const rows = files.filter(row => row.note_id === note_id)
    const note = notes.get(note_id)
    if (!note || note.status !== 'active') {
      plan.deletes.push(...rows.map(row => row.path))
      continue
    }
    const path = noteFilePath(note.path)
    if (!isNoteFile(path)) {
      plan.skipped.push({ note_id, path })
      plan.deletes.push(...rows.map(row => row.path))
      continue
    }
    const current = rows.length === 1 && rows[0]!.path === path && rows[0]!.version === note.version
    if (current && !force)
      continue
    plan.writes.push({
      note_id,
      path,
      version: note.version,
      content: renderNote(note),
    })
    plan.deletes.push(...rows.filter(row => row.path !== path).map(row => row.path))
  }
  const written = new Set(plan.writes.map(write => write.path))
  plan.deletes = [
    ...new Set(plan.deletes),
  ].filter(path => !written.has(path))
  return plan
}

// The outbound catch-up rule: the notes whose last change did not reach Git. `files` holds every sync state row whose note ID
// is in the range of `notes`, so a row whose note is missing from `notes` belongs to a deleted note. An active note is behind
// when it has no file, or not exactly one file at its path and version; any other note, and an active note at a path that
// inbound never reads, is behind while it still has a file.
export function notesBehind(notes: readonly NoteState[], files: readonly SyncFile[]): string[] {
  const rows = Map.groupBy(files, row => row.note_id)
  const behind = notes.filter((note) => {
    const own = rows.get(note.id) ?? []
    if (note.status !== 'active' || !isNoteFile(noteFilePath(note.path)))
      return own.length > 0
    return own.length !== 1 || own[0]!.path !== noteFilePath(note.path) || own[0]!.version !== note.version
  }).map(note => note.id)
  const present = new Set(notes.map(note => note.id))
  return [
    ...behind,
    ...[
      ...rows.keys(),
    ].filter(id => !present.has(id)),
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
// sync state's version wins over the frontmatter `version`, which can be older than the vault.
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
        base_version: action.base_version ?? candidate.note.version,
        tracked: action.note_id !== null,
        fields: fieldsOf(candidate.note),
        extra_frontmatter: candidate.note.extra_frontmatter,
        body: candidate.note.body,
      }
    : {
        id: action.note_id,
        base_version: action.base_version,
        tracked: action.note_id !== null,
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
