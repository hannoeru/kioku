import type { DerivedInput, IndexerDeps, IndexJob } from '../src/indexer/consumer'
import type { MirrorNote } from '../src/markdown/note'
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { handleIndexBatch, retryDelaySeconds } from '../src/indexer/consumer'
import { mirrorKey, mirrorPrefix, writeMirror } from '../src/indexer/mirror'
import { parseNoteFile, renderNote } from '../src/markdown/note'

let vaultCounter = 0
function freshVault(): string {
  vaultCounter++
  return `v${vaultCounter}-${crypto.randomUUID().slice(0, 8)}`
}

function note(overrides: Partial<MirrorNote> = {}): MirrorNote {
  return {
    id: '01JDZ8K4M2QX7V3T9N6B5R1C0A',
    title: 'Kioku primary store',
    type: 'decision',
    tags: ['kioku'],
    path: 'decision/kioku-primary-store',
    topic_key: 'kioku/primary-store',
    status: 'active',
    version: 1,
    supersedes: null,
    superseded_by: null,
    pinned: false,
    source: { client: 'claude.ai' },
    created_at: '2026-11-21T04:00:00.000Z',
    updated_at: '2026-11-21T04:00:00.000Z',
    extra_frontmatter: {},
    body: 'One DO per vault.\n\n- [reason] Serialized writes #do\n- part_of [[Kioku]]\n',
    ...overrides,
  }
}

function fakeVault(notes: MirrorNote[], options: { failApplyFor?: string } = {}) {
  const current = new Map(notes.map(n => [n.id, n]))
  const applied: { vault: string, input: DerivedInput }[] = []
  const deps: IndexerDeps = {
    bucket: env.MIRROR,
    ai: env.AI,
    loadNote: async (_vault, id) => {
      const found = current.get(id)
      return found
        ? { note: found, chunks: [] }
        : null
    },
    applyChunks: async () => ({ status: 'applied' }),
    applyDerived: async (vault, input) => {
      if (input.noteId === options.failApplyFor)
        throw new Error('vault unavailable')
      applied.push({ vault, input })
      return { status: 'applied' as const }
    },
  }
  return { deps, applied, current }
}

async function run(jobs: (IndexJob | unknown)[], deps: IndexerDeps, attempts = 1) {
  const batch = createMessageBatch('kioku-index', jobs.map((body, i) => ({
    id: `m${i}`,
    timestamp: Date.now(),
    attempts,
    body,
  })))
  const retries = batch.messages.map(message => vi.spyOn(message, 'retry'))
  await handleIndexBatch(batch, deps)
  return {
    ...await getQueueResult(batch, createExecutionContext()),
    retryOptions: retries.map(spy => spy.mock.calls[0]?.[0]),
  }
}

async function readMirror(vault: string, path: string) {
  const object = await env.MIRROR.get(mirrorKey(vault, path))
  return object
    ? { text: await object.text(), metadata: object.customMetadata }
    : null
}

async function listKeys(vault: string): Promise<string[]> {
  const page = await env.MIRROR.list({
    prefix: mirrorPrefix(vault),
  })
  return page.objects.map(object => object.key)
}

