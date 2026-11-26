import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { AuthBindings } from '../auth/routes'
import type { MemoryScope } from '../auth/scopes'
import type { TokenRecord } from '../tokens/store'
import type { Actor } from '../vault/model'
import type { ApiError } from './v1/contract'
import { Hono } from 'hono'
import { z } from 'zod'
import { normalizeClientName } from '../auth/props'
import { hasScopes } from '../auth/scopes'
import { COLLECTION_REQUEST_MAX_BYTES, collectionFilesBody, collectionNameSchema, collectionPlanBody, collectionPutBody, collectionRemoveBody } from '../vault/collections'
import { vaultStub } from '../vault/stub'
import { readCapped } from './import'
import { authenticatePat, noStore } from './pat'

interface Access {
  record: TokenRecord
  vault: string
  name: string
}

function failure(code: ApiError['error'], message: string, status: ContentfulStatusCode): Response {
  return Response.json({ error: code, message } satisfies ApiError, { status, headers: noStore })
}

function missing(name: string): Response {
  return failure('not_found', `The collection ${name} does not exist. Create it with PUT /api/collections/${name}.`, 404)
}

async function access(env: Env, request: Request, scope: MemoryScope, name: string | undefined): Promise<Access | Response> {
  const authenticated = await authenticatePat(env, request.headers.get('Authorization') ?? undefined)
  if (authenticated instanceof Response)
    return authenticated
  const { record } = authenticated
  const vault = new URL(request.url).searchParams.get('vault') ?? record.vaults[0]!
  if (!hasScopes(record.scopes, [scope]))
    return failure('forbidden', `This token does not have the ${scope} scope.`, 403)
  if (!record.vaults.includes(vault))
    return failure('forbidden', `Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)
  if (name !== undefined) {
    const parsed = collectionNameSchema.safeParse(name)
    if (!parsed.success)
      return failure('invalid_request', `Collection name ${JSON.stringify(name)}: ${parsed.error.issues[0]!.message}.`, 400)
  }
  return { record, vault, name: name ?? '' }
}

async function readBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.output<T> | Response> {
  const text = await readCapped(request, COLLECTION_REQUEST_MAX_BYTES)
  if (text === null)
    return failure('invalid_request', `A collection request is at most ${COLLECTION_REQUEST_MAX_BYTES} bytes. Send fewer files per request.`, 413)
  let json: unknown
  try {
    json = text === ''
      ? {}
      : JSON.parse(text)
  }
  catch {
    return failure('invalid_request', 'The request body is not JSON.', 400)
  }
  const parsed = schema.safeParse(json)
  return parsed.success
    ? parsed.data
    : failure('invalid_request', z.prettifyError(parsed.error), 400)
}

function patActor(record: TokenRecord): Actor {
  return {
    clientId: `pat:${record.id}`,
    clientName: normalizeClientName(record.name) ?? `pat:${record.id}`,
    tokenId: record.id,
    githubId: record.githubId,
  }
}

export function collectionRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get('/api/collections', async (c) => {
    const allowed = await access(c.env, c.req.raw, 'memory:read', undefined)
    if (allowed instanceof Response)
      return allowed
    return c.json({ collections: await vaultStub(c.env, allowed.vault).collections() }, 200, noStore)
  })

  app.put('/api/collections/:name', async (c) => {
    const allowed = await access(c.env, c.req.raw, 'memory:write', c.req.param('name'))
    if (allowed instanceof Response)
      return allowed
    const body = await readBody(c.req.raw, collectionPutBody)
    if (body instanceof Response)
      return body
    const result = await vaultStub(c.env, allowed.vault).putCollection({
      name: allowed.name,
      ...body,
      admin: hasScopes(allowed.record.scopes, ['memory:admin']),
    })
    if (result.status === 'ok')
      return c.json(result.collection, 200, noStore)
    return result.status === 'forbidden'
      ? failure('forbidden', result.message, 403)
      : failure('conflict', result.message, 409)
  })

  app.post('/api/collections/:name/plan', async (c) => {
    const allowed = await access(c.env, c.req.raw, 'memory:write', c.req.param('name'))
    if (allowed instanceof Response)
      return allowed
    const body = await readBody(c.req.raw, collectionPlanBody)
    if (body instanceof Response)
      return body
    const plan = await vaultStub(c.env, allowed.vault).planCollection({ name: allowed.name, ...body })
    return plan === null
      ? missing(allowed.name)
      : c.json(plan, 200, noStore)
  })

  app.post('/api/collections/:name/files', async (c) => {
    const allowed = await access(c.env, c.req.raw, 'memory:write', c.req.param('name'))
    if (allowed instanceof Response)
      return allowed
    const body = await readBody(c.req.raw, collectionFilesBody)
    if (body instanceof Response)
      return body
    const results = await vaultStub(c.env, allowed.vault).uploadCollectionFiles(patActor(allowed.record), { name: allowed.name, ...body })
    return results === null
      ? missing(allowed.name)
      : c.json({ results }, 200, noStore)
  })

  app.post('/api/collections/:name/remove', async (c) => {
    const allowed = await access(c.env, c.req.raw, 'memory:write', c.req.param('name'))
    if (allowed instanceof Response)
      return allowed
    const body = await readBody(c.req.raw, collectionRemoveBody)
    if (body instanceof Response)
      return body
    const removed = await vaultStub(c.env, allowed.vault).removeCollectionFiles(patActor(allowed.record), { name: allowed.name, ...body })
    return removed === null
      ? missing(allowed.name)
      : c.json(removed, 200, noStore)
  })

  app.delete('/api/collections/:name', async (c) => {
    const allowed = await access(c.env, c.req.raw, 'memory:write', c.req.param('name'))
    if (allowed instanceof Response)
      return allowed
    const removed = await vaultStub(c.env, allowed.vault).deleteCollection(patActor(allowed.record), allowed.name)
    return removed === null
      ? missing(allowed.name)
      : c.json(removed, 200, noStore)
  })

  return app
}
