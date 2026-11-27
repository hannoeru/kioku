import type { Context } from 'hono'
import type { GithubIdentity } from '../../auth/github'
import type { AuthBindings } from '../../auth/routes'
import type { TokenEntry } from '../../tokens/store'
import type { Actor } from '../../vault/model'
import type { VaultInfo } from '../../vault/registry'
import type { ApiError, AuditResponse, ClientsResponse, CreateNoteResponse, CreateTokenResponse, CreateVaultResponse, DriftReport, EditNoteResponse, EditVaultResponse, ForgetNoteResponse, GraphResponse, HealthResponse, ListNotesResponse, NoteResponse, NoteVersionResponse, RestoreNoteResponse, SearchNotesResponse, SessionResponse, TokensResponse, TokenSummary, UnarchiveNoteResponse, VaultsResponse, VaultStatusResponse, VersionsResponse } from './contract'
import { Hono } from 'hono'
import { z } from 'zod'
import { parseSignInConfig } from '../../auth/config'
import { sameSecret } from '../../auth/crypto'
import { clearSession, readSession, sessionCsrfToken } from '../../auth/session'
import { hybridSearch, writeWithDedup } from '../../search/hybrid'
import { createToken, listTokens, revokeToken } from '../../tokens/store'
import { noteIdSchema, versionSchema } from '../../vault/inputs'
import { registeredVaults, vaultNames, vaultRegistry } from '../../vault/registry'
import { vaultStub } from '../../vault/stub'
import { exportResponse } from '../export'
import { vaultsHealth } from '../health'
import { importFiles, readImportBody } from '../import'
import { listClients, revokeClient } from './clients'
import { auditQuery, createNoteBody, createTokenBody, createVaultBody, CSRF_HEADER, editNoteBody, editVaultBody, forgetNoteBody, graphQuery, listNotesQuery, restoreNoteBody, searchNotesQuery, unarchiveNoteBody } from './contract'
import { ApiFailure, toApiFailure } from './errors'

interface V1 {
  Bindings: AuthBindings
  Variables: { session: GithubIdentity, vaults: VaultInfo[] }
}

type V1Context = Context<V1>

const safeMethods = new Set(['GET', 'HEAD'])
const versionParam = z.coerce.number().pipe(versionSchema)

function parsed<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success)
    throw new ApiFailure('invalid_request', z.prettifyError(result.error))
  return result.data
}

