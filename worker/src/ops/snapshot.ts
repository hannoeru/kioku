import type { ZipEntry } from '../api/zip'
import type { VaultDurableObject } from '../vault'
import type { SnapshotRecord, SnapshotTable } from './model'
import { zipStream } from '../api/zip'
import { vaultStub } from '../vault/stub'
import { snapshotTables } from './model'

export const SNAPSHOT_FORMAT = 1
export const SNAPSHOT_PREFIX = 'snapshots/'
// R2 needs every part but the last to be at least 5 MiB and all of the same size.
export const PART_BYTES = 8 * 1024 * 1024

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT
  vault: string
  created_at: string
  migrations: number
  counts: Record<'notes' | SnapshotTable, number>
}

const encoder = new TextEncoder()

export function snapshotKey(vault: string, day: Date): string {
  return `${SNAPSHOT_PREFIX}${vault}/${day.toISOString().slice(0, 10)}.zip`
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

async function* snapshotEntries(stub: DurableObjectStub<VaultDurableObject>, manifest: SnapshotManifest): AsyncGenerator<ZipEntry> {
  const modified = new Date(manifest.created_at)
  let after: string | null = null
  do {
    const page = await stub.exportPage(after)
    for (const file of page.files) {
      yield {
        name: `notes/${file.path}.md`,
        data: file.data,
        modified: new Date(file.updated_at),
      }
      manifest.counts.notes++
    }
    after = page.next
  } while (after !== null)

  for (const table of snapshotTables) {
    const parts: Uint8Array[] = []
    let cursor: number | null = null
    do {
      const page = await stub.snapshotRows(table, cursor)
      parts.push(page.data)
      manifest.counts[table] += page.rows
      cursor = page.next
    } while (cursor !== null)
    yield {
      name: `${table}.jsonl`,
      data: concat(parts),
      modified,
    }
  }

  yield {
    name: 'manifest.json',
    data: encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
    modified,
  }
}

export async function uploadStream(bucket: R2Bucket, key: string, stream: ReadableStream<Uint8Array>, options: R2MultipartOptions, partBytes = PART_BYTES): Promise<number> {
  const upload = await bucket.createMultipartUpload(key, options)
  const parts: R2UploadedPart[] = []
  let buffer = new Uint8Array(partBytes)
  let filled = 0
  let total = 0
  const flush = async (data: Uint8Array) => {
    parts.push(await upload.uploadPart(parts.length + 1, data))
    total += data.length
  }
  try {
    for await (const chunk of stream) {
      let at = 0
      while (at < chunk.length) {
        const take = Math.min(chunk.length - at, partBytes - filled)
        buffer.set(chunk.subarray(at, at + take), filled)
        filled += take
        at += take
        if (filled === partBytes) {
          await flush(buffer)
          buffer = new Uint8Array(partBytes)
          filled = 0
        }
      }
    }
    if (filled > 0 || parts.length === 0)
      await flush(buffer.subarray(0, filled))
    await upload.complete(parts)
    return total
  }
  catch (error) {
    await upload.abort()
    throw error
  }
}

export async function writeSnapshot(env: Env, vault: string, day: Date): Promise<SnapshotRecord> {
  const stub = vaultStub(env, vault)
  const { migrations } = await stub.health()
  const createdAt = new Date().toISOString()
  const manifest: SnapshotManifest = {
    format: SNAPSHOT_FORMAT,
    vault,
    created_at: createdAt,
    migrations,
    counts: {
      notes: 0,
      note_versions: 0,
      audit: 0,
      tombstones: 0,
      links: 0,
      observations: 0,
    },
  }
  const key = snapshotKey(vault, day)
  const bytes = await uploadStream(env.MIRROR, key, zipStream(snapshotEntries(stub, manifest)), {
    httpMetadata: { contentType: 'application/zip' },
    customMetadata: {
      format: String(SNAPSHOT_FORMAT),
      created_at: createdAt,
    },
  })
  const record = { at: createdAt, key, bytes }
  await stub.recordSnapshot(record)
  return record
}
