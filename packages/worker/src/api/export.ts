import type { AuthBindings } from '../auth/routes'
import type { NoteStatus } from '../markdown/note'
import type { ZipEntry } from './zip'
import { Hono } from 'hono'
import { z } from 'zod'
import { mirrorKey } from '../indexer/mirror'
import { vaultStub } from '../vault/stub'
import { authenticatePat, noStore, plainText, refuseVaultRead } from './pat'
import { zipStream } from './zip'

export const EXPORT_FORMAT = 1

export interface ExportManifest {
  format: typeof EXPORT_FORMAT
  vault: string
  exported_at: string
  notes: { id: string, path: string, version: number, status: NoteStatus }[]
}

const querySchema = z.object({
  vault: z.string().optional(),
})

const encoder = new TextEncoder()

export function exportRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get('/api/export', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    const query = querySchema.safeParse(c.req.query())
    if (!query.success)
      return plainText(`Bad query: ${z.prettifyError(query.error)}`, 400)
    const vault = query.data.vault ?? access.record.vaults[0]!
    const refused = refuseVaultRead(access.record, vault)
    if (refused)
      return refused
    return exportResponse(c.env, vault)
  })

  return app
}

export function exportResponse(env: Env, vault: string): Response {
  const exportedAt = new Date()
  const filename = `kioku-${vault}-${exportedAt.toISOString().slice(0, 10)}.zip`
  return new Response(zipStream(vaultEntries(env, vault, exportedAt)), {
    headers: {
      ...noStore,
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}

async function* vaultEntries(env: Env, vault: string, exportedAt: Date): AsyncGenerator<ZipEntry> {
  const stub = vaultStub(env, vault)
  const manifest: ExportManifest = {
    format: EXPORT_FORMAT,
    vault,
    exported_at: exportedAt.toISOString(),
    notes: [],
  }
  let after: string | null = null
  do {
    const page = await stub.exportPage(after)
    for (const file of page.files) {
      yield {
        name: mirrorKey(vault, file.path),
        data: file.data,
        modified: new Date(file.updated_at),
      }
      manifest.notes.push({
        id: file.id,
        path: file.path,
        version: file.version,
        status: file.status,
      })
    }
    after = page.next
  } while (after !== null)
  yield {
    name: 'manifest.json',
    data: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
    modified: exportedAt,
  }
}
