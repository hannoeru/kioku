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

export const graphQuery = z.strictObject({
  status: z.string().transform(value => value.split(',').filter(Boolean)).pipe(z.array(noteStatusSchema).min(1)).optional(),
  type: noteTypeSchema.optional(),
  path_prefix: pathPrefixSchema.optional(),
  include_unresolved: z.stringbool().default(false),
})
export type GraphResponse = Graph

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

export interface StatusResponse {
  notes: Record<NoteStatus, number>
  waiting_for_vectors: number
  collections: Collection[]
}

export interface DriftReport {
  checked_at: string | null
  notes: number
  missing_vectors: string[]
  stale_mirrors: string[]
  orphan_mirrors: string[]
  repaired: number
}

export interface HealthResponse {
  ok: boolean
  fts: boolean
  trigram: boolean
  migrations: number
  last_snapshot_at: string | null
}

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
export interface ImportResult {
  created: number
  unchanged: number
  skipped: { path: string, reason: 'tombstoned' | 'rejected' | 'duplicate' | 'invalid', message: string }[]
}

export { FOLDERS_NOTES_MAX } from '../../vault/folders'
export { GRAPH_NODES_MAX } from '../../vault/graph'
export interface SnapshotsResponse {
  snapshots: SnapshotSummary[]
}
export interface CreateSnapshotResponse {
  snapshot: SnapshotSummary
}

export type { BackupSettings, GithubBackupRun, GithubBackupStatus, GithubTarget, SnapshotRetention } from '../../vault/settings'
export interface BackupsResponse {
  settings: BackupSettings
  nightly: { next_run_at: string }
  github: GithubBackupStatus & { set_up: boolean }
}
export const updateBackupsBody = backupSettingsPatchSchema
export interface GithubBackupResponse {
  run: GithubBackupRun
}
