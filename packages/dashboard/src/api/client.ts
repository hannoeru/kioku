import type { InjectionKey } from 'vue'
import type {
  ApiError,
  AuditParams,
  AuditResponse,
  BackupsResponse,
  ClientsResponse,
  ConsentDecisionBody,
  ConsentRedirect,
  ConsentResponse,
  CreateSnapshotResponse,
  CreateTokenBody,
  CreateTokenResponse,
  DriftReport,
  EditNoteBody,
  EditNoteResponse,
  FoldersParams,
  FoldersResponse,
  ForgetNoteBody,
  ForgetNoteResponse,
  GithubBackupResponse,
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
  SnapshotsResponse,
  StatusResponse,
  TokensResponse,
  UnarchiveNoteBody,
  UnarchiveNoteResponse,
  UpdateBackupsBody,
  VersionsResponse,
} from './types'
import { inject } from 'vue'
import { API_BASE, CONSENT_PATH, CSRF_HEADER, RECOVER_PATH } from './types'

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: ApiError['error'], message: string) {
    super(message)
  }
}

export interface ApiOptions {
  fetch: typeof fetch
  signIn: (returnTo: string) => void
  navigate: (url: string) => void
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

  /** A sign-in in another tab replaces the cookie, and the CSRF token is bound to the cookie. A mutation with the old token gets 403, so the client loads the new token and tries once more. https://github.com/hannoeru/kioku/blob/main/docs/tokens.md */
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

  async function callWithoutSession<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await options.fetch(path, {
      method,
      headers: body === undefined
        ? { Accept: 'application/json' }
        : { 'Accept': 'application/json', 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: body === undefined
        ? undefined
        : JSON.stringify(body),
    })
    if (!response.ok)
      throw await failure(response)
    return await response.json().catch(() => undefined) as T
  }

  const notePath = (id: string) => `/notes/${encodeURIComponent(id)}`

  async function session(): Promise<SessionResponse> {
    const current = await call<SessionResponse>('GET', '/session')
    csrfToken = current.csrfToken
    return current
  }

  return {
    session,
    async signOut(): Promise<void> {
      let response = await send('POST', '/session/sign-out', {})
      if (response.status === 403) {
        const forbidden = await failure(response)
        if (forbidden.code !== 'forbidden')
          throw forbidden

        response = await send('GET', '/session', {})
        if (response.ok) {
          const current: SessionResponse = await response.json()
          csrfToken = current.csrfToken
          response = await send('POST', '/session/sign-out', {})
        }
      }
      if (!response.ok && response.status !== 401)
        throw await failure(response)
      csrfToken = ''
      options.navigate('/sign-in?signed_out=1')
    },
    listNotes: (query: ListNotesParams) =>
      call<ListNotesResponse>('GET', '/notes', { query }),
    folders: (query: FoldersParams) =>
      call<FoldersResponse>('GET', '/folders', { query }),
    searchNotes: (query: SearchNotesParams) =>
      call<SearchNotesResponse>('GET', '/search', { query }),
    graph: (query: GraphParams) =>
      call<GraphResponse>('GET', '/graph', { query }),
    note: (id: string) =>
      call<NoteResponse>('GET', notePath(id)),
    versions: (id: string) =>
      call<VersionsResponse>('GET', `${notePath(id)}/versions`),
    version: (id: string, version: number) =>
      call<NoteVersionResponse>('GET', `${notePath(id)}/versions/${version}`),
    editNote: (id: string, body: EditNoteBody) =>
      call<EditNoteResponse>('PATCH', notePath(id), { body }),
    restoreNote: (id: string, body: RestoreNoteBody) =>
      call<RestoreNoteResponse>('POST', `${notePath(id)}/restore`, { body }),
    forgetNote: (id: string, body: ForgetNoteBody) =>
      call<ForgetNoteResponse>('POST', `${notePath(id)}/forget`, { body }),
    unarchiveNote: (id: string, body: UnarchiveNoteBody) =>
      call<UnarchiveNoteResponse>('POST', `${notePath(id)}/unarchive`, { body }),
    audit: (query: AuditParams) =>
      call<AuditResponse>('GET', '/audit', { query }),
    status: () => call<StatusResponse>('GET', '/status'),
    drift: () => call<DriftReport>('GET', '/drift'),
    health: () => call<HealthResponse>('GET', '/health'),
    exportUrl: `${API_BASE}/export`,
    tokens: () => call<TokensResponse>('GET', '/tokens'),
    createToken: (body: CreateTokenBody) => call<CreateTokenResponse>('POST', '/tokens', { body }),
    revokeToken: (id: string) => call<unknown>('DELETE', `/tokens/${encodeURIComponent(id)}`),
    snapshots: () => call<SnapshotsResponse>('GET', '/snapshots'),
    takeSnapshot: () => call<CreateSnapshotResponse>('POST', '/snapshots'),
    snapshotUrl: (name: string) => `${API_BASE}/snapshots/${encodeURIComponent(name)}`,
    backups: () => call<BackupsResponse>('GET', '/backups'),
    updateBackups: (body: UpdateBackupsBody) => call<BackupsResponse>('PATCH', '/backups', { body }),
    backUpToGithub: () => call<GithubBackupResponse>('POST', '/backups/github'),
    clients: () => call<ClientsResponse>('GET', '/clients'),
    revokeClient: (clientId: string) => call<unknown>('DELETE', `/clients/${encodeURIComponent(clientId)}`),
    startConsent: (query: URLSearchParams) => callWithoutSession<ConsentResponse>('GET', `${CONSENT_PATH}?${query}`),
    decideConsent: (body: ConsentDecisionBody) => callWithoutSession<ConsentRedirect>('POST', CONSENT_PATH, body),
    recover: (token: string) => callWithoutSession<void>('POST', RECOVER_PATH, { token }),
    navigate: options.navigate,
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