describe('handleIndexBatch upsert', () => {
  it('writes the rendered note to notes/<vault>/<path>.md with id and version metadata, then applies derived data', async () => {
    const vault = freshVault()
    const n = note()
    const { deps, applied } = fakeVault([n])
    const result = await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], deps)

    expect(result.explicitAcks).toEqual(['m0'])
    expect(result.retryMessages).toEqual([])
    const mirror = await readMirror(vault, n.path)
    expect(mirror?.text).toBe(renderNote(n))
    expect(mirror?.metadata).toEqual({ id: n.id, version: '1' })
    expect(parseNoteFile(mirror?.text ?? '')).toEqual(n)
    expect(applied).toEqual([
      {
        vault,
        input: {
          noteId: n.id,
          version: 1,
          observations: [
            {
              category: 'reason',
              text: 'Serialized writes #do',
              tags: ['do'],
            },
          ],
          links: [
            { rel: 'part_of', to_title: 'Kioku', context: null },
          ],
        },
      },
    ])
  })

  it('writes the same version twice without changing the object', async () => {
    const vault = freshVault()
    const n = note()
    const { deps } = fakeVault([n])
    await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], deps)
    const first = await env.MIRROR.head(mirrorKey(vault, n.path))
    await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], deps)
    const second = await env.MIRROR.head(mirrorKey(vault, n.path))
    expect(second?.etag).toBe(first?.etag)
    expect(second?.uploaded.getTime()).toBe(first?.uploaded.getTime())
  })

  it('does not let an older note version overwrite a newer mirror', async () => {
    const vault = freshVault()
    const newer = note({ version: 4, body: 'version four' })
    await env.MIRROR.put(mirrorKey(vault, newer.path), renderNote(newer), {
      customMetadata: { id: newer.id, version: '4' },
    })
    const { deps, applied } = fakeVault([
      note({ version: 3, body: 'version three' }),
    ])

    const result = await run([
      {
        vault,
        noteId: newer.id,
        version: 3,
        op: 'upsert',
      },
    ], deps)

    expect(result.explicitAcks).toEqual(['m0'])
    expect((await readMirror(vault, newer.path))?.text).toBe(renderNote(newer))
    expect(applied[0]?.input.version).toBe(3)
  })

  it('overwrites a mirror that holds an older version', async () => {
    const vault = freshVault()
    const { deps } = fakeVault([
      note({ version: 1 }),
    ])
    await run([
      {
        vault,
        noteId: note().id,
        version: 1,
        op: 'upsert',
      },
    ], deps)
    const v2 = note({ version: 2, body: 'second version' })
    const { deps: deps2 } = fakeVault([v2])
    await run([
      {
        vault,
        noteId: v2.id,
        version: 2,
        op: 'upsert',
      },
    ], deps2)
    expect((await readMirror(vault, v2.path))?.metadata?.version).toBe('2')
    expect((await readMirror(vault, v2.path))?.text).toBe(renderNote(v2))
  })

  it('keeps the newer mirror when a newer write lands between the version check and the put', async () => {
    const vault = freshVault()
    const old = note({ version: 2 })
    const newer = note({ version: 3, body: 'raced ahead' })
    await env.MIRROR.put(mirrorKey(vault, old.path), renderNote(note({ version: 1 })), {
      customMetadata: { id: old.id, version: '1' },
    })
    let raced = false
    const racingBucket = new Proxy(env.MIRROR, {
      get(target, property) {
        if (property === 'head') {
          return async (key: string) => {
            const head = await target.head(key)
            if (!raced) {
              raced = true
              await target.put(key, renderNote(newer), {
                customMetadata: { id: newer.id, version: '3' },
              })
            }
            return head
          }
        }
        const value = Reflect.get(target, property)
        return typeof value === 'function'
          ? value.bind(target)
          : value
      },
    })

    expect(await writeMirror(racingBucket, vault, old)).toBe('current')
    expect((await readMirror(vault, old.path))?.text).toBe(renderNote(newer))
  })

  it('does not create over an object that appeared after the check found none', async () => {
    const vault = freshVault()
    const old = note({ version: 1 })
    const newer = note({ version: 2, body: 'created first' })
    let raced = false
    const racingBucket = new Proxy(env.MIRROR, {
      get(target, property) {
        if (property === 'head') {
          return async (key: string) => {
            const head = await target.head(key)
            if (!raced) {
              raced = true
              await target.put(key, renderNote(newer), {
                customMetadata: { id: newer.id, version: '2' },
              })
            }
            return head
          }
        }
        const value = Reflect.get(target, property)
        return typeof value === 'function'
          ? value.bind(target)
          : value
      },
    })

    expect(await writeMirror(racingBucket, vault, old)).toBe('current')
    expect((await readMirror(vault, old.path))?.text).toBe(renderNote(newer))
  })

  it('deletes the old key after a rename', async () => {
    const vault = freshVault()
    const before = note({ version: 1, path: 'decision/old-name' })
    await run([
      {
        vault,
        noteId: before.id,
        version: 1,
        op: 'upsert',
      },
    ], fakeVault([before]).deps)
    const after = note({ version: 2, path: 'project/新しい名前' })

    const result = await run([
      {
        vault,
        noteId: after.id,
        version: 2,
        op: 'upsert',
        previousPath: 'decision/old-name',
      },
    ], fakeVault([after]).deps)

    expect(result.explicitAcks).toEqual(['m0'])
    expect(await listKeys(vault)).toEqual([
      mirrorKey(vault, 'project/新しい名前'),
    ])
  })

  it('keeps the old key when another note now owns that path', async () => {
    const vault = freshVault()
    const other = note({ id: '01JDZ8K4M2QX7V3T9N6B5ROTHR', path: 'decision/shared' })
    await run([
      {
        vault,
        noteId: other.id,
        version: 1,
        op: 'upsert',
      },
    ], fakeVault([other]).deps)
    const renamed = note({ version: 2, path: 'decision/moved' })

    await run([
      {
        vault,
        noteId: renamed.id,
        version: 2,
        op: 'upsert',
        previousPath: 'decision/shared',
      },
    ], fakeVault([renamed]).deps)

    expect((await readMirror(vault, 'decision/shared'))?.metadata?.id).toBe(other.id)
  })

  it('acks without writing when the note no longer exists', async () => {
    const vault = freshVault()
    const { deps, applied } = fakeVault([])
    const result = await run([
      {
        vault,
        noteId: note().id,
        version: 1,
        op: 'upsert',
      },
    ], deps)
    expect(result.explicitAcks).toEqual(['m0'])
    expect(await listKeys(vault)).toEqual([])
    expect(applied).toEqual([])
  })
  it('deletes the mirror it just wrote when the note was hard-deleted before the derived data landed', async () => {
    const vault = freshVault()
    const n = note()
    const { deps } = fakeVault([n])
    const result = await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], {
      ...deps,
      applyDerived: async () => ({ status: 'not_found' }),
    })

    expect(result.explicitAcks).toEqual(['m0'])
    expect(await listKeys(vault)).toEqual([])
  })

  it('acks a job whose derived input the vault refuses, because a retry sends the same input', async () => {
    const vault = freshVault()
    const n = note()
    const { deps } = fakeVault([n])
    const result = await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], {
      ...deps,
      applyDerived: async () => {
        throw new Error('invalid input: ✖ Too big: expected array to have <=10000 items')
      },
    })

    expect(result.explicitAcks).toEqual(['m0'])
    expect(result.retryMessages).toEqual([])
  })
})

