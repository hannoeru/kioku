import type { Actor } from '../../vault/model'
import type { ApiError } from './contract'
import { importFiles, readImportBody } from '../import'

export async function importVault(env: Env, actor: Actor, vault: string, request: Request): Promise<Response> {
  const parsed = await readImportBody(request)
  if (!parsed.ok) {
    return Response.json({ error: 'invalid_request', message: parsed.message } satisfies ApiError, {
      status: parsed.status,
      headers: { 'Cache-Control': 'no-store' },
    })
  }
  return Response.json(await importFiles(env, actor, vault, parsed.body), {
    headers: { 'Cache-Control': 'no-store' },
  })
}
