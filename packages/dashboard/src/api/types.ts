import type * as Contract from '@kioku/contract'

export type {
  ApiError,
  AuditEntry,
  AuditResponse,
  BackupsResponse,
  ClientsResponse,
  ClientSummary,
  ConsentRedirect,
  ConsentRequest,
  ConsentResponse,
  CreateSnapshotResponse,
  CreateTokenResponse,
  DriftReport,
  EditNoteResponse,
  FolderNoteSummary,
  FoldersResponse,
  ForgetNoteResponse,
  GithubBackupResponse,
  GithubBackupRun,
  GraphResponse,
  HealthResponse,
  ListNotesResponse,
  NoteResponse,
  NoteVersionResponse,
  RestoreNoteResponse,
  SearchNotesResponse,
  SessionResponse,
  SignInErrorReason,
  SnapshotsResponse,
  SnapshotSummary,
  StatusResponse,
  TokensResponse,
  TokenSummary,
  UnarchiveNoteResponse,
  VersionsResponse,
  VersionSummary,
} from '@kioku/contract'

type Input<Schema extends { _zod: { input: unknown } }> = Schema['_zod']['input']

type QueryParams<Schema extends { _zod: { input: unknown } }> = Omit<Input<Schema>, 'limit'> & { limit?: number }

export type ListNotesParams = QueryParams<typeof Contract.listNotesQuery>
export type FoldersParams = Input<typeof Contract.foldersQuery>
export type SearchNotesParams = Omit<QueryParams<typeof Contract.searchNotesQuery>, 'tags'> & { tags?: string[] }
export type AuditParams = QueryParams<typeof Contract.auditQuery>
export type GraphParams = Omit<Input<typeof Contract.graphQuery>, 'status' | 'include_unresolved'> & { status?: NoteStatus[], include_unresolved?: boolean }
export type EditNoteBody = Input<typeof Contract.editNoteBody>
export type RestoreNoteBody = Input<typeof Contract.restoreNoteBody>
export type ForgetNoteBody = Input<typeof Contract.forgetNoteBody>
export type UnarchiveNoteBody = Input<typeof Contract.unarchiveNoteBody>
export type CreateTokenBody = Input<typeof Contract.createTokenBody>
export type ConsentDecisionBody = Input<typeof Contract.consentDecisionBody>
export type UpdateBackupsBody = Input<typeof Contract.updateBackupsBody>
export type SnapshotRetention = Contract.SnapshotRetention

export type EditOp = EditNoteBody['ops'][number]
export type Note = Contract.NoteResponse['note']
export type NoteSummary = Contract.ListNotesResponse['items'][number]
export type SearchResult = Contract.SearchNotesResponse['results'][number]
export type NoteType = Note['type']
export type NoteLang = NonNullable<Note['lang']>
export type NoteStatus = Note['status']
export type ListSort = NonNullable<ListNotesParams['sort']>
export type MemoryScope = CreateTokenBody['scopes'][number]
export type ExpiryDays = NonNullable<CreateTokenBody['expires_in_days']>

export const API_BASE: typeof Contract.API_BASE = '/api/v1'
export const CSRF_HEADER: typeof Contract.CSRF_HEADER = 'X-Kioku-CSRF'
export const FOLDERS_NOTES_MAX: typeof Contract.FOLDERS_NOTES_MAX = 5_000
export const GRAPH_NODES_MAX: typeof Contract.GRAPH_NODES_MAX = 5_000
export const CONSENT_PATH: typeof Contract.CONSENT_PATH = '/oauth/consent'
export const RECOVER_PATH: typeof Contract.RECOVER_PATH = '/api/recover'

export const noteTypes = [
  'fact',
  'decision',
  'preference',
  'instruction',
  'event',
  'person',
  'project',
  'note',
  'task',
] as const satisfies readonly NoteType[]
export const noteStatuses = ['active', 'superseded', 'archived'] as const satisfies readonly NoteStatus[]
export const listSorts = ['updated', 'created', 'title'] as const satisfies readonly ListSort[]
export const memoryScopes = ['memory:read', 'memory:write', 'memory:admin'] as const satisfies readonly MemoryScope[]
export const expiryDays = [7, 30, 90, 365] as const satisfies readonly ExpiryDays[]
export const retentionDays = [7, 30, 90, 365] as const satisfies readonly NonNullable<SnapshotRetention>[]

type Exhaustive<All, Listed extends readonly unknown[]> = [All] extends [Listed[number]] ? true : never
export const listsAreExhaustive: [
  Exhaustive<NoteType, typeof noteTypes>,
  Exhaustive<NoteStatus, typeof noteStatuses>,
  Exhaustive<ListSort, typeof listSorts>,
  Exhaustive<MemoryScope, typeof memoryScopes>,
  Exhaustive<ExpiryDays, typeof expiryDays>,
  Exhaustive<NonNullable<SnapshotRetention>, typeof retentionDays>,
] = [true, true, true, true, true, true]
