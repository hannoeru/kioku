import type { DriftReport } from '../api/v1/contract'
import { mirrorKey, mirrorPrefix } from '../indexer/mirror'
import { deleteVectors } from '../indexer/vectors'
import { vectorId } from '../semantic/vectors'
import { vaultStub } from '../vault/stub'

const LIST_PAGE = 1000
const VECTOR_ID_BATCH = 20

interface MirrorObject {
  id: string | undefined
  version: number
  etag: string
}

interface ExpectedVector {
  noteId: string
  version: number
}

async function listMirrors(bucket: R2Bucket, vault: string): Promise<Map<string, MirrorObject>> {
  const found = new Map<string, MirrorObject>()
  let cursor: string | undefined
  do {
    const page = await bucket.list({
      prefix: mirrorPrefix(vault),
      cursor,
      limit: LIST_PAGE,
      include: ['customMetadata'],
    })
    for (const object of page.objects) {
      found.set(object.key, {
        id: object.customMetadata?.id,
        version: Number(object.customMetadata?.version),
        etag: object.etag,
      })
    }
    cursor = page.truncated
      ? page.cursor
      : undefined
  } while (cursor)
  return found
}

async function getVectors(vectorize: VectorizeIndex, ids: string[]): Promise<Map<string, VectorizeVector>> {
  const found = new Map<string, VectorizeVector>()
  for (let at = 0; at < ids.length; at += VECTOR_ID_BATCH) {
    for (const vector of await vectorize.getByIds(ids.slice(at, at + VECTOR_ID_BATCH)))
      found.set(vector.id, vector)
  }
  return found
}

// A new note can take an orphan's path after the listing; its mirror then has another etag and stays.
async function unchangedKeys(bucket: R2Bucket, listed: Map<string, MirrorObject>, keys: string[]): Promise<string[]> {
  const heads = await Promise.all(keys.map(key => bucket.head(key)))
  return keys.filter((key, at) => heads[at]?.etag === listed.get(key)!.etag)
}

interface Probe {
  noteId: string
  idx: number
  // A vector newer than the version read here belongs to a write that committed during the reconcile.
  upToVersion: number
}

// The Vectorize binding cannot list vectors, so orphans are found only at IDs that the vault can name:
// chunk positions after the last expected chunk, and every chunk of archived, task and deleted notes.
async function probeOrphans(vectorize: VectorizeIndex, vault: string, starts: Probe[]): Promise<string[]> {
  const orphans: string[] = []
  let frontier = starts
  while (frontier.length > 0) {
    const found = await getVectors(vectorize, frontier.map(probe => vectorId(vault, probe.noteId, probe.idx)))
    const hits = frontier.filter((probe) => {
      const version = found.get(vectorId(vault, probe.noteId, probe.idx))?.metadata?.version
      return version !== undefined && Number(version) <= probe.upToVersion
    })
    orphans.push(...hits.map(probe => vectorId(vault, probe.noteId, probe.idx)))
    frontier = hits.map(probe => ({ ...probe, idx: probe.idx + 1 }))
  }
  return orphans
}

export async function reconcileVault(env: Env, vault: string): Promise<DriftReport> {
  const stub = vaultStub(env, vault)
  // List R2 before reading the vault: a mirror is written only after its note commits, so every listed key of a live note is also in the pages read later.
  const mirrors = await listMirrors(env.MIRROR, vault)
  const expectedKeys = new Set<string>()
  const expectedVectors = new Map<string, ExpectedVector>()
  const missingVectors = new Set<string>()
  const staleMirrors: string[] = []
  const probes: Probe[] = []
  let notes = 0

  let after: string | null = null
  do {
    const page = await stub.reconcilePage(after)
    for (const note of page.notes) {
      notes++
      const key = mirrorKey(vault, note.path)
      expectedKeys.add(key)
      const mirror = mirrors.get(key)
      if (!mirror || mirror.id !== note.id || !(mirror.version >= note.version))
        staleMirrors.push(note.id)

      if (!note.wants_vectors) {
        probes.push({ noteId: note.id, idx: 0, upToVersion: note.version })
        continue
      }
      if (note.chunks.length === 0 || note.chunks.some((chunk, idx) => chunk.vector_id !== vectorId(vault, note.id, idx) || chunk.embedded_version !== note.version)) {
        missingVectors.add(note.id)
        continue
      }
      probes.push({ noteId: note.id, idx: note.chunks.length, upToVersion: note.version })
      for (const chunk of note.chunks)
        expectedVectors.set(chunk.vector_id!, { noteId: note.id, version: note.version })
    }
    after = page.next
  } while (after !== null)

  const stored = await getVectors(env.VECTORIZE, [
    ...expectedVectors.keys(),
  ])
  for (const [id, expected] of expectedVectors) {
    const vector = stored.get(id)
    if (vector?.namespace !== vault || vector.metadata?.note_id !== expected.noteId || vector.metadata.version !== expected.version)
      missingVectors.add(expected.noteId)
  }
  for (const id of await stub.deletedNoteIds())
    probes.push({ noteId: id, idx: 0, upToVersion: Infinity })
  const orphanVectors = await probeOrphans(env.VECTORIZE, vault, probes)
  const orphanMirrors = await unchangedKeys(env.MIRROR, mirrors, [
    ...mirrors.keys(),
  ].filter(key => !expectedKeys.has(key)))

  const { enqueued } = await stub.repair({
    vectors: [...missingVectors],
    mirrors: staleMirrors,
  })
  await deleteVectors(env.VECTORIZE, orphanVectors)
  for (let at = 0; at < orphanMirrors.length; at += LIST_PAGE)
    await env.MIRROR.delete(orphanMirrors.slice(at, at + LIST_PAGE))

  const report: DriftReport = {
    checked_at: new Date().toISOString(),
    notes,
    missing_vectors: [...missingVectors],
    orphan_vectors: orphanVectors,
    stale_mirrors: staleMirrors,
    orphan_mirrors: orphanMirrors,
    repaired: enqueued + orphanVectors.length + orphanMirrors.length,
  }
  await stub.recordDrift(report)
  return report
}
