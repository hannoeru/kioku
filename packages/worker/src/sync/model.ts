import type { JsonValue, NoteType } from '../markdown/note'

export const SYNC_ACTOR_CLIENT = 'git-sync'
export const SYNC_ACTOR_NAME = 'Git sync'

export interface SyncRemote {
  vault: string
  owner: string
  repo: string
  branch: string
}

// One row per note file in the repository: "the blob at this path made this note at this version". A note with a row is
// owned by the sync: agents and the API cannot change it.
// Every path in this file is a repository file path, such as "Meeting notes.md"; the vault RPC gets the note path without ".md".
export interface SyncFile {
  note_id: string
  path: string
  version: number
  blob_sha: string
}

export type SyncIssueReason = 'invalid' | 'too_large' | 'rejected' | 'tombstoned'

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
    | { kind: 'apply', path: string, blob_sha: string, note_id: string | null, previous_path?: string }
    | { kind: 'archive', path: string, note_id: string }
    | { kind: 'skip', issue: Omit<SyncIssue, 'commit' | 'at'> }

export interface SyncedFileInput {
  id: string | null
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
    | { status: 'rejected', message: string, rules: string[] }
    | { status: 'tombstoned', deleted_at: string }
    | { status: 'invalid', message: string }

export interface SyncedRemoveInput {
  id: string
  reason: string
}

export type SyncedRemoveResult
  = | { status: 'archived', version: number }
    | { status: 'not_active' | 'not_found' }

export function syncedNoteMessage(remote: SyncRemote, path: string): string {
  return `This note comes from Git. Change it in ${remote.owner}/${remote.repo}/${path}.`
}
