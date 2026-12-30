import type { DriftReport } from '../api/v1/contract'
import type { MirrorObject } from '../indexer/mirror'
import { listMirrors, mirrorKey } from '../indexer/mirror'
import { vaultStub } from '../vault/stub'

const LIST_PAGE = 1000

async function keysUnchangedSinceListing(bucket: R2Bucket, listed: Map<string, MirrorObject>, keys: string[]): Promise<string[]> {
  const heads = await Promise.all(keys.map(key => bucket.head(key)))
  return keys.filter((key, at) => heads[at]?.etag === listed.get(key)!.etag)
}

export async function reconcileVault(env: Env): Promise<DriftReport> {
  const stub = vaultStub(env)
  const mirrorsListedBeforeNotes = await listMirrors(env.MIRROR)
  const expectedKeys = new Set<string>()
  const missingVectors: string[] = []
  const staleMirrors: string[] = []
  let notes = 0

  let after: string | null = null
  do {
    const page = await stub.reconcilePage(after)
    for (const note of page.notes) {
      notes++
      const key = mirrorKey(note.path)
      expectedKeys.add(key)
      const mirror = mirrorsListedBeforeNotes.get(key)
      if (!mirror || mirror.id !== note.id || !(mirror.version >= note.version))
        staleMirrors.push(note.id)
      if (!note.vectors_current)
        missingVectors.push(note.id)
    }
    after = page.next
  } while (after !== null)

  const orphanMirrors = await keysUnchangedSinceListing(env.MIRROR, mirrorsListedBeforeNotes, [
    ...mirrorsListedBeforeNotes.keys(),
  ].filter(key => !expectedKeys.has(key)))

  const { enqueued } = await stub.repair({
    vectors: missingVectors,
    mirrors: staleMirrors,
  })
  for (let at = 0; at < orphanMirrors.length; at += LIST_PAGE)
    await env.MIRROR.delete(orphanMirrors.slice(at, at + LIST_PAGE))

  const report: DriftReport = {
    checked_at: new Date().toISOString(),
    notes,
    missing_vectors: missingVectors,
    stale_mirrors: staleMirrors,
    orphan_mirrors: orphanMirrors,
    repaired: enqueued + orphanMirrors.length,
  }
  await stub.recordDrift(report)
  return report
}
