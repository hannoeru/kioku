import type { NoteStatus, NoteType } from '../../markdown/note'
import type { SnapshotSummary } from '../../ops/snapshot'
import type { NoteLang } from '../../search/key'
import type { EditResult, ForgetResult, ReadNote, UnarchiveResult, WriteResult } from '../../vault'
import type { Collection } from '../../vault/collections'
import type { FoldersResult } from '../../vault/folders'
import type { Graph } from '../../vault/graph'
import type { NoteSummary, SearchResult } from '../../vault/recall'
import type { BackupSettings, GithubBackupRun, GithubBackupStatus } from '../../vault/settings'
import { z } from 'zod'
import { memoryScopes } from '../../auth/scopes'
import { expiryDays } from '../../tokens/store'
import { editOpsSchema, forgetModes, forgetReasonSchema, listCursorSchema, listLimitSchema, listSorts, onDuplicateModes, pathPrefixSchema, searchLimitSchema, searchQuerySchema, searchTagsSchema, sinceSchema, versionSchema } from '../../vault/inputs'
import { notePathSchema, noteStatusSchema, noteTypeSchema, tagsSchema, titleSchema, topicKeySchema } from '../../vault/model'
import { backupSettingsPatchSchema } from '../../vault/settings'

export const API_BASE = '/api/v1'
export const CSRF_HEADER = 'X-Kioku-CSRF'

export interface ApiError {
  error: 'unauthorized' | 'forbidden' | 'not_found' | 'invalid_request' | 'conflict' | 'rate_limited' | 'internal'
  message: string
}

export interface SessionResponse {
  login: string
  githubId: number
  csrfToken: string
}

/** POST /api/v1/session/sign-out answers 204 and expires `__Host-kioku_session`. https://github.com/hannoeru/kioku/blob/main/docs/tokens.md */

export const listNotesQuery = z.strictObject({
  path_prefix: pathPrefixSchema.optional(),
  type: noteTypeSchema.optional(),
  status: noteStatusSchema.optional(),
  sort: z.enum(listSorts).default('updated'),
  cursor: listCursorSchema.optional(),
  limit: z.coerce.number().pipe(listLimitSchema).default(50),
})
export interface ListNotesResponse {
  items: NoteSummary[]
  next_cursor: string | null
}

/** GET /api/v1/folders lists matching notes for the dashboard folder tree, at most FOLDERS_NOTES_MAX, with collection names and the total. https://github.com/hannoeru/kioku/blob/main/CONTEXT.md */
export const foldersQuery = z.strictObject({
  status: noteStatusSchema.default('active'),
  type: noteTypeSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  sort: z.enum(listSorts).default('updated'),
})
export type FoldersResponse = FoldersResult

export const searchNotesQuery = z.strictObject({
  q: searchQuerySchema,
  type: noteTypeSchema.optional(),
  status: noteStatusSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  tags: z.string().transform(value => value.split(',').filter(Boolean)).pipe(searchTagsSchema).optional(),
  since: sinceSchema.optional(),
  limit: z.coerce.number().pipe(searchLimitSchema).default(20),
})
export interface SearchNotesResponse {
  notice?: string
  results: SearchResult[]
}

export type { ConsentClient, ConsentRedirect, ConsentRequest, ConsentResponse, SignInErrorReason } from '../../auth/contract'
export { CONSENT_PATH, consentDecisionBody, RECOVER_PATH, recoverBody, SIGN_IN_ERROR_PATH } from '../../auth/contract'

export type { SnapshotKind, SnapshotSummary } from '../../ops/snapshot'

/** GET /api/v1/graph returns matching notes as nodes and the links between them as edges, without duplicates or self links. `status` is one status or a comma-separated list. Above GRAPH_NODES_MAX notes the most linked stay and `truncated` is true. `unresolved` lists each link target without a note and the returned notes that link to it. https://github.com/hannoeru/kioku/blob/main/CONTEXT.md */
export const graphQuery = z.strictObject({
  status: z.string().transform(value => value.split(',').filter(Boolean)).pipe(z.array(noteStatusSchema).min(1)).optional(),
  type: noteTypeSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  include_unresolved: z.stringbool().default(false),
})
export type GraphResponse = Graph

