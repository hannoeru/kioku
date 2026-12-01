import type { NoteStatus, NoteType } from '../../markdown/note'
import type { SnapshotSummary } from '../../ops/snapshot'
import type { NoteLang } from '../../search/key'
import type { EditResult, ForgetResult, ReadNote, UnarchiveResult, WriteResult } from '../../vault'
import type { Collection } from '../../vault/collections'
import type { FolderNoteSummary, FoldersResult } from '../../vault/folders'
import type { Graph } from '../../vault/graph'
import type { NoteSummary, SearchResult } from '../../vault/recall'
import type { BackupSettings, GithubBackupRun, GithubBackupStatus } from '../../vault/settings'
import { z } from 'zod'
import { memoryScopes } from '../../auth/scopes'
import { expiryDays } from '../../tokens/store'
import { editOpsSchema, forgetReasonSchema, listCursorSchema, listLimitSchema, pathPrefixSchema, searchLimitSchema, searchQuerySchema, searchTagsSchema, sinceSchema, versionSchema } from '../../vault/inputs'
import { notePathSchema, noteStatusSchema, noteTypeSchema, tagsSchema, titleSchema, topicKeySchema } from '../../vault/model'
import { backupSettingsPatchSchema } from '../../vault/settings'

export const API_BASE = '/api/v1'
export const CSRF_HEADER = 'X-Kioku-CSRF'

export interface ApiError {
  error: 'unauthorized' | 'forbidden' | 'not_found' | 'invalid_request' | 'conflict' | 'rate_limited' | 'internal'
  message: string
}

// GET /session
export interface SessionResponse {
  login: string
  githubId: number
  csrfToken: string
}

// POST /session/sign-out -> 204 and an expired __Host-kioku_session cookie.

// GET /notes
export const listNotesQuery = z.strictObject({
  path_prefix: pathPrefixSchema.optional(),
  type: noteTypeSchema.optional(),
  status: noteStatusSchema.optional(),
  sort: z.enum(['updated', 'created', 'title']).default('updated'),
  cursor: listCursorSchema.optional(),
  limit: z.coerce.number().pipe(listLimitSchema).default(50),
})
export interface ListNotesResponse {
  items: NoteSummary[]
  next_cursor: string | null
}

// GET /folders. Lightweight list of matching notes (up to FOLDERS_NOTES_MAX) for the dashboard folder tree,
// with the vault's collection names and the total count of matching notes.
export const foldersQuery = z.strictObject({
  status: noteStatusSchema.default('active'),
  type: noteTypeSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  sort: z.enum(['updated', 'created', 'title']).default('updated'),
})
export type { FolderNoteSummary }
export type FoldersResponse = FoldersResult

// GET /search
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

// GET /graph. The notes that match the filters (active by default) as nodes, and the links between them as edges,
// without duplicates and self links. status is one status or a comma-separated list. Above GRAPH_NODES_MAX notes the most linked
// stay and truncated is true. unresolved lists each link target without a note and the returned notes that link to it.
export const graphQuery = z.strictObject({
  status: z.string().transform(value => value.split(',').filter(Boolean)).pipe(z.array(noteStatusSchema).min(1)).optional(),
  type: noteTypeSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  include_unresolved: z.stringbool().default(false),
})
export type GraphResponse = Graph

// GET /notes/:id. The whole note with its links; line ranges are an MCP read option only.
export interface NoteResponse {
  note: Omit<ReadNote, 'lines'> & { lang: NoteLang | null }
}

// GET /notes/:id/versions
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

// GET /notes/:id/versions/:version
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

// POST /notes
export const createNoteBody = z.strictObject({
  title: titleSchema,
  body: z.string(),
  type: noteTypeSchema,
  tags: tagsSchema.default([]),
  path: notePathSchema.optional(),
  topic_key: topicKeySchema.optional(),
  pinned: z.boolean().optional(),
  on_duplicate: z.enum(['return', 'create']).default('return'),
})
export type CreateNoteResponse = WriteResult

// PATCH /notes/:id
export const editNoteBody = z.strictObject({
  if_version: versionSchema,
  ops: editOpsSchema,
})
export type EditNoteResponse = EditResult

