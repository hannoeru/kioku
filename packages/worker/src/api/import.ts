import type { AuthBindings } from '../auth/routes'
import type { Actor } from '../vault/model'
import type { ImportResult } from './v1/contract'
import { Hono } from 'hono'
import { z } from 'zod'
import { normalizeClientName } from '../auth/props'
import { hasScopes } from '../auth/scopes'
import { embedBatches } from '../indexer/vectors'
import { dedupText, embedQueries } from '../search/semantic'
import { parseImportFile } from '../vault/import'
import { vaultStub } from '../vault/stub'
import { byteLength } from '../vault/text'
import { authenticatePat, noStore, plainText } from './pat'
import { IMPORT_FILE_MAX_BYTES, IMPORT_REQUEST_MAX_BYTES, importBody } from './v1/contract'

type ImportBody = z.output<typeof importBody>

type ParsedBody
  = | { ok: true, body: ImportBody }
    | { ok: false, status: 400 | 413, message: string }

const decoder = new TextDecoder()

export async function readCapped(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get('Content-Length') ?? 0) > max)
    return null
  if (!request.body)
    return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body) {
    size += chunk.byteLength
    if (size > max)
      return null
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return decoder.decode(bytes)
}

export async function readImportBody(request: Request): Promise<ParsedBody> {
  const text = await readCapped(request, IMPORT_REQUEST_MAX_BYTES)
  if (text === null)
    return { ok: false, status: 413, message: `An import batch is at most ${IMPORT_REQUEST_MAX_BYTES} bytes. Send fewer files per request.` }
  let json: unknown
  try {
    json = JSON.parse(text)
  }
  catch {
    return { ok: false, status: 400, message: 'The request body is not JSON.' }
  }
  const parsed = importBody.safeParse(json)
  return parsed.success
    ? { ok: true, body: parsed.data }
    : {
        ok: false,
        status: 400,
        message: z.prettifyError(parsed.error),
      }
}

// The duplicate check vectors of the texts, in as few Workers AI calls as the batch limits allow. A failed batch falls
// back to the keyword check for its files.
async function meaningVectors(env: Env, vault: string, texts: string[]): Promise<(number[] | undefined)[]> {
  const vectors: (number[] | undefined)[] = []
  for (const batch of embedBatches(texts)) {
    try {
      vectors.push(...await embedQueries(env.AI, batch))
    }
    catch (error) {
      console.error('semantic duplicate check failed during import; using keyword only', { vault, error })
      vectors.push(...batch.map(() => undefined))
    }
  }
  return vectors
}

export async function importFiles(env: Env, actor: Actor, vault: string, { files, on_duplicate }: ImportBody): Promise<ImportResult> {
  const result: ImportResult = { created: 0, unchanged: 0, skipped: [] }
  const candidates = files.map((file) => {
    const bytes = byteLength(file.content)
    if (bytes > IMPORT_FILE_MAX_BYTES)
      return new Error(`the file is ${bytes} bytes; the limit is ${IMPORT_FILE_MAX_BYTES}`)
    try {
      return parseImportFile(file)
    }
    catch (error) {
      return error as Error
    }
  })
  const checked = candidates.flatMap((candidate, index) => candidate instanceof Error || candidate.format === 'kioku' || on_duplicate === 'create'
    ? []
    : [
        {
          index,
          text: dedupText(candidate.note.title, candidate.note.body),
        },
      ])
  const found = await meaningVectors(env, vault, checked.map(entry => entry.text))
  const vectors = new Map(checked.map((entry, at) => [entry.index, found[at]]))
  const stub = vaultStub(env, vault)
  for (const [index, candidate] of candidates.entries()) {
    const { path } = files[index]!
    if (candidate instanceof Error) {
      result.skipped.push({ path, reason: 'invalid', message: candidate.message })
      continue
    }
    const vector = vectors.get(index)
    try {
      const imported = await stub.importNote(actor, candidate.format === 'kioku'
        ? candidate
        : {
            ...candidate,
            on_duplicate,
            ...(vector && { vector }),
          })
      if (imported.status === 'skipped')
        result.skipped.push({ path, reason: imported.reason, message: imported.message })
      else
        result[imported.status]++
    }
    catch (error) {
      result.skipped.push({ path, reason: 'invalid', message: (error as Error).message })
    }
  }
  return result
}

export function importRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.post('/api/import', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    const { record } = access
    const vault = c.req.query('vault') ?? record.vaults[0]!
    if (!hasScopes(record.scopes, ['memory:write']))
      return plainText('This token does not have the memory:write scope.', 403)
    if (!record.vaults.includes(vault))
      return plainText(`Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)
    const parsed = await readImportBody(c.req.raw)
    if (!parsed.ok)
      return c.text(parsed.message, parsed.status, noStore)
    const actor: Actor = {
      clientId: `pat:${record.id}`,
      clientName: normalizeClientName(record.name) ?? `pat:${record.id}`,
      tokenId: record.id,
      githubId: record.githubId,
    }
    return c.json(await importFiles(c.env, actor, vault, parsed.body), 200, noStore)
  })

  return app
}
