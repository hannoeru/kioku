import type { DriftReport } from '../src/api/v1/contract'
import type { SnapshotManifest } from '../src/ops/snapshot'
import type { VaultDurableObject } from '../src/vault'
import type { IndexJob } from '../src/vault/model'
import { createExecutionContext, createMessageBatch, createScheduledController, getQueueResult, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import worker from '../src/index'
import { mirrorKey } from '../src/indexer/mirror'
import { parseNoteFile, renderNote } from '../src/markdown/note'
import { neverChecked, snapshotTables } from '../src/ops/model'
import { reconcileVault } from '../src/ops/reconcile'
import { PART_BYTES, snapshotKey, uploadStream } from '../src/ops/snapshot'
import { call, origin, testEnv } from './fixtures/mcp'
import { api, dashboard } from './fixtures/session'
import { actor, created, holdJobs, note, openVault } from './fixtures/vault'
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

async function readSnapshot(day: Date): Promise<Map<string, string>> {
  const object = await env.MIRROR.get(snapshotKey(day))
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
  it('holds every vault table except notes (the note files), chunks (the indexer makes them again), the FTS tables and the migration log', async () => {
    const tables = await runInDurableObject(openVault(), (_instance, state) => state.storage.sql.exec<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`,
    ).toArray().map(row => row.name))
    const rebuilt = ['notes', 'chunks', '__drizzle_migrations']
    expect(tables.filter(name => !name.startsWith('notes_fts')).sort()).toEqual([
      ...rebuilt,
      ...snapshotTables,
    ].sort())
  })

  it('writes snapshots/<day>.zip with every note in the mirror format and JSONL files whose line counts match the vault tables', async () => {
    const stub = openVault()
    const held = await holdJobs(stub)
    const target = await created(stub, note('Cloudflare Queues', 'Message queue.', { type: 'project' }))
    const linked = await created(stub, note('Kioku search', 'Hybrid search.\n\n- [reason] Recall by meaning #search\n- uses [[Cloudflare Queues]]', { type: 'decision' }))
    await stub.edit(actor, {
      id: target.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Cosine, 1024 dimensions.' },
      ],
    })
    await stub.putCollection({ name: 'docs', description: 'Repository docs', admin: true })
    await stub.uploadCollectionFiles(actor, {
      name: 'docs',
      files: [
        { path: 'guide.md', content: '# Guide\n\nRun the tests.\n' },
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

    const files = await readSnapshot(day)
    const counts = await tableCounts(stub)
    const manifest = JSON.parse(files.get('manifest.json')!) as SnapshotManifest
    expect(manifest).toEqual({
      format: 1,
      created_at: expect.any(String),
      migrations: (await stub.health()).migrations,
      counts,
    })
    expect(counts.tombstones, 'the hard delete wrote a tombstone').toBeGreaterThan(0)
    expect(counts.links, 'the indexer extracted the link').toBeGreaterThan(0)
    expect(counts.observations, 'the indexer extracted the observation').toBeGreaterThan(0)
    expect(jsonl(files.get('collections.jsonl')!)).toEqual([
      {
        name: 'docs',
        description: 'Repository docs',
        updated_at: expect.any(String),
      },
    ])
    expect(jsonl(files.get('collection_files.jsonl')!)).toEqual([
      {
        collection: 'docs',
        path: 'guide.md',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        note_id: expect.any(String),
      },
    ])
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
    const stub = openVault()
    const held = await holdJobs(stub)
    const day = new Date('2026-11-22T18:00:00Z')
    await runScheduled(day)
    const first = JSON.parse((await readSnapshot(day)).get('manifest.json')!) as SnapshotManifest
    const added = await created(stub, note('Rerun note', 'Written between two runs on one day.'))
    held.splice(0)

    await runScheduled(new Date('2026-11-22T18:30:00Z'))

    const files = await readSnapshot(day)
    const second = JSON.parse(files.get('manifest.json')!) as SnapshotManifest
    expect(second.counts.notes).toBe(first.counts.notes + 1)
    expect(files.has(`notes/${added.path}.md`)).toBe(true)
    const listed = await env.MIRROR.list({ prefix: 'snapshots/2026-11-22' })
    expect(listed.objects.map(object => object.key)).toEqual(['snapshots/2026-11-22.zip'])
  })

  it('uploads a body larger than one part as equal multipart parts and R2 returns it byte for byte', async () => {
    const data = new Uint8Array(PART_BYTES + 1234)
    for (let at = 0; at < data.length; at += 65_536)
      crypto.getRandomValues(data.subarray(at, Math.min(at + 65_536, data.length)))
    const key = 'snapshots/multipart.zip'

    const bytes = await uploadStream(env.MIRROR, key, new Blob([data]).stream(), {})

    expect(bytes).toBe(data.length)
    const object = await env.MIRROR.get(key)
    expect(new Uint8Array(await object!.arrayBuffer())).toEqual(data)
  })
})

describe('reconcile', () => {
  it('repairs a missing vector and a stale mirror through index jobs, deletes the orphan mirror of a lost delete job, and records the report', async () => {
    const stub = openVault()
    const held = await holdJobs(stub)
    const unvectored = await created(stub, note('Kioku primary store', 'One Durable Object per vault.'))
    const unmirrored = await created(stub, note('Kioku mirror', 'R2 keeps Markdown copies.'))
    const deleted = await created(stub, note('Old address', 'The owner moved.'))
    await runQueue(held.splice(0))
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('UPDATE chunks SET vector = NULL WHERE note_id = ?', unvectored.id)
    })
    await env.MIRROR.delete(mirrorKey(unmirrored.path))
    await stub.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'moved',
    })
    held.splice(0)

    const report = await reconcileVault(env)

    expect(report).toEqual({
      checked_at: expect.any(String),
      notes: 2,
      missing_vectors: [unvectored.id],
      stale_mirrors: [unmirrored.id],
      orphan_mirrors: [
        mirrorKey(deleted.path),
      ],
      repaired: 3,
    } satisfies DriftReport)
    expect(await stub.drift()).toEqual(report)
    expect(await env.MIRROR.head(mirrorKey(deleted.path))).toBeNull()
    expect(held.map(job => job.noteId).sort()).toEqual([unvectored.id, unmirrored.id].sort())

    await runQueue(held.splice(0))

    expect((await stub.indexNote(unvectored.id))!.chunks).toEqual([
      expect.objectContaining({ embedded: true, embedded_version: 1 }),
    ])
    const mirror = await env.MIRROR.get(mirrorKey(unmirrored.path))
    expect(parseNoteFile(await mirror!.text()).id).toBe(unmirrored.id)
    const clean = await reconcileVault(env)
    expect(clean).toEqual({
      ...neverChecked,
      checked_at: expect.any(String),
      notes: 2,
    })
    expect(held, 'a clean vault enqueues nothing').toEqual([])
  })

  it('moves the mirrors of the old layout notes/personal/<path>.md: it writes notes/<path>.md and deletes the old objects as orphans', async () => {
    const stub = openVault()
    const held = await holdJobs(stub)
    const store = await created(stub, note('Kioku primary store', 'One Durable Object.'))
    const nested = await created(stub, note('Kioku mirror', 'R2 keeps Markdown copies.', { path: 'personal/mirror' }))
    const top = await created(stub, note('Mirror', 'A note at the top level.', { path: 'mirror' }))
    await runQueue(held.splice(0))
    const mirrors = await Promise.all([store, nested, top].map(async ({ id }) => (await stub.exportNote(id))!))
    await env.MIRROR.delete(mirrors.map(mirror => mirrorKey(mirror.path)))
    for (const mirror of mirrors) {
      await env.MIRROR.put(`notes/personal/${mirror.path}.md`, renderNote(mirror), {
        customMetadata: {
          id: mirror.id,
          version: String(mirror.version),
        },
      })
    }

    const report = await reconcileVault(env)

    expect(report.stale_mirrors.sort()).toEqual([store.id, nested.id, top.id].sort())
    expect(report.orphan_mirrors.sort(), 'the old key notes/personal/mirror.md is the new key of personal/mirror, so it stays').toEqual([
      'notes/personal/fact/kioku-primary-store.md',
      'notes/personal/personal/mirror.md',
    ])
    await runQueue(held.splice(0))
    const listed = await env.MIRROR.list({
      prefix: 'notes/',
      include: ['customMetadata'],
    })
    expect(Object.fromEntries(listed.objects.map(object => [object.key, object.customMetadata?.id]))).toEqual({
      'notes/fact/kioku-primary-store.md': store.id,
      'notes/personal/mirror.md': nested.id,
      'notes/mirror.md': top.id,
    })
    expect((await reconcileVault(env)).orphan_mirrors, 'one reconcile and its repair jobs finish the move').toEqual([])
  })

  it('keeps an orphan mirror key that a new object took after the listing', async () => {
    const stub = openVault()
    const held = await holdJobs(stub)
    const deleted = await created(stub, note('Old address', 'The owner moved.'))
    await runQueue(held.splice(0))
    await stub.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'moved',
    })
    held.splice(0)
    const key = mirrorKey(deleted.path)
    const replacement = renderNote({
      ...parseNoteFile(await (await env.MIRROR.get(key))!.text()),
      title: 'New address',
    })
    const bucket = new Proxy(env.MIRROR, {
      get(target, property) {
        if (property === 'list') {
          return async (options: R2ListOptions) => {
            const listed = await target.list(options)
            await target.put(key, replacement)
            return listed
          }
        }
        const value = Reflect.get(target, property)
        return typeof value === 'function'
          ? value.bind(target)
          : value
      },
    })

    const report = await reconcileVault({ ...env, MIRROR: bucket })

    expect(report.orphan_mirrors).toEqual([])
    expect(await (await env.MIRROR.get(key))?.text()).toBe(replacement)
  })

  it('flags the leftover vectors of an archived note, and its repair job removes them', async () => {
    const stub = openVault()
    const held = await holdJobs(stub)
    const archived = await created(stub, note('Old laptop', 'A 2019 laptop.'))
    await runQueue(held.splice(0))
    await stub.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'sold',
    })
    held.splice(0)

    const report = await reconcileVault(env)

    expect(report.missing_vectors).toEqual([archived.id])
    await runQueue(held.splice(0))
    expect((await stub.indexNote(archived.id))!.chunks).toEqual([])
    expect((await reconcileVault(env)).missing_vectors).toEqual([])
  })

  it('reads a page of notes with their vector state in one SQL query, and flags the same notes as waiting_for_vectors', async () => {
    const stub = openVault()
    const held = await holdJobs(stub)
    const current = await created(stub, note('Indexed', 'Has vectors.'))
    const task = await created(stub, note('Renew the domain', 'Before December.', { type: 'task' }))
    await runQueue(held.splice(0))
    const waiting = await created(stub, note('Not indexed yet', 'No chunks.'))
    await stub.edit(actor, {
      id: current.id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Newer text.' },
      ],
    })
    held.splice(0)

    const { page, queries } = await runInDurableObject(stub, (instance, state) => {
      const exec = vi.spyOn(state.storage.sql, 'exec')
      const page = instance.reconcilePage(null)
      const queries = exec.mock.calls.length
      exec.mockRestore()
      return { page, queries }
    })

    expect(queries).toBe(1)
    expect(Object.fromEntries(page.notes.map(entry => [entry.id, entry.vectors_current]))).toEqual({
      [current.id]: false,
      [task.id]: true,
      [waiting.id]: false,
    })
    expect((await stub.status()).waiting_for_vectors).toBe(2)
  })
})

describe('drift route', () => {
  it('returns the latest DriftReport of the vault to a signed-in dashboard, with no-store', async () => {
    await reconcileVault(env)
    const stored = await openVault().drift()

    const response = await api(await dashboard(), '/drift')

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = await response.json<DriftReport>()
    expect(body).toEqual(stored)
    expect(Object.keys(body).sort()).toEqual(Object.keys(neverChecked).sort())
  })

  it('refuses a request without a session', async () => {
    const anonymous = await call(`${origin}/api/v1/drift`)
    expect(anonymous.status).toBe(401)
    expect(await anonymous.json()).toMatchObject({ error: 'unauthorized' })
  })
})
