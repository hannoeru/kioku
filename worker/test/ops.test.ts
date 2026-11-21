import type { DriftReport } from '../src/api/v1/contract'
import type { SnapshotManifest } from '../src/ops/snapshot'
import type { VaultDurableObject } from '../src/vault'
import type { IndexJob } from '../src/vault/model'
import { createExecutionContext, createMessageBatch, createScheduledController, getQueueResult, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { driftRoutes } from '../src/api/v1/drift'
import worker from '../src/index'
import { mirrorKey } from '../src/indexer/mirror'
import { parseNoteFile, renderNote } from '../src/markdown/note'
import { neverChecked, snapshotTables } from '../src/ops/model'
import { reconcileVault } from '../src/ops/reconcile'
import { PART_BYTES, snapshotKey, uploadStream } from '../src/ops/snapshot'
import { vectorId } from '../src/semantic/vectors'
import { testEnv } from './fixtures/mcp'
import { actor, created, holdJobs, note, openVault, testVaultName } from './fixtures/vault'
import { readZip } from './fixtures/zip'

const decoder = new TextDecoder()

async function runQueue(jobs: IndexJob[]): Promise<void> {
  const batch = createMessageBatch<IndexJob>('kioku-index', jobs.map((body, index) => ({
    id: `m${index}`,
    timestamp: new Date(),
    attempts: 1,
    body,
  })))
  await worker.queue(batch, testEnv)
  const result = await getQueueResult(batch, createExecutionContext())
  expect(result.retryMessages, 'every index job succeeds').toEqual([])
}

async function runScheduled(scheduledTime: Date): Promise<void> {
  await worker.scheduled(createScheduledController({ scheduledTime, cron: '0 18 * * *' }), testEnv)
}

function tableCounts(stub: DurableObjectStub<VaultDurableObject>): Promise<Record<string, number>> {
  return runInDurableObject(stub, (_instance, state) => Object.fromEntries(['notes', ...snapshotTables].map(table => [
    table,
    state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n,
  ])))
}

async function readSnapshot(vault: string, day: Date): Promise<Map<string, string>> {
  const object = await env.MIRROR.get(snapshotKey(vault, day))
  expect(object, 'the snapshot object exists').not.toBeNull()
  return new Map(readZip(new Uint8Array(await object!.arrayBuffer())).map(entry => [
    entry.name,
    decoder.decode(entry.data),
  ]))
}

function jsonl(text: string): unknown[] {
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as unknown)
}

describe('nightly snapshot', () => {
  it('writes snapshots/<vault>/<day>.zip with every note in the mirror format and JSONL files whose line counts match the vault tables', async () => {
    const stub = openVault('personal')
    const held = await holdJobs(stub)
    const target = await created(stub, note('Cloudflare Vectorize', 'Vector index.', { type: 'project' }))
    const linked = await created(stub, note('Kioku search', 'Hybrid search.\n\n- [reason] Recall by meaning #search\n- uses [[Cloudflare Vectorize]]', { type: 'decision' }))
    await stub.edit(actor, {
      id: target.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Cosine, 1024 dimensions.' },
      ],
    })
    const gone = await created(stub, note('Old phone number', 'It changed.'))
    await stub.forget(actor, {
      ids: [gone.id],
      mode: 'delete',
      reason: 'stale',
    })
    await runQueue(held.splice(0))
    const day = new Date('2026-11-21T18:00:00Z')

    await runScheduled(day)

    const files = await readSnapshot('personal', day)
    const counts = await tableCounts(stub)
    const manifest = JSON.parse(files.get('manifest.json')!) as SnapshotManifest
    expect(manifest).toEqual({
      format: 1,
      vault: 'personal',
      created_at: expect.any(String),
      migrations: (await stub.health()).migrations,
      counts,
    })
    expect(counts.tombstones, 'the hard delete wrote a tombstone').toBeGreaterThan(0)
    expect(counts.links, 'the indexer extracted the link').toBeGreaterThan(0)
    expect(counts.observations, 'the indexer extracted the observation').toBeGreaterThan(0)
    for (const table of snapshotTables)
      expect(jsonl(files.get(`${table}.jsonl`)!), table).toHaveLength(counts[table]!)
    const noteFiles = [
      ...files.keys(),
    ].filter(name => name.startsWith('notes/'))
    expect(noteFiles).toHaveLength(counts.notes!)
    for (const id of [target.id, linked.id]) {
      const mirror = (await stub.exportNote(id))!
      expect(files.get(`notes/${mirror.path}.md`), 'the mirror file format').toBe(renderNote(mirror))
    }
    expect(noteFiles.some(name => files.get(name)!.includes('Old phone number')), 'a deleted note is not in the snapshot').toBe(false)
    const versions = jsonl(files.get('note_versions.jsonl')!) as { note_id: string, version: number, body: string }[]
    expect(versions.filter(row => row.note_id === target.id).map(row => row.version).sort()).toEqual([1, 2])
    expect((await stub.health()).last_snapshot_at).toBe(manifest.created_at)
  })

  it('replaces the snapshot of the same day on a rerun and keeps one object for that day', async () => {
    const stub = openVault('personal')
    const held = await holdJobs(stub)
    const day = new Date('2026-11-22T18:00:00Z')
    await runScheduled(day)
    const first = JSON.parse((await readSnapshot('personal', day)).get('manifest.json')!) as SnapshotManifest
    const added = await created(stub, note('Rerun note', 'Written between two runs on one day.'))
    held.splice(0)

    await runScheduled(new Date('2026-11-22T18:30:00Z'))

    const files = await readSnapshot('personal', day)
    const second = JSON.parse(files.get('manifest.json')!) as SnapshotManifest
    expect(second.counts.notes).toBe(first.counts.notes + 1)
    expect(files.has(`notes/${added.path}.md`)).toBe(true)
    const listed = await env.MIRROR.list({ prefix: 'snapshots/personal/2026-11-22' })
    expect(listed.objects.map(object => object.key)).toEqual(['snapshots/personal/2026-11-22.zip'])
  })

  it('uploads a body larger than one part as equal multipart parts and R2 returns it byte for byte', async () => {
    const data = new Uint8Array(PART_BYTES + 1234)
    for (let at = 0; at < data.length; at += 65_536)
      crypto.getRandomValues(data.subarray(at, Math.min(at + 65_536, data.length)))
    const key = `snapshots/${testVaultName()}/multipart.zip`

    const bytes = await uploadStream(env.MIRROR, key, new Blob([data]).stream(), {})

    expect(bytes).toBe(data.length)
    const object = await env.MIRROR.get(key)
    expect(new Uint8Array(await object!.arrayBuffer())).toEqual(data)
  })
})

