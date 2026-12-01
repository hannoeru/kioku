import type { Context } from 'hono'
import type { GithubIdentity } from '../../auth/github'
import type { AuthBindings } from '../../auth/routes'
import type { Session } from '../../auth/session'
import type { TokenEntry } from '../../tokens/store'
import type { Actor } from '../../vault/model'
import type { ApiError, AuditResponse, ClientsResponse, CreateNoteResponse, CreateTokenResponse, DriftReport, EditNoteResponse, FoldersResponse, ForgetNoteResponse, GraphResponse, HealthResponse, ListNotesResponse, NoteResponse, NoteVersionResponse, RestoreNoteResponse, SearchNotesResponse, SessionResponse, StatusResponse, TokensResponse, TokenSummary, UnarchiveNoteResponse, VersionsResponse } from './contract'
import { Hono } from 'hono'
import { z } from 'zod'
import { parseSignInConfig } from '../../auth/config'
import { sameSecret } from '../../auth/crypto'
import { clearSession, readSession, refreshSession, sessionCsrfToken } from '../../auth/session'
import { hybridSearch, writeWithDedup } from '../../search/hybrid'
import { langOf } from '../../search/key'
import { createToken, listTokens, revokeToken } from '../../tokens/store'
import { noteIdSchema, versionSchema } from '../../vault/inputs'
import { vaultStub } from '../../vault/stub'
import { exportResponse } from '../export'
import { vaultHealth } from '../health'
import { importFiles, readImportBody } from '../import'
import { backupRoutes } from './backups'
import { listClients, revokeClient } from './clients'
import { auditQuery, createNoteBody, createTokenBody, CSRF_HEADER, editNoteBody, foldersQuery, forgetNoteBody, graphQuery, listNotesQuery, restoreNoteBody, searchNotesQuery, unarchiveNoteBody } from './contract'
import { ApiFailure, toApiFailure } from './errors'

export interface V1 {
  Bindings: AuthBindings
  Variables: { session: Session }
}

type V1Context = Context<V1>

const safeMethods = new Set(['GET', 'HEAD'])
const versionParam = z.coerce.number().pipe(versionSchema)

export function parsed<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success)
    throw new ApiFailure('invalid_request', z.prettifyError(result.error))
  return result.data
}

export async function jsonBody<T extends z.ZodType>(c: V1Context, schema: T): Promise<z.output<T>> {
  if (!c.req.header('Content-Type')?.startsWith('application/json'))
    throw new ApiFailure('invalid_request', 'Send a JSON body with Content-Type: application/json.')
  let value: unknown
  try {
    value = await c.req.json()
  }
  catch {
    throw new ApiFailure('invalid_request', 'The body is not valid JSON.')
  }
  return parsed(schema, value)
}

function noteId(c: V1Context): string {
  return parsed(noteIdSchema, c.req.param('id'))
}

function actorFor(session: GithubIdentity): Actor {
  return { clientId: 'dashboard', clientName: 'Kioku dashboard', githubId: session.githubId }
}

function tokenSummary({ githubId: _id, login: _login, ...summary }: TokenEntry): TokenSummary {
  return summary
}

function failure(c: V1Context, error: ApiFailure): Response {
  return c.json({ error: error.code, message: error.message } satisfies ApiError, error.status)
}

