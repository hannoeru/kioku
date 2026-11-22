import type { Session } from './session.ts'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { parsePublicOrigin } from './origin.ts'

export interface ExportOptions {
  origin: string
  token: string | undefined
  vault?: string
  out?: string
  cwd: string
}

function attachmentName(header: string | null): string | undefined {
  const name = header?.match(/filename="([^"/\\]+)"/)?.[1]
  return name && /^[\w.-]+$/.test(name)
    ? name
    : undefined
}

export async function exportVault(session: Session, options: ExportOptions): Promise<string> {
  if (!options.token)
    throw new Error('Set KIOKU_TOKEN to a personal access token with the memory:read scope. Create one at <origin>/settings/tokens.')
  session.masker.add(options.token)
  const origin = parsePublicOrigin(options.origin)
  const url = new URL('/api/export', origin)
  if (options.vault)
    url.searchParams.set('vault', options.vault)
  session.say(`GET ${url}`)
  const response = await session.fetch(url, {
    headers: { authorization: `Bearer ${options.token}` },
  })
  if (response.status === 401) {
    throw new Error(`${origin} refused KIOKU_TOKEN (401). Use a personal access token with the memory:read scope${options.vault
      ? ` and the vault ${options.vault}`
      : ''}. Create one at ${origin}/settings/tokens.`)
  }
  if (!response.ok || !response.body)
    throw new Error(`GET ${url} returned HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  const type = response.headers.get('content-type') ?? ''
  if (!type.startsWith('application/zip'))
    throw new Error(`GET ${url} returned ${type || 'no content type'}, not application/zip.`)
  const date = new Date().toISOString().slice(0, 10)
  const path = resolve(options.cwd, options.out ?? attachmentName(response.headers.get('content-disposition')) ?? `kioku-${options.vault ?? 'export'}-${date}.zip`)
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(path, { flags: 'wx' }))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(`${path} exists. kioku export does not overwrite files. Pass --out with a new file name.`)
    await rm(path, { force: true })
    throw error
  }
  session.say(`Wrote ${path}.`)
  return path
}