describe('reconcile', () => {
  it('repairs a missing vector and a stale mirror through index jobs, deletes the orphans of a lost delete job, and records the report', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const held = await holdJobs(stub)
    const unvectored = await created(stub, note('Kioku primary store', 'One Durable Object per vault.'))
    const unmirrored = await created(stub, note('Kioku mirror', 'R2 keeps Markdown copies.'))
    const deleted = await created(stub, note('Old address', 'The owner moved.'))
    await runQueue(held.splice(0))
    await env.VECTORIZE.deleteByIds([
      vectorId(unvectored.id, 0),
    ])
    await env.MIRROR.delete(mirrorKey(vault, unmirrored.path))
    await stub.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'moved',
    })
    held.splice(0)
    expect(await env.VECTORIZE.getByIds([
      vectorId(deleted.id, 0),
    ]), 'the lost delete job left the vector').toHaveLength(1)

    const report = await reconcileVault(env, vault)

    expect(report).toEqual({
      checked_at: expect.any(String),
      notes: 2,
      missing_vectors: [unvectored.id],
      orphan_vectors: [
        vectorId(deleted.id, 0),
      ],
      stale_mirrors: [unmirrored.id],
      orphan_mirrors: [
        mirrorKey(vault, deleted.path),
      ],
      repaired: 4,
    } satisfies DriftReport)
    expect(await stub.drift()).toEqual(report)
    expect(await env.VECTORIZE.getByIds([
      vectorId(deleted.id, 0),
    ])).toEqual([])
    expect(await env.MIRROR.head(mirrorKey(vault, deleted.path))).toBeNull()
    expect(held.map(job => job.noteId).sort()).toEqual([unvectored.id, unmirrored.id].sort())

    await runQueue(held.splice(0))

    const [vector] = await env.VECTORIZE.getByIds([
      vectorId(unvectored.id, 0),
    ])
    expect(vector?.metadata).toMatchObject({ note_id: unvectored.id, version: 1 })
    const mirror = await env.MIRROR.get(mirrorKey(vault, unmirrored.path))
    expect(parseNoteFile(await mirror!.text()).id).toBe(unmirrored.id)
    const clean = await reconcileVault(env, vault)
    expect(clean).toEqual({
      ...neverChecked,
      checked_at: expect.any(String),
      notes: 2,
    })
    expect(held, 'a clean vault enqueues nothing').toEqual([])
  })

  it('finds the leftover vectors of an archived note and does not count a vector that a newer version wrote', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const held = await holdJobs(stub)
    const archived = await created(stub, note('Old laptop', 'A 2019 laptop.'))
    await runQueue(held.splice(0))
    await stub.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'sold',
    })
    held.splice(0)

    const report = await reconcileVault(env, vault)

    expect(report.orphan_vectors).toEqual([
      vectorId(archived.id, 0),
    ])
    expect(report.missing_vectors).toEqual([])
    expect(await env.VECTORIZE.getByIds([
      vectorId(archived.id, 0),
    ])).toEqual([])
  })
})

describe('drift route', () => {
  const requireSession = driftRoutes(async (c, next) => c.req.header('Cookie') === 'session=ok'
    ? next()
    : c.json({ error: 'unauthorized', message: 'sign in' }, 401))
  const app = new Hono<{ Bindings: Env }>().route('/api/v1', requireSession)
  const get = (path: string, cookie = 'session=ok') => app.request(path, {
    headers: { Cookie: cookie },
  }, env)

  it('returns the latest DriftReport of a configured vault behind the session check', async () => {
    const stored = await openVault('personal').drift()

    const response = await get('/api/v1/vaults/personal/drift')

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = await response.json<DriftReport>()
    expect(body).toEqual(stored)
    expect(Object.keys(body).sort()).toEqual(Object.keys(neverChecked).sort())
  })

  it('refuses a request without a session and answers not_found for a vault that is not configured', async () => {
    expect((await get('/api/v1/vaults/personal/drift', '')).status).toBe(401)
    const missing = await get('/api/v1/vaults/work/drift')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'not_found', message: 'vault work does not exist' })
  })
})