export function apiV1Routes(publicOrigin: string) {
  const app = new Hono<V1>()

  app.use('*', async (c, next) => {
    await next()
    c.res.headers.set('Cache-Control', 'no-store')
  })

  app.use('*', async (c, next) => {
    const config = parseSignInConfig(c.env)
    const session = await readSession(c, config)
    if (!session)
      throw new ApiFailure('unauthorized', 'Sign in first at /login.')
    if (!safeMethods.has(c.req.method)) {
      if (c.req.header('Origin') !== publicOrigin)
        throw new ApiFailure('forbidden', 'This request must come from this server.')
      const csrf = await sessionCsrfToken(config, session.sid)
      if (!await sameSecret(c.req.header(CSRF_HEADER) ?? '', csrf))
        throw new ApiFailure('forbidden', `Send the ${CSRF_HEADER} header with the csrfToken of GET /api/v1/session.`)
    }
    c.set('session', session)
    await next()
  })

  app.get('/session', async (c) => {
    const session = c.get('session')
    const config = parseSignInConfig(c.env)
    const refreshedSid = await refreshSession(c, config, session)
    const csrfToken = await sessionCsrfToken(config, refreshedSid ?? session.sid)
    return c.json({
      githubId: session.githubId,
      login: session.login,
      csrfToken,
    } satisfies SessionResponse)
  })

  app.post('/session/sign-out', (c) => {
    clearSession(c)
    return c.body(null, 204)
  })

  app.get('/notes', async (c) => {
    const query = parsed(listNotesQuery, c.req.query())
    const page = await vaultStub(c.env).list(actorFor(c.get('session')), query)
    return c.json(page satisfies ListNotesResponse)
  })

  app.get('/folders', async (c) => {
    const query = parsed(foldersQuery, c.req.query())
    const folders = await vaultStub(c.env).folders(query)
    return c.json(folders satisfies FoldersResponse)
  })

  app.get('/search', async (c) => {
    const { q, limit, type, status, path_prefix, tags, since } = parsed(searchNotesQuery, c.req.query())
    const filters = {
      ...(type && { type }),
      ...(status && { status }),
      ...(path_prefix && { path_prefix }),
      ...(tags && { tags }),
      ...(since && { since }),
    }
    const found = await hybridSearch(actorFor(c.get('session')), { query: q, limit, filters })
    return c.json(found satisfies SearchNotesResponse)
  })

  app.get('/graph', async (c) => {
    const { status, type, path_prefix, include_unresolved } = parsed(graphQuery, c.req.query())
    const graph = await vaultStub(c.env).graph({
      ...(status && { status }),
      ...(type && { type }),
      ...(path_prefix && { path_prefix }),
      include_unresolved,
    })
    return c.json(graph satisfies GraphResponse)
  })

  app.post('/notes', async (c) => {
    const input = await jsonBody(c, createNoteBody)
    const { written } = await writeWithDedup(actorFor(c.get('session')), input)
    return c.json(written satisfies CreateNoteResponse)
  })

  app.get('/notes/:id', async (c) => {
    const id = noteId(c)
    const { notes } = await vaultStub(c.env).read(actorFor(c.get('session')), {
      refs: [id],
      include_links: true,
    })
    if (!notes[0])
      throw new ApiFailure('not_found', `Note ${id} does not exist.`)
    const { lines: _lines, ...note } = notes[0]
    return c.json({
      note: {
        ...note,
        lang: langOf(`${note.title}\n${note.body}`),
      },
    } satisfies NoteResponse)
  })

  app.patch('/notes/:id', async (c) => {
    const id = noteId(c)
    const input = await jsonBody(c, editNoteBody)
    const edited = await vaultStub(c.env).edit(actorFor(c.get('session')), { id, ...input })
    return c.json(edited satisfies EditNoteResponse)
  })

  app.get('/notes/:id/versions', async (c) => {
    const id = noteId(c)
    const versions = await vaultStub(c.env).versions(id)
    if (!versions)
      throw new ApiFailure('not_found', `Note ${id} does not exist.`)
    return c.json({ versions } satisfies VersionsResponse)
  })

  app.get('/notes/:id/versions/:version', async (c) => {
    const id = noteId(c)
    const number = parsed(versionParam, c.req.param('version'))
    const version = await vaultStub(c.env).version(id, number)
    if (!version)
      throw new ApiFailure('not_found', `Note ${id} has no version ${number}.`)
    return c.json({ version } satisfies NoteVersionResponse)
  })

  app.post('/notes/:id/restore', async (c) => {
    const id = noteId(c)
    const input = await jsonBody(c, restoreNoteBody)
    const restored = await vaultStub(c.env).restore(actorFor(c.get('session')), { id, ...input })
    return c.json(restored satisfies RestoreNoteResponse)
  })

  app.post('/notes/:id/forget', async (c) => {
    const id = noteId(c)
    const { mode, reason } = await jsonBody(c, forgetNoteBody)
    const forgotten = await vaultStub(c.env).forget(actorFor(c.get('session')), {
      ids: [id],
      mode,
      reason,
    })
    const [outcome] = forgotten.results
    if (outcome?.result === 'not_found')
      throw new ApiFailure('not_found', `Note ${id} does not exist.`)
    if (outcome?.result === 'refused')
      throw new ApiFailure('conflict', outcome.message)
    return c.json(forgotten satisfies ForgetNoteResponse)
  })

  app.post('/notes/:id/unarchive', async (c) => {
    const id = noteId(c)
    const input = await jsonBody(c, unarchiveNoteBody)
    const unarchived = await vaultStub(c.env).unarchive(actorFor(c.get('session')), { id, ...input })
    return c.json(unarchived satisfies UnarchiveNoteResponse)
  })

  app.get('/audit', async (c) => {
    const query = parsed(auditQuery, c.req.query())
    const page = await vaultStub(c.env).audit(query)
    return c.json(page satisfies AuditResponse)
  })

  app.get('/export', c => exportResponse(c.env))

  app.post('/import', async (c) => {
    const read = await readImportBody(c.req.raw)
    if (!read.ok)
      return c.json({ error: 'invalid_request', message: read.message } satisfies ApiError, read.status)
    return c.json(await importFiles(c.env, actorFor(c.get('session')), read.body))
  })

  app.get('/health', async c => c.json(await vaultHealth(c.env) satisfies HealthResponse))
  app.get('/status', async (c) => {
    const stub = vaultStub(c.env)
    const [status, collections] = await Promise.all([
      stub.status(),
      stub.collections(),
    ])
    return c.json({
      ...status,
      collections,
    } satisfies StatusResponse)
  })

  app.get('/drift', async c => c.json(await vaultStub(c.env).drift() satisfies DriftReport))

  app.get('/tokens', async (c) => {
    const tokens = await listTokens(c.env.OAUTH_KV)
    return c.json({
      tokens: tokens.map(tokenSummary),
    } satisfies TokensResponse)
  })

  app.post('/tokens', async (c) => {
    const { name, scopes, expires_in_days } = await jsonBody(c, createTokenBody)
    const { token, record } = await createToken(c.env.OAUTH_KV, {
      name,
      scopes,
      expiresInDays: expires_in_days,
      owner: c.get('session'),
    })
    return c.json({
      token,
      record: tokenSummary({ ...record, status: 'active', revokedAt: null }),
    } satisfies CreateTokenResponse, 201)
  })

  app.delete('/tokens/:id', async (c) => {
    if (!await revokeToken(c.env.OAUTH_KV, c.req.param('id')))
      throw new ApiFailure('not_found', 'No active token has this ID.')
    return c.body(null, 204)
  })

  app.get('/clients', async (c) => {
    const clients = await listClients(c.env.OAUTH_PROVIDER, c.get('session'))
    return c.json({ clients } satisfies ClientsResponse)
  })

  app.delete('/clients/:clientId', async (c) => {
    await revokeClient(c.env.OAUTH_PROVIDER, c.env.OAUTH_KV, c.get('session'), c.req.param('clientId'))
    return c.body(null, 204)
  })

  app.route('/', backupRoutes())

  app.all('*', () => {
    throw new ApiFailure('not_found', 'No such API route.')
  })

  app.onError((error, c) => {
    const known = toApiFailure(error)
    if (known)
      return failure(c, known)
    console.error('api request failed', { path: c.req.path, error })
    return failure(c, new ApiFailure('internal', 'The request failed. Try again.'))
  })

  return app
}
