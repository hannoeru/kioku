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
  EditVaultBody,
  EditVaultResponse,
  ForgetNoteBody,
  ForgetNoteResponse,
  GraphParams,
  GraphResponse,
  HealthResponse,
  ListNotesParams,
  ListNotesResponse,
  NoteResponse,
  NoteVersionResponse,
  RestoreNoteBody,
  RestoreNoteResponse,
  SearchNotesParams,
  SearchNotesResponse,
  SessionResponse,
  TokensResponse,
  UnarchiveNoteBody,
  UnarchiveNoteResponse,
  VaultsResponse,
  VaultStatusResponse,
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

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

type QueryValue = string | number | boolean | string[] | undefined

interface Call {
  query?: Record<string, QueryValue>
  body?: unknown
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

  function send(method: Method, path: string, request: Call): Promise<Response> {
    const headers = new Headers({ Accept: 'application/json' })
    if (method !== 'GET')
      headers.set(CSRF_HEADER, csrfToken)
    if (request.body !== undefined)
      headers.set('Content-Type', 'application/json')
    return options.fetch(`${API_BASE}${path}${queryString(request.query)}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: request.body === undefined
        ? undefined
        : JSON.stringify(request.body),
    })
  }

  async function failure(response: Response): Promise<ApiFailure> {
    const data: unknown = await response.json().catch(() => undefined)
    return isApiError(data)
      ? new ApiFailure(response.status, data.error, data.message)
      : new ApiFailure(response.status, 'internal', `The server answered ${response.status}.`)
  }

  // A sign-in in another tab replaces the cookie, and the CSRF token is bound to the cookie. A mutation
  // with the old token gets 403, so the client loads the new token and tries once more.
  async function call<T>(method: Method, path: string, request: Call = {}): Promise<T> {
    let response = await send(method, path, request)
    if (method !== 'GET' && response.status === 403) {
      const forbidden = await failure(response)
      if (forbidden.code !== 'forbidden')
        throw forbidden
      await session()
      response = await send(method, path, request)
    }
    if (response.status === 401) {
      if (method === 'GET')
        options.signIn(options.currentPath())
      throw new ApiFailure(401, 'unauthorized', 'Your session ended. Sign in again.')
    }
    if (!response.ok)
      throw await failure(response)
    return await response.json().catch(() => undefined) as T
  }

  const vaultPath = (vault: string) => `/vaults/${encodeURIComponent(vault)}`
  const notePath = (vault: string, id: string) => `${vaultPath(vault)}/notes/${encodeURIComponent(id)}`

  async function session(): Promise<SessionResponse> {
    const current = await call<SessionResponse>('GET', '/session')
    csrfToken = current.csrfToken
    return current
  }

  return {
    session,
    async signOut(): Promise<void> {
      await call<void>('POST', '/session/sign-out').catch((error: unknown) => {
        if (!(error instanceof ApiFailure && error.status === 401))
          throw error
      })
      options.signIn('/')
    },
    vaults: () => call<VaultsResponse>('GET', '/vaults'),
    createVault: (body: CreateVaultBody) => call<CreateVaultResponse>('POST', '/vaults', { body }),
    editVault: (vault: string, body: EditVaultBody) => call<EditVaultResponse>('PATCH', vaultPath(vault), { body }),
    setDefaultVault: (vault: string) => call<VaultsResponse>('POST', `${vaultPath(vault)}/default`),
    listNotes: (vault: string, query: ListNotesParams) =>
      call<ListNotesResponse>('GET', `${vaultPath(vault)}/notes`, { query }),
    searchNotes: (vault: string, query: SearchNotesParams) =>
      call<SearchNotesResponse>('GET', `${vaultPath(vault)}/search`, { query }),
    graph: (vault: string, query: GraphParams) =>
      call<GraphResponse>('GET', `${vaultPath(vault)}/graph`, { query }),
    note: (vault: string, id: string) =>
      call<NoteResponse>('GET', notePath(vault, id)),
    versions: (vault: string, id: string) =>
      call<VersionsResponse>('GET', `${notePath(vault, id)}/versions`),
    version: (vault: string, id: string, version: number) =>
      call<NoteVersionResponse>('GET', `${notePath(vault, id)}/versions/${version}`),
    editNote: (vault: string, id: string, body: EditNoteBody) =>
      call<EditNoteResponse>('PATCH', notePath(vault, id), { body }),
    restoreNote: (vault: string, id: string, body: RestoreNoteBody) =>
      call<RestoreNoteResponse>('POST', `${notePath(vault, id)}/restore`, { body }),
    forgetNote: (vault: string, id: string, body: ForgetNoteBody) =>
      call<ForgetNoteResponse>('POST', `${notePath(vault, id)}/forget`, { body }),
    unarchiveNote: (vault: string, id: string, body: UnarchiveNoteBody) =>
      call<UnarchiveNoteResponse>('POST', `${notePath(vault, id)}/unarchive`, { body }),
    audit: (vault: string, query: AuditParams) =>
      call<AuditResponse>('GET', `${vaultPath(vault)}/audit`, { query }),
    vaultStatus: (vault: string) =>
      call<VaultStatusResponse>('GET', `${vaultPath(vault)}/status`),
    drift: (vault: string) =>
      call<DriftReport>('GET', `${vaultPath(vault)}/drift`),
    health: () => call<HealthResponse>('GET', '/health'),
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
