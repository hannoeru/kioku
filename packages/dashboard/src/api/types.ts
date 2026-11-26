import type * as Contract from '@kioku/contract'

export type {
  ApiError,
  AuditEntry,
  AuditResponse,
  ClientsResponse,
  ClientSummary,
  CreateTokenResponse,
  CreateVaultResponse,
  DriftReport,
  EditNoteResponse,
  EditVaultResponse,
  ForgetNoteResponse,
  ListNotesResponse,
  NoteResponse,
  NoteVersionResponse,
  RestoreNoteResponse,
  SearchNotesResponse,
  SessionResponse,
  TokensResponse,
  TokenSummary,
  UnarchiveNoteResponse,
  VaultInfo,
  VaultsResponse,
  VersionsResponse,
  VersionSummary,
} from '@kioku/contract'

type Input<Schema extends { _zod: { input: unknown } }> = Schema['_zod']['input']

type QueryParams<Schema extends { _zod: { input: unknown } }> = Omit<Input<Schema>, 'limit'> & { limit?: number }

export type ListNotesParams = QueryParams<typeof Contract.listNotesQuery>
export type SearchNotesParams = Omit<QueryParams<typeof Contract.searchNotesQuery>, 'tags'> & { tags?: string[] }
export type AuditParams = QueryParams<typeof Contract.auditQuery>
export type EditNoteBody = Input<typeof Contract.editNoteBody>
export type RestoreNoteBody = Input<typeof Contract.restoreNoteBody>
export type ForgetNoteBody = Input<typeof Contract.forgetNoteBody>
export type UnarchiveNoteBody = Input<typeof Contract.unarchiveNoteBody>
export type CreateTokenBody = Input<typeof Contract.createTokenBody>
export type CreateVaultBody = Input<typeof Contract.createVaultBody>
export type EditVaultBody = Input<typeof Contract.editVaultBody>

export type SyncStatusResponse = Contract.SyncStatusResponse
export type SyncIssue = SyncStatusResponse['issues'][number]
export type SyncIssueReason = SyncIssue['reason']

export type EditOp = EditNoteBody['ops'][number]
export type Note = Contract.NoteResponse['note']
export type NoteSummary = Contract.ListNotesResponse['items'][number]
export type SearchResult = Contract.SearchNotesResponse['results'][number]
export type SearchMode = NonNullable<SearchNotesParams['mode']>
export type NoteType = Note['type']
export type NoteStatus = Note['status']
export type ListSort = NonNullable<ListNotesParams['sort']>
export type MemoryScope = CreateTokenBody['scopes'][number]
export type ExpiryDays = NonNullable<CreateTokenBody['expires_in_days']>

export const API_BASE: typeof Contract.API_BASE = '/api/v1'
export const VAULT_DESCRIPTION_MAX: typeof Contract.VAULT_DESCRIPTION_MAX = 200
export const CSRF_HEADER: typeof Contract.CSRF_HEADER = 'X-Kioku-CSRF'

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
export const searchModes = ['auto', 'keyword', 'semantic'] as const satisfies readonly SearchMode[]
export const memoryScopes = ['memory:read', 'memory:write', 'memory:admin'] as const satisfies readonly MemoryScope[]
export const expiryDays = [7, 30, 90, 365] as const satisfies readonly ExpiryDays[]

type Exhaustive<All, Listed extends readonly unknown[]> = [All] extends [Listed[number]] ? true : never
export const listsAreExhaustive: [
  Exhaustive<NoteType, typeof noteTypes>,
  Exhaustive<NoteStatus, typeof noteStatuses>,
  Exhaustive<ListSort, typeof listSorts>,
  Exhaustive<SearchMode, typeof searchModes>,
  Exhaustive<MemoryScope, typeof memoryScopes>,
  Exhaustive<ExpiryDays, typeof expiryDays>,
] = [true, true, true, true, true, true]
