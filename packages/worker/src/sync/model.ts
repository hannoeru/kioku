import type { JsonValue, NoteStatus, NoteType } from '../markdown/note'

export const SYNC_ACTOR_CLIENT = 'git-sync'
export const SYNC_ACTOR_NAME = 'Git sync'

export interface SyncSecrets {
  GITHUB_SYNC_APP_ID: string
  GITHUB_SYNC_PRIVATE_KEY: string
  GITHUB_SYNC_WEBHOOK_SECRET: string
  // JSON object: vault name -> "<owner>/<repo>@<branch>"
  GITHUB_SYNC_REPOS: string
}

export interface SyncRemote {
  vault: string
  owner: string
  repo: string
  branch: string
}

// One row per note file in the repository: "the blob at this path is this note at this version".
// Every path in this file is a repository file path, such as "Meeting notes.md"; the vault RPC gets the note path without ".md".
export interface SyncFile {
  note_id: string
  path: string
  version: number
  blob_sha: string
}

export type SyncIssueReason = 'invalid' | 'too_large' | 'rejected' | 'conflict' | 'tombstoned'

export interface SyncIssue {
  path: string
  reason: SyncIssueReason
  message: string
  commit: string
  at: string
}

export interface ChangedFile {
  path: string
  status: 'added' | 'modified' | 'removed' | 'renamed'
  previous_path?: string
  blob_sha: string
}

export type SyncAction
  = | { kind: 'echo', path: string }
    | { kind: 'apply', path: string, blob_sha: string, note_id: string | null, base_version: number | null, previous_path?: string }
    | { kind: 'archive', path: string, note_id: string }
    | { kind: 'skip', issue: Omit<SyncIssue, 'commit' | 'at'> }

export interface SyncedFileInput {
  id: string | null
  base_version: number | null
  tracked: boolean
  path: string
  fields: {
    title: string
    type: NoteType
    tags: string[]
    topic_key: string | null
    pinned: boolean
  }
  extra_frontmatter: Record<string, JsonValue>
  body: string
}

export type SyncedFileResult
  = | { status: 'created' | 'updated' | 'unchanged', id: string, version: number }
    | { status: 'conflict', id: string, current_version: number }
    | { status: 'rejected', message: string, rules: string[] }
    | { status: 'tombstoned', deleted_at: string }
    | { status: 'invalid', message: string }

export interface SyncedRemoveInput {
  id: string
  base_version: number
  reason: string
}

export type SyncedRemoveResult
  = | { status: 'archived', version: number, conflict: boolean }
    | { status: 'not_active' | 'not_found' }

export interface PendingNote {
  note_id: string
  force: boolean
}

// One outbound commit: file contents to write, and paths to delete from the synced commit's tree. `skipped` holds the
// active notes whose file inbound sync would never read back (see isNoteFile), so Kioku does not write them.
export interface OutboundPlan {
  writes: { note_id: string, path: string, version: number, content: string }[]
  deletes: string[]
  skipped: { note_id: string, path: string }[]
}

export interface NoteState {
  id: string
  path: string
  version: number
  status: NoteStatus
}

export interface NoteStatePage {
  notes: NoteState[]
  next: string | null
}