// POST /notes/:id/restore
// Makes a new version whose title, type, tags, path, topic_key and body equal the chosen old version.
export const restoreNoteBody = z.strictObject({
  version: versionSchema,
  if_version: versionSchema,
})
export type RestoreNoteResponse = EditResult

// POST /notes/:id/forget
export const forgetNoteBody = z.strictObject({
  mode: z.enum(['archive', 'delete']),
  reason: forgetReasonSchema,
})
export type ForgetNoteResponse = ForgetResult

// POST /notes/:id/unarchive
// Makes an archived note active again as a new version, at its own path. 409 for a note that is not archived or was superseded,
// 404 for a hard-deleted note, and status conflict with the current note when if_version is not the current version.
export const unarchiveNoteBody = z.strictObject({
  if_version: versionSchema,
})
export type UnarchiveNoteResponse = UnarchiveResult

// GET /audit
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

// GET /tokens, POST /tokens, DELETE /tokens/:id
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

// GET /clients, DELETE /clients/:clientId (revokes every grant of the client and records it as revoked)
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

// GET /status: the memory_status data, and updated_at for each collection (the last create, sync or description change).
export interface StatusResponse {
  notes: Record<NoteStatus, number>
  waiting_for_vectors: number
  collections: Collection[]
}

// GET /drift (latest reconcile report)
export interface DriftReport {
  checked_at: string | null
  notes: number
  missing_vectors: string[]
  stale_mirrors: string[]
  orphan_mirrors: string[]
  repaired: number
}

// GET /health: the state of the vault. GET /api/health (no sign-in) gives only ok and trigram.
export interface HealthResponse {
  ok: boolean
  fts: boolean
  trigram: boolean
  migrations: number
  last_snapshot_at: string | null
}

// GET /export: application/zip, the same file as the PAT endpoint /api/export.
// POST /import (session) and POST /api/import (personal access token with memory:write).
// A batch is at most IMPORT_BATCH_FILES files and IMPORT_REQUEST_MAX_BYTES of JSON. A file larger than IMPORT_FILE_MAX_BYTES is skipped as invalid.
// The server detects the format of each file: Kioku note files, basic-memory notes or plain Obsidian notes.
export const IMPORT_BATCH_FILES = 50
export const IMPORT_FILE_MAX_BYTES = 128 * 1024
export const IMPORT_REQUEST_MAX_BYTES = 8 * 1024 * 1024
export const importBody = z.strictObject({
  files: z.array(z.strictObject({
    path: z.string().min(1).max(1000),
    content: z.string(),
  })).min(1).max(IMPORT_BATCH_FILES),
  on_duplicate: z.enum(['return', 'create']).default('return'),
})
// Kioku export files keep their id, version, status and timestamps. A note whose id exists is unchanged when its content is equal and skipped as a duplicate otherwise; import never rewrites a note.
export interface ImportResult {
  created: number
  unchanged: number
  skipped: { path: string, reason: 'tombstoned' | 'rejected' | 'duplicate' | 'invalid', message: string }[]
}

export { FOLDERS_NOTES_MAX } from '../../vault/folders'
export { GRAPH_NODES_MAX } from '../../vault/graph'
// GET /snapshots: every snapshot in R2, newest first. A nightly snapshot is <YYYY-MM-DD>.zip, a snapshot taken from
// POST /snapshots is <YYYY-MM-DD>T<HHMMSS>Z.zip.
export interface SnapshotsResponse {
  snapshots: SnapshotSummary[]
}
// POST /snapshots -> 201
export interface CreateSnapshotResponse {
  snapshot: SnapshotSummary
}
// GET /snapshots/:name: application/zip as an attachment.

// GET /backups: the backup settings and the state of the GitHub backup. `set_up` is false when the Worker has no
// GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY.
export type { BackupSettings, GithubBackupRun, GithubBackupStatus, GithubTarget, SnapshotRetention } from '../../vault/settings'
export interface BackupsResponse {
  settings: BackupSettings
  // The first quarter hour at which the nightly job runs with these settings.
  nightly: { next_run_at: string }
  github: GithubBackupStatus & { set_up: boolean }
}
// PATCH /backups -> BackupsResponse. `github: null` stops the GitHub backup.
export const updateBackupsBody = backupSettingsPatchSchema
// POST /backups/github: one backup run now. 409 when it is not set up, has no repository or is already running.
export interface GithubBackupResponse {
  run: GithubBackupRun
}
