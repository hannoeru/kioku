import type { InjectionKey } from 'vue'
import type {
  ApiError,
  AuditParams,
  AuditResponse,
  ClientsResponse,
  CreateTokenBody,
  CreateTokenResponse,
  CreateVaultBody,
  CreateVaultResponse,
  DriftReport,
  EditNoteBody,
  EditNoteResponse,
  ForgetNoteBody,
  ForgetNoteResponse,
  ListNotesParams,
  ListNotesResponse,
  NoteResponse,
  NoteVersionResponse,
  RestoreNoteBody,
  RestoreNoteResponse,
  SearchNotesParams,
  SearchNotesResponse,
  SessionResponse,
  SyncStatusResponse,
  TokensResponse,
  UnarchiveNoteBody,
  UnarchiveNoteResponse,
  VaultsResponse,
  VersionsResponse,
} from './types'
import { inject } from 'vue'
import { API_BASE, CSRF_HEADER } from './types'

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: ApiError['error'], message: string) {
    super(message)
  }
}

export interface ApiOptions {
  fetch: typeof fetch
  signIn: (returnTo: string) => void
  currentPath: () => string
}

type QueryValue = string | number | string[] | undefined

interface Call {
  query?: Record<string, QueryValue>
  body?: unknown
  conflictBody?: boolean
}

const errorCodes = new Set<ApiError['error']>([
  'unauthorized',
  'forbidden',
  'not_found',
  'invalid_request',
  'conflict',
  'rate_limited',
  'internal',
])

function isApiError(value: unknown): value is ApiError {
  return typeof value === 'object' && value !== null
    && errorCodes.has((value as ApiError).error)
    && typeof (value as ApiError).message === 'string'
}

function hasStatus(value: unknown): boolean {
  return typeof value === 'object' && value !== null && typeof (value as { status?: unknown }).status === 'string'
}

function queryString(query: Record<string, QueryValue> = {}): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '')
      continue
    if (Array.isArray(value)) {
      if (value.length > 0)
        params.set(key, value.join(','))
      continue
    }
    params.set(key, String(value))
  }
  const text = params.toString()
  return text
    ? `?${text}`
    : ''
}

export function signInUrl(returnTo: string): string {
  return `/login?return_to=${encodeURIComponent(returnTo)}`
}

export function createApi(options: ApiOptions) {
  let csrfToken = ''

  async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, request: Call = {}): Promise<T> {
    const headers = new Headers({ Accept: 'application/json' })
    if (method !== 'GET')
      headers.set(CSRF_HEADER, csrfToken)
    if (request.body !== undefined)
      headers.set('Content-Type', 'application/json')
    const response = await options.fetch(`${API_BASE}${path}${queryString(request.query)}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: request.body === undefined
        ? undefined
        : JSON.stringify(request.body),
    })
    if (response.status === 401) {
      options.signIn(options.currentPath())
      throw new ApiFailure(401, 'unauthorized', 'Your session ended. Sign in again.')
    }
    const data: unknown = await response.json().catch(() => undefined)
    if (response.ok || (request.conflictBody && response.status === 409 && hasStatus(data)))
      return data as T
    if (isApiError(data))
      throw new ApiFailure(response.status, data.error, data.message)
    throw new ApiFailure(response.status, 'internal', `The server answered ${response.status}.`)
  }

  const vaultPath = (vault: string) => `/vaults/${encodeURIComponent(vault)}`
  const notePath = (vault: string, id: string) => `${vaultPath(vault)}/notes/${encodeURIComponent(id)}`

  return {
    async session(): Promise<SessionResponse> {
      const session = await call<SessionResponse>('GET', '/session')
      csrfToken = session.csrfToken
      return session
    },
    vaults: () => call<VaultsResponse>('GET', '/vaults'),
    createVault: (body: CreateVaultBody) => call<CreateVaultResponse>('POST', '/vaults', { body }),
    setDefaultVault: (vault: string) => call<VaultsResponse>('POST', `${vaultPath(vault)}/default`),
    listNotes: (vault: string, query: ListNotesParams) =>
      call<ListNotesResponse>('GET', `${vaultPath(vault)}/notes`, { query }),
    searchNotes: (vault: string, query: SearchNotesParams) =>
      call<SearchNotesResponse>('GET', `${vaultPath(vault)}/search`, { query }),
    note: (vault: string, id: string) =>
      call<NoteResponse>('GET', notePath(vault, id)),
    versions: (vault: string, id: string) =>
      call<VersionsResponse>('GET', `${notePath(vault, id)}/versions`),
    version: (vault: string, id: string, version: number) =>
      call<NoteVersionResponse>('GET', `${notePath(vault, id)}/versions/${version}`),
    editNote: (vault: string, id: string, body: EditNoteBody) =>
      call<EditNoteResponse>('PATCH', notePath(vault, id), { body, conflictBody: true }),
    restoreNote: (vault: string, id: string, body: RestoreNoteBody) =>
      call<RestoreNoteResponse>('POST', `${notePath(vault, id)}/restore`, { body, conflictBody: true }),
    forgetNote: (vault: string, id: string, body: ForgetNoteBody) =>
      call<ForgetNoteResponse>('POST', `${notePath(vault, id)}/forget`, { body }),
    unarchiveNote: (vault: string, id: string, body: UnarchiveNoteBody) =>
      call<UnarchiveNoteResponse>('POST', `${notePath(vault, id)}/unarchive`, { body }),
    audit: (vault: string, query: AuditParams) =>
      call<AuditResponse>('GET', `${vaultPath(vault)}/audit`, { query }),
    drift: (vault: string) =>
      call<DriftReport>('GET', `${vaultPath(vault)}/drift`),
    syncStatus: (vault: string) =>
      call<SyncStatusResponse>('GET', `${vaultPath(vault)}/sync`),
    runSync: (vault: string) =>
      call<SyncStatusResponse>('POST', `${vaultPath(vault)}/sync/run`),
    clearSyncIssues: (vault: string) =>
      call<unknown>('DELETE', `${vaultPath(vault)}/sync/issues`),
    exportUrl: (vault: string) => `${API_BASE}${vaultPath(vault)}/export`,
    tokens: () => call<TokensResponse>('GET', '/tokens'),
    createToken: (body: CreateTokenBody) => call<CreateTokenResponse>('POST', '/tokens', { body }),
    revokeToken: (id: string) => call<unknown>('DELETE', `/tokens/${encodeURIComponent(id)}`),
    clients: () => call<ClientsResponse>('GET', '/clients'),
    revokeClient: (clientId: string) => call<unknown>('DELETE', `/clients/${encodeURIComponent(clientId)}`),
  }
}

export type Api = ReturnType<typeof createApi>

export const apiKey: InjectionKey<Api> = Symbol('kioku-api')

export function useApi(): Api {
  const api = inject(apiKey)
  if (!api)
    throw new Error('useApi() needs the Kioku API to be provided')
  return api
}