async function jsonBody<T extends z.ZodType>(c: V1Context, schema: T): Promise<z.output<T>> {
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

function vaultName(c: V1Context): string {
  return c.req.param('vault')!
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
      const csrf = await sessionCsrfToken(c, config)
      if (!csrf || !await sameSecret(c.req.header(CSRF_HEADER) ?? '', csrf))
        throw new ApiFailure('forbidden', `Send the ${CSRF_HEADER} header with the csrfToken of GET /api/v1/session.`)
    }
    c.set('session', session)
    c.set('vaults', await registeredVaults(c.env))
    await next()
  })

  app.use('/vaults/:vault/*', async (c, next) => {
    const vault = vaultName(c)
    const names = vaultNames(c.get('vaults'))
    if (!names.includes(vault))
      throw new ApiFailure('not_found', `No vault is named ${JSON.stringify(vault)}. Vaults: ${names.join(', ')}.`)
    await next()
  })

  app.get('/session', async (c) => {
    const session = c.get('session')
    const csrfToken = await sessionCsrfToken(c, parseSignInConfig(c.env))
    return c.json({
      ...session,
      vaults: vaultNames(c.get('vaults')),
      csrfToken: csrfToken!,
    } satisfies SessionResponse)
  })

  app.post('/session/sign-out', (c) => {
    clearSession(c)
    return c.body(null, 204)
  })

  app.get('/vaults', c => c.json({
    vaults: c.get('vaults'),
  } satisfies VaultsResponse))

  app.post('/vaults', async (c) => {
    const { name } = await jsonBody(c, createVaultBody)
    const vault = await vaultRegistry(c.env).create(name)
    if (!vault)
      throw new ApiFailure('conflict', `A vault named ${JSON.stringify(name)} exists.`)
    return c.json({ vault } satisfies CreateVaultResponse, 201)
  })

  app.patch('/vaults/:vault', async (c) => {
    const { description } = await jsonBody(c, editVaultBody)
    const name = vaultName(c)
    const vault = await vaultRegistry(c.env).describe(name, description)
    if (!vault)
      throw new ApiFailure('not_found', `No vault is named ${JSON.stringify(name)}.`)
    return c.json({ vault } satisfies EditVaultResponse)
  })

  app.post('/vaults/:vault/default', async (c) => {
    const registry = vaultRegistry(c.env)
    await registry.setDefault(vaultName(c))
    return c.json({ vaults: await registry.list() } satisfies VaultsResponse)
  })

  app.get('/vaults/:vault/notes', async (c) => {
    const query = parsed(listNotesQuery, c.req.query())
    const page = await vaultStub(c.env, vaultName(c)).list(actorFor(c.get('session')), query)
    return c.json(page satisfies ListNotesResponse)
  })

  app.get('/vaults/:vault/search', async (c) => {
    const { q, limit, type, status, path_prefix, tags, since } = parsed(searchNotesQuery, c.req.query())
    const filters = {
      ...(type && { type }),
      ...(status && { status }),
      ...(path_prefix && { path_prefix }),
      ...(tags && { tags }),
      ...(since && { since }),
    }
    const found = await hybridSearch(vaultName(c), actorFor(c.get('session')), { query: q, limit, filters })
    return c.json(found satisfies SearchNotesResponse)
  })

  app.get('/vaults/:vault/graph', async (c) => {
    const { status, type, path_prefix, include_unresolved } = parsed(graphQuery, c.req.query())
    const graph = await vaultStub(c.env, vaultName(c)).graph({
      ...(status && { status }),
      ...(type && { type }),
      ...(path_prefix && { path_prefix }),
      include_unresolved,
    })
    return c.json(graph satisfies GraphResponse)
  })

  app.post('/vaults/:vault/notes', async (c) => {
    const input = await jsonBody(c, createNoteBody)
    const { written } = await writeWithDedup(vaultName(c), actorFor(c.get('session')), input)
    return c.json(written satisfies CreateNoteResponse)
  })

  app.get('/vaults/:vault/notes/:id', async (c) => {
    const id = noteId(c)
    const { notes } = await vaultStub(c.env, vaultName(c)).read(actorFor(c.get('session')), {
      refs: [id],
      include_links: true,
    })
    if (!notes[0])
      throw new ApiFailure('not_found', `Note ${id} does not exist.`)
    const { lines: _lines, ...note } = notes[0]
    return c.json({ note } satisfies NoteResponse)
  })

  app.patch('/vaults/:vault/notes/:id', async (c) => {
    const id = noteId(c)
    const input = await jsonBody(c, editNoteBody)
    const edited = await vaultStub(c.env, vaultName(c)).edit(actorFor(c.get('session')), { id, ...input })
    return c.json(edited satisfies EditNoteResponse)
  })

  app.get('/vaults/:vault/notes/:id/versions', async (c) => {
    const id = noteId(c)
    const versions = await vaultStub(c.env, vaultName(c)).versions(id)
    if (!versions)
      throw new ApiFailure('not_found', `Note ${id} does not exist.`)
    return c.json({ versions } satisfies VersionsResponse)
  })

  app.get('/vaults/:vault/notes/:id/versions/:version', async (c) => {
    const id = noteId(c)
    const number = parsed(versionParam, c.req.param('version'))
    const version = await vaultStub(c.env, vaultName(c)).version(id, number)
    if (!version)
      throw new ApiFailure('not_found', `Note ${id} has no version ${number}.`)
    return c.json({ version } satisfies NoteVersionResponse)
  })

  app.post('/vaults/:vault/notes/:id/restore', async (c) => {
    const id = noteId(c)
    const input = await jsonBody(c, restoreNoteBody)
    const restored = await vaultStub(c.env, vaultName(c)).restore(actorFor(c.get('session')), { id, ...input })
    return c.json(restored satisfies RestoreNoteResponse)
  })

  app.post('/vaults/:vault/notes/:id/forget', async (c) => {
    const id = noteId(c)
    const { mode, reason } = await jsonBody(c, forgetNoteBody)
    const forgotten = await vaultStub(c.env, vaultName(c)).forget(actorFor(c.get('session')), {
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

  app.post('/vaults/:vault/notes/:id/unarchive', async (c) => {
    const id = noteId(c)
    const input = await jsonBody(c, unarchiveNoteBody)
    const unarchived = await vaultStub(c.env, vaultName(c)).unarchive(actorFor(c.get('session')), { id, ...input })
    return c.json(unarchived satisfies UnarchiveNoteResponse)
  })

  app.get('/vaults/:vault/audit', async (c) => {
    const query = parsed(auditQuery, c.req.query())
    const page = await vaultStub(c.env, vaultName(c)).audit(query)
    return c.json(page satisfies AuditResponse)
  })

  app.get('/vaults/:vault/export', c => exportResponse(c.env, vaultName(c)))

  app.post('/vaults/:vault/import', async (c) => {
    const read = await readImportBody(c.req.raw)
    if (!read.ok)
      return c.json({ error: 'invalid_request', message: read.message } satisfies ApiError, read.status)
    return c.json(await importFiles(c.env, actorFor(c.get('session')), vaultName(c), read.body))
  })

  app.get('/health', async c => c.json(await vaultsHealth(c.env, c.get('vaults')) satisfies HealthResponse))
  app.get('/vaults/:vault/status', async (c) => {
    const name = vaultName(c)
    const stub = vaultStub(c.env, name)
    const [status, collections] = await Promise.all([
      stub.status(),
      stub.collections(),
    ])
    return c.json({
      name,
      description: c.get('vaults').find(vault => vault.name === name)!.description,
      ...status,
      collections,
    } satisfies VaultStatusResponse)
  })

  app.get('/vaults/:vault/drift', async c => c.json(await vaultStub(c.env, vaultName(c)).drift() satisfies DriftReport))

  app.get('/tokens', async (c) => {
    const tokens = await listTokens(c.env.OAUTH_KV)
    return c.json({
      tokens: tokens.map(tokenSummary),
    } satisfies TokensResponse)
  })

  app.post('/tokens', async (c) => {
    const { name, scopes, vaults, expires_in_days } = await jsonBody(c, createTokenBody)
    const names = vaultNames(c.get('vaults'))
    const refused = vaults.filter(vault => !names.includes(vault))
    if (refused.length > 0)
      throw new ApiFailure('invalid_request', `No vault is named ${refused.join(', ')}. Vaults: ${names.join(', ')}.`)
    const { token, record } = await createToken(c.env.OAUTH_KV, {
      name,
      scopes,
      vaults: names.filter(vault => vaults.includes(vault)),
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
