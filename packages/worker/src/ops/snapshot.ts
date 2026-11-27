import type { ZipEntry } from '../api/zip'
import type { VaultDurableObject } from '../vault'
import type { SnapshotTable } from './model'
import { zipStream } from '../api/zip'
import { vaultStub } from '../vault/stub'
import { snapshotTables } from './model'

export const SNAPSHOT_FORMAT = 1
export const SNAPSHOT_PREFIX = 'snapshots/'
// R2 needs every part but the last to be at least 5 MiB and all of the same size.
export const PART_BYTES = 8 * 1024 * 1024

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT
  created_at: string
  migrations: number
  counts: Record<'notes' | SnapshotTable, number>
}

const encoder = new TextEncoder()

// The nightly snapshot has the local date of its run in the backup time zone. Each nightly run has a later local date than
// the one before (ops/schedule.ts), so two nightly snapshots never have the same name. A UTC date can repeat: a run at 23:45
// and, after a change of the backup time, one at 00:00 the next local day can fall on one UTC date.
// A snapshot taken now has the UTC time to the second, so it never replaces a nightly one.
const SNAPSHOT_NAME = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?\.zip$/
const LIST_LIMIT = 1000
const DAY_MS = 86_400_000

export type SnapshotKind = 'nightly' | 'manual'

export interface SnapshotSummary {
  name: string
  key: string
  kind: SnapshotKind
  created_at: string
  size: number
}

export function snapshotKey(date: string): string {
  return `${SNAPSHOT_PREFIX}${date}.zip`
}

function manualSnapshotKey(at: Date): string {
  const iso = at.toISOString()
  return `${SNAPSHOT_PREFIX}${iso.slice(0, 10)}T${iso.slice(11, 19).replaceAll(':', '')}Z.zip`
}

// The kind of a snapshot file name, or null when the name is not one that Kioku writes.
export function snapshotKind(name: string): SnapshotKind | null {
  const match = SNAPSHOT_NAME.exec(name)
  if (!match)
    return null
  const [, date, hours = '00', minutes = '00', seconds = '00'] = match
  const iso = `${date}T${hours}:${minutes}:${seconds}.000Z`
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== iso)
    return null
  return match[2] === undefined
    ? 'nightly'
    : 'manual'
}

function summary(object: R2Object): SnapshotSummary | null {
  const name = object.key.slice(SNAPSHOT_PREFIX.length)
  const kind = snapshotKind(name)
  return kind && {
    name,
    key: object.key,
    kind,
    created_at: object.customMetadata?.created_at ?? object.uploaded.toISOString(),
    size: object.size,
  }
}

async function snapshotObjects(bucket: R2Bucket): Promise<R2Object[]> {
  const objects: R2Object[] = []
  let cursor: string | undefined
  do {
    const listed = await bucket.list({
      prefix: SNAPSHOT_PREFIX,
      limit: LIST_LIMIT,
      cursor,
      include: ['customMetadata'],
    })
    objects.push(...listed.objects)
    cursor = listed.truncated
      ? listed.cursor
      : undefined
  } while (cursor !== undefined)
  return objects
}

// Newest first.
export async function listSnapshots(bucket: R2Bucket): Promise<SnapshotSummary[]> {
  return (await snapshotObjects(bucket))
    .flatMap(object => summary(object) ?? [])
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.name.localeCompare(a.name))
}

// Deletes the snapshots that were uploaded more than the retention ago. Other objects under snapshots/ stay.
export async function pruneSnapshots(env: Env, now: Date): Promise<string[]> {
  const { snapshot_retention_days: retention } = await vaultStub(env).backupSettings()
  if (retention === null)
    return []
  const cutoff = now.getTime() - retention * DAY_MS
  const expired = (await snapshotObjects(env.MIRROR))
    .filter(object => snapshotKind(object.key.slice(SNAPSHOT_PREFIX.length)) !== null && object.uploaded.getTime() < cutoff)
    .map(object => object.key)
  for (let at = 0; at < expired.length; at += LIST_LIMIT)
    await env.MIRROR.delete(expired.slice(at, at + LIST_LIMIT))
  return expired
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

async function writeSnapshot(env: Env, key: string): Promise<SnapshotSummary> {
  const stub = vaultStub(env)
  const { migrations } = await stub.health()
  const createdAt = new Date().toISOString()
  const manifest: SnapshotManifest = {
    format: SNAPSHOT_FORMAT,
    created_at: createdAt,
    migrations,
    counts: Object.fromEntries(['notes', ...snapshotTables].map(table => [table, 0])) as SnapshotManifest['counts'],
  }
  const size = await uploadStream(env.MIRROR, key, zipStream(snapshotEntries(stub, manifest)), {
    httpMetadata: { contentType: 'application/zip' },
    customMetadata: {
      format: String(SNAPSHOT_FORMAT),
      created_at: createdAt,
    },
  })
  await stub.recordSnapshot(createdAt)
  const name = key.slice(SNAPSHOT_PREFIX.length)
  return {
    name,
    key,
    kind: snapshotKind(name)!,
    created_at: createdAt,
    size,
  }
}

export async function writeNightlySnapshot(env: Env, date: string): Promise<void> {
  await writeSnapshot(env, snapshotKey(date))
}

export function takeSnapshot(env: Env, now = new Date()): Promise<SnapshotSummary> {
  return writeSnapshot(env, manualSnapshotKey(now))
}