/** GET /api/v1/notes/:id returns the whole note with its links. Line ranges are an MCP read option only. https://github.com/hannoeru/kioku/blob/main/CONTEXT.md */
export interface NoteResponse {
  note: Omit<ReadNote, 'lines'> & { lang: NoteLang | null }
}

export interface VersionSummary {
  version: number
  created_at: string
  actor: string
  actor_name: string | null
  summary: string
}
export interface VersionsResponse {
  versions: VersionSummary[]
}

export interface NoteVersionResponse {
  version: {
    version: number
    created_at: string
    title: string
    type: NoteType
    status: NoteStatus
    tags: string[]
    path: string
    topic_key: string | null
    body: string
  }
}

export const createNoteBody = z.strictObject({
  title: titleSchema,
  body: z.string(),
  type: noteTypeSchema,
  tags: tagsSchema.default([]),
  path: notePathSchema.optional(),
  topic_key: topicKeySchema.optional(),
  pinned: z.boolean().optional(),
  on_duplicate: z.enum(onDuplicateModes).default('return'),
})
export type CreateNoteResponse = WriteResult

export const editNoteBody = z.strictObject({
  if_version: versionSchema,
  ops: editOpsSchema,
})
export type EditNoteResponse = EditResult

/** POST /api/v1/notes/:id/restore makes a new version whose title, type, tags, path, topic_key and body equal the chosen old version. https://github.com/hannoeru/kioku/blob/main/docs/collections.md */
export const restoreNoteBody = z.strictObject({
  version: versionSchema,
  if_version: versionSchema,
})
export type RestoreNoteResponse = EditResult

export const forgetNoteBody = z.strictObject({
  mode: z.enum(forgetModes),
  reason: forgetReasonSchema,
})
export type ForgetNoteResponse = ForgetResult

/** POST /api/v1/notes/:id/unarchive makes an archived note active again as a new version at its own path. 409 if the note is not archived or was superseded, 404 if it was hard-deleted, and a conflict with the current note when `if_version` is not the current version. https://github.com/hannoeru/kioku/blob/main/docs/tools.md */
export const unarchiveNoteBody = z.strictObject({
  if_version: versionSchema,
})
export type UnarchiveNoteResponse = UnarchiveResult

export const auditQuery = z.strictObject({
  note_id: z.ulid().optional(),
  cursor: listCursorSchema.optional(),
  limit: z.coerce.number().pipe(listLimitSchema).default(50),
})
export interface AuditEntry {
  id: number
  at: string
  op: string
  note_id: string | null
  actor_client: string
  actor_name: string | null
  token_id: string | null
  summary: string
}
export interface AuditResponse {
  items: AuditEntry[]
  next_cursor: string | null
}

export interface TokenSummary {
  id: string
  name: string
  scopes: string[]
  createdAt: number
  expiresAt: number
  status: 'active' | 'expired' | 'revoked'
  revokedAt: number | null
}
export interface TokensResponse {
  tokens: TokenSummary[]
}
export const createTokenBody = z.strictObject({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(memoryScopes)).min(1),
  expires_in_days: z.union(expiryDays.map(days => z.literal(days)) as [z.ZodLiteral<7>, z.ZodLiteral<30>, z.ZodLiteral<90>, z.ZodLiteral<365>]).default(90),
})
export interface CreateTokenResponse {
  token: string
  record: TokenSummary
}

/** DELETE /api/v1/clients/:clientId revokes every grant of the client and records it as revoked. https://github.com/hannoeru/kioku/blob/main/docs/tokens.md */
export interface ClientSummary {
  clientId: string
  clientName: string | null
  clientDomain: string | null
  grants: number
  scopes: string[]
  firstGrantAt: number
  lastGrantAt: number
}
export interface ClientsResponse {
  clients: ClientSummary[]
}