describe('handleIndexBatch delete', () => {
  it('removes the mirror at each path of the job that the note owns, keeps other notes, and lists no mirror objects', async () => {
    const vault = freshVault()
    const gone = note({ path: 'decision/gone' })
    const renamed = note({ path: 'decision/old-name' })
    const kept = note({ id: '01JDZ8K4M2QX7V3T9N6B5RKEEP', path: 'decision/kept' })
    const taken = note({ id: '01JDZ8K4M2QX7V3T9N6B5RTAKE', path: 'decision/older-path-now-taken' })
    for (const n of [gone, renamed, kept, taken]) {
      await env.MIRROR.put(mirrorKey(vault, n.path), renderNote(n), {
        customMetadata: { id: n.id, version: '1' },
      })
    }
    const { deps } = fakeVault([kept, taken])
    const list = vi.spyOn(deps.bucket, 'list')

    const result = await run([
      {
        vault,
        noteId: gone.id,
        version: 2,
        op: 'delete',
        paths: [
          gone.path,
          renamed.path,
          taken.path,
          'decision/never-mirrored',
        ],
      },
    ], deps)
    const listCalls = list.mock.calls.length
    list.mockRestore()

    expect(result.explicitAcks).toEqual(['m0'])
    expect(listCalls, 'no listing of the vault mirror').toBe(0)
    expect(await listKeys(vault)).toEqual([
      mirrorKey(vault, kept.path),
      mirrorKey(vault, taken.path),
    ])
  })
})

describe('handleIndexBatch jobs of one note', () => {
  it('loads, mirrors and applies a note once for its upserts in one batch, deletes the old key of each rename, and acks every message', async () => {
    const vault = freshVault()
    const current = note({ version: 3, path: 'decision/third' })
    for (const path of ['decision/first', 'decision/second']) {
      await env.MIRROR.put(mirrorKey(vault, path), 'old', {
        customMetadata: { id: current.id, version: '1' },
      })
    }
    const { deps, applied } = fakeVault([current])
    const loadNote = vi.spyOn(deps, 'loadNote')

    const result = await run([
      {
        vault,
        noteId: current.id,
        version: 2,
        op: 'upsert',
        previousPath: 'decision/first',
      },
      {
        vault,
        noteId: current.id,
        version: 3,
        op: 'upsert',
        previousPath: 'decision/second',
      },
    ], deps)

    expect(result.explicitAcks).toEqual(['m0', 'm1'])
    expect(loadNote).toHaveBeenCalledTimes(1)
    expect(applied).toHaveLength(1)
    expect(await listKeys(vault)).toEqual([
      mirrorKey(vault, current.path),
    ])
  })

  it('runs only the delete when a batch has an upsert and a delete of one note', async () => {
    const vault = freshVault()
    const gone = note({ path: 'decision/gone' })
    await env.MIRROR.put(mirrorKey(vault, gone.path), renderNote(gone), {
      customMetadata: { id: gone.id, version: '1' },
    })
    const { deps } = fakeVault([gone])
    const loadNote = vi.spyOn(deps, 'loadNote')

    const result = await run([
      {
        vault,
        noteId: gone.id,
        version: 1,
        op: 'upsert',
      },
      {
        vault,
        noteId: gone.id,
        version: 2,
        op: 'delete',
        paths: [gone.path],
      },
    ], deps)

    expect(result.explicitAcks).toEqual(['m0', 'm1'])
    expect(loadNote).not.toHaveBeenCalled()
    expect(await listKeys(vault)).toEqual([])
  })

  it('retries every message of a note when its job fails', async () => {
    const vault = freshVault()
    const n = note()
    const result = await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], fakeVault([n], { failApplyFor: n.id }).deps)

    expect(result.explicitAcks).toEqual([])
    expect(result.retryMessages.map(message => message.msgId)).toEqual(['m0', 'm1'])
  })
})

