import type { AuthBindings } from '../auth/routes'
import type { NoteStatus } from '../markdown/note'
import type { ExportFile } from '../vault'
import type { ZipEntry } from './zip'
import { Hono } from 'hono'
import { mirrorKey } from '../indexer/mirror'
import { vaultStub } from '../vault/stub'
import { authenticatePat, noStore, refuseScope } from './pat'
import { zipStream } from './zip'

export const EXPORT_FORMAT = 1

export interface ExportManifest {
  format: typeof EXPORT_FORMAT
  exported_at: string
  notes: { id: string, path: string, version: number, status: NoteStatus }[]
}

const encoder = new TextEncoder()

export function exportRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get('/api/export', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    return refuseScope(access.record, 'memory:read') ?? exportResponse(c.env)
  })

  return app
}

export function exportResponse(env: Env): Response {
  const exportedAt = new Date()
  const filename = `kioku-${exportedAt.toISOString().slice(0, 10)}.zip`
  return new Response(zipStream(vaultEntries(env, exportedAt)), {
    headers: {
      ...noStore,
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  })
}

// Every note in the export layout: `notes/<path>.md` in the mirror format, in note ID order.
export async function* exportFiles(env: Env): AsyncGenerator<ExportFile & { name: string }> {
  const stub = vaultStub(env)
  let after: string | null = null
  do {
    const page = await stub.exportPage(after)
    for (const file of page.files) {
      yield {
        ...file,
        name: mirrorKey(file.path),
      }
    }
    after = page.next
  } while (after !== null)
}

async function* vaultEntries(env: Env, exportedAt: Date): AsyncGenerator<ZipEntry> {
  const manifest: ExportManifest = {
    format: EXPORT_FORMAT,
    exported_at: exportedAt.toISOString(),
    notes: [],
  }
  for await (const file of exportFiles(env)) {
    yield {
      name: file.name,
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
  yield {
    name: 'manifest.json',
    data: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
    modified: exportedAt,
  }
}