/** GET /api/v1/status is the memory_status data, plus `updated_at` for each collection (the last create, sync or description change). https://github.com/hannoeru/kioku/blob/main/docs/tools.md */
export interface StatusResponse {
  notes: Record<NoteStatus, number>
  waiting_for_vectors: number
  collections: Collection[]
}

/** GET /api/v1/drift is the latest reconcile report. https://github.com/hannoeru/kioku/blob/main/docs/operations.md */
export interface DriftReport {
  checked_at: string | null
  notes: number
  missing_vectors: string[]
  stale_mirrors: string[]
  orphan_mirrors: string[]
  repaired: number
}

/** GET /api/v1/health is the vault state. GET /api/health needs no sign-in and gives only `ok` and `trigram`. https://github.com/hannoeru/kioku/blob/main/docs/tools.md */
export interface HealthResponse {
  ok: boolean
  fts: boolean
  trigram: boolean
  migrations: number
  last_snapshot_at: string | null
}

/** GET /api/v1/export is application/zip, the same file as the PAT endpoint /api/export. POST /api/v1/import uses the session; POST /api/import uses a personal access token with memory:write. A batch is at most IMPORT_BATCH_FILES files and IMPORT_REQUEST_MAX_BYTES of JSON. A file larger than IMPORT_FILE_MAX_BYTES is skipped as invalid. The server detects Kioku note files, basic-memory notes or plain Obsidian notes. https://github.com/hannoeru/kioku/blob/main/docs/cli.md */
export const IMPORT_BATCH_FILES = 50
export const IMPORT_FILE_MAX_BYTES = 128 * 1024
export const IMPORT_REQUEST_MAX_BYTES = 8 * 1024 * 1024
export const importBody = z.strictObject({
  files: z.array(z.strictObject({
    path: z.string().min(1).max(1000),
    content: z.string(),
  })).min(1).max(IMPORT_BATCH_FILES),
  on_duplicate: z.enum(onDuplicateModes).default('return'),
})
/** Kioku export files keep their id, version, status and timestamps. A note whose id exists is unchanged when its content is equal and skipped as a duplicate otherwise. Import never rewrites a note. https://github.com/hannoeru/kioku/blob/main/docs/cli.md */
export interface ImportResult {
  created: number
  unchanged: number
  skipped: { path: string, reason: 'tombstoned' | 'rejected' | 'duplicate' | 'invalid', message: string }[]
}

export { FOLDERS_NOTES_MAX } from '../../vault/folders'
export { GRAPH_NODES_MAX } from '../../vault/graph'
/** GET /api/v1/snapshots lists every snapshot in R2, newest first. A nightly snapshot is `<YYYY-MM-DD>.zip`; a snapshot from POST /api/v1/snapshots is `<YYYY-MM-DD>T<HHMMSS>Z.zip`. GET /api/v1/snapshots/:name returns application/zip as an attachment. POST /api/v1/snapshots answers 201. https://github.com/hannoeru/kioku/blob/main/docs/backups.md */
export interface SnapshotsResponse {
  snapshots: SnapshotSummary[]
}
export interface CreateSnapshotResponse {
  snapshot: SnapshotSummary
}

/** GET /api/v1/backups is the backup settings and the GitHub backup state. `set_up` is false when the Worker has no GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY. PATCH /api/v1/backups returns BackupsResponse; `github: null` stops the GitHub backup. POST /api/v1/backups/github runs one backup now and answers 409 when it is not set up, has no repository or is already running. https://github.com/hannoeru/kioku/blob/main/docs/backups.md */
export type { BackupSettings, GithubBackupRun, GithubBackupStatus, GithubTarget, SnapshotRetention } from '../../vault/settings'
export interface BackupsResponse {
  settings: BackupSettings
  /** The first quarter hour at which the nightly job runs with these settings. https://github.com/hannoeru/kioku/blob/main/docs/backups.md */
  nightly: { next_run_at: string }
  github: GithubBackupStatus & { set_up: boolean }
}
export const updateBackupsBody = backupSettingsPatchSchema
export interface GithubBackupResponse {
  run: GithubBackupRun
}