describe('rebuild from the mirror', () => {
  it('recovers every note exactly from a listing of notes/<vault>/ and parseNoteFile', async () => {
    const vault = freshVault()
    const notes = [
      note({
        id: '01JDZ8K4M2QX7V3T9N6B5RAAAA',
        path: 'fact/東京',
        title: '東京: 住所 #1',
        tags: [],
      }),
      note({
        id: '01JDZ8K4M2QX7V3T9N6B5RBBBB',
        path: 'note/b',
        status: 'superseded',
        superseded_by: '01JDZ8K4M2QX7V3T9N6B5RAAAA',
        body: '---\nnot frontmatter\n---\n',
      }),
      note({
        id: '01JDZ8K4M2QX7V3T9N6B5RCCCC',
        path: 'project/c',
        pinned: true,
        source: null,
        extra_frontmatter: { permalink: 'c' },
      }),
    ]
    await run(notes.map(n => ({
      vault,
      noteId: n.id,
      version: n.version,
      op: 'upsert',
    })), fakeVault(notes).deps)

    const page = await env.MIRROR.list({
      prefix: mirrorPrefix(vault),
    })
    const rebuilt = await Promise.all(page.objects.map(async object => parseNoteFile(await (await env.MIRROR.get(object.key))!.text())))

    expect(rebuilt.sort((a, b) => a.id.localeCompare(b.id))).toEqual(notes)
  })
})

describe('handleIndexBatch failures', () => {
  it('retries only the failing message, with backoff, and acks the others', async () => {
    const vault = freshVault()
    const good = note({ id: '01JDZ8K4M2QX7V3T9N6B5RGOOD', path: 'decision/good' })
    const bad = note({ id: '01JDZ8K4M2QX7V3T9N6B5RBADD', path: 'decision/bad' })
    const { deps, applied } = fakeVault([good, bad], { failApplyFor: bad.id })

    const result = await run([
      {
        vault,
        noteId: bad.id,
        version: 1,
        op: 'upsert',
      },
      {
        vault,
        noteId: good.id,
        version: 1,
        op: 'upsert',
      },
    ], deps, 3)

    expect(result.ackAll).toBe(false)
    expect(result.retryBatch.retry).toBe(false)
    expect(result.explicitAcks).toEqual(['m1'])
    expect(result.retryMessages).toEqual([
      { msgId: 'm0' },
    ])
    expect(result.retryOptions).toEqual([
      { delaySeconds: 40 },
      undefined,
    ])
    expect(applied.map(a => a.input.noteId)).toEqual([good.id])
    expect(await readMirror(vault, good.path)).not.toBeNull()
  })

  it('applies derived data on the retry even though the mirror is already current', async () => {
    const vault = freshVault()
    const n = note()
    await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], fakeVault([n], { failApplyFor: n.id }).deps)
    const { deps, applied } = fakeVault([n])
    const result = await run([
      {
        vault,
        noteId: n.id,
        version: 1,
        op: 'upsert',
      },
    ], deps, 2)
    expect(result.explicitAcks).toEqual(['m0'])
    expect(applied).toHaveLength(1)
  })

  it('acks and drops a message whose body is not an index job', async () => {
    const result = await run([
      { vault: 'personal', op: 'rename' },
    ], fakeVault([]).deps)
    expect(result.explicitAcks).toEqual(['m0'])
    expect(result.retryMessages).toEqual([])
  })

  it('doubles the retry delay per attempt up to five minutes', () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(retryDelaySeconds)).toEqual([10, 20, 40, 80, 160, 300, 300])
  })
})
