import type { IndexerDeps, IndexJob } from '../src/indexer/consumer'
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { handleIndexBatch, indexerDeps } from '../src/indexer/consumer'
import { estimateTokens } from '../src/semantic/chunk'
import { vectorId } from '../src/semantic/vectors'
import { actor, created, holdJobs, note, openVault, testVaultName } from './fixtures/vault'

function countingAi(): { ai: Ai, texts: string[][] } {
  const texts: string[][] = []
  const ai = {
    run: async (model: string, input: { text: string[] }) => {
      texts.push([...input.text])
      return env.AI.run(model as '@cf/baai/bge-m3', input)
    },
  } as unknown as Ai
  return { ai, texts }
}

async function vault() {
  const name = testVaultName()
  const stub = openVault(name)
  const jobs = await holdJobs(stub)
  const { ai, texts } = countingAi()
  const deps: IndexerDeps = {
    ...indexerDeps(env),
    ai,
  }
  return { name, stub, jobs, texts, deps }
}

async function drain(jobs: IndexJob[], deps: IndexerDeps, attempts = 1) {
  const batch = createMessageBatch('kioku-index', jobs.splice(0).map((body, i) => ({
    id: `m${i}`,
    timestamp: new Date(),
    attempts,
    body,
  })))
  await handleIndexBatch(batch, deps)
  return getQueueResult(batch, createExecutionContext())
}

async function vectorsOf(vault: string, noteId: string, upTo = 10) {
  const ids = Array.from({ length: upTo }, (_, i) => vectorId(vault, noteId, i))
  return env.VECTORIZE.getByIds(ids)
}

function longSection(heading: string, sentence: string): string {
  const sentences: string[] = []
  while (estimateTokens(sentences.join(' ')) < 500)
    sentences.push(sentence)
  return `## ${heading}\n\n${sentences.join(' ')}`
}

const storage = longSection('Storage', 'The vault Durable Object keeps notes in SQLite.')
const search = longSection('Search', 'Keyword search uses FTS5 with two tokenizers.')

describe('indexer vectors', () => {
  it('embeds a new note once and stores one vector per chunk with its metadata, in the vault namespace', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Kioku design', `${storage}\n\n${search}`, { type: 'decision', path: 'projects/kioku/design' }))

    const result = await drain(jobs, deps)

    expect(result.explicitAcks).toEqual(['m0'])
    expect(texts).toEqual([
      [`Kioku design\n\n${storage}`, `Kioku design\n\n${search}`],
    ])
    const vectors = await vectorsOf(name, n.id)
    expect(vectors.map(v => v.id)).toEqual([
      vectorId(name, n.id, 0),
      vectorId(name, n.id, 1),
    ])
    for (const vector of vectors) {
      expect(vector.namespace).toBe(name)
      expect(vector.metadata).toMatchObject({
        note_id: n.id,
        type: 'decision',
        status: 'active',
        path_prefix: 'projects/kioku/',
        version: 1,
      })
    }
    const state = await stub.indexNote(n.id)
    expect(state!.chunks.map(row => [
      row.idx,
      row.text,
      row.vector_id,
      row.embedded_version,
    ])).toEqual([
      [
        0,
        storage,
        vectorId(name, n.id, 0),
        1,
      ],
      [
        1,
        search,
        vectorId(name, n.id, 1),
        1,
      ],
    ])
    expect(state!.chunks.map(row => row.hash)).toEqual(vectors.map(v => v.metadata!.chunk_hash))
  })

  it('does nothing on a repeated job for the same version: no AI call and the same vectors', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Kioku design', storage))
    const job = jobs[0]!
    await drain(jobs, deps)
    const before = await vectorsOf(name, n.id)

    jobs.push(job)
    const again = await drain(jobs, deps)

    expect(again.explicitAcks).toEqual(['m0'])
    expect(texts).toHaveLength(1)
    expect(await vectorsOf(name, n.id)).toEqual(before)
  })

  it('re-embeds only the chunk whose section changed', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Kioku design', `${storage}\n\n${search}`))
    await drain(jobs, deps)
    const changed = search.replaceAll('two tokenizers', 'the porter and trigram tokenizers')

    await stub.edit(actor, {
      id: n.id,
      if_version: 1,
      ops: [
        {
          op: 'find_replace',
          find: 'two tokenizers',
          replace: 'the porter and trigram tokenizers',
          all: true,
        },
      ],
    })
    await drain(jobs, deps)

    expect(texts).toHaveLength(2)
    expect(texts[1]).toEqual([`Kioku design\n\n${changed}`])
    const vectors = await vectorsOf(name, n.id)
    expect(vectors.map(v => v.metadata!.version)).toEqual([2, 2])
  })

  it('updates metadata on a type or path change without an AI call, reusing the stored values', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Kioku design', storage, { path: 'projects/kioku/design' }))
    await drain(jobs, deps)
    const [before] = await vectorsOf(name, n.id)

    await stub.edit(actor, {
      id: n.id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', path: 'archive/kioku/design', type: 'project' },
      ],
    })
    await drain(jobs, deps)

    expect(texts).toHaveLength(1)
    const [after] = await vectorsOf(name, n.id)
    expect(after!.values).toEqual(before!.values)
    expect(after!.metadata).toMatchObject({ type: 'project', path_prefix: 'archive/kioku/', version: 2 })
  })

  it('keeps vectors of a superseded note with status superseded, without an AI call', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const old = await created(stub, note('Primary store', 'Notes live in D1.', { topic_key: 'kioku/store' }))
    await drain(jobs, deps)

    const next = await created(stub, note('Primary store v2', 'Notes live in a Durable Object.', { supersedes: old.id }))
    await drain(jobs, deps)

    expect(texts).toEqual([
      ['Primary store\n\nNotes live in D1.'],
      ['Primary store v2\n\nNotes live in a Durable Object.'],
    ])
    expect((await vectorsOf(name, old.id)).map(v => v.metadata)).toEqual([
      expect.objectContaining({ status: 'superseded', version: 2 }),
    ])
    expect((await vectorsOf(name, next.id)).map(v => v.metadata)).toEqual([
      expect.objectContaining({ status: 'active', version: 1 }),
    ])
  })

  it('reuses vectors when a chunk moves to another position', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Kioku design', `${storage}\n\n${search}`))
    await drain(jobs, deps)

    await stub.edit(actor, {
      id: n.id,
      if_version: 1,
      ops: [
        {
          op: 'find_replace',
          find: storage,
          replace: '',
          all: false,
        },
      ],
    })
    await drain(jobs, deps)

    expect(texts).toHaveLength(1)
    const vectors = await vectorsOf(name, n.id)
    expect(vectors.map(v => v.id)).toEqual([
      vectorId(name, n.id, 0),
    ])
    expect((await stub.indexNote(n.id))!.chunks.map(row => row.text)).toEqual([search])
  })

  it('removes the vectors and chunk rows of an archived note', async () => {
    const { name, stub, jobs, deps } = await vault()
    const n = await created(stub, note('Kioku design', `${storage}\n\n${search}`))
    await drain(jobs, deps)
    expect(await vectorsOf(name, n.id)).toHaveLength(2)

    await stub.forget(actor, {
      ids: [n.id],
      mode: 'archive',
      reason: 'old',
    })
    await drain(jobs, deps)

    expect(await vectorsOf(name, n.id)).toEqual([])
    expect((await stub.indexNote(n.id))!.chunks).toEqual([])
  })

  it('removes all vectors of a hard-deleted note, with the vector IDs carried in the delete job', async () => {
    const { name, stub, jobs, deps } = await vault()
    const n = await created(stub, note('Kioku design', `${storage}\n\n${search}`))
    await drain(jobs, deps)

    await stub.forget(actor, {
      ids: [n.id],
      mode: 'delete',
      reason: 'wrong',
    })
    expect(jobs).toEqual([
      expect.objectContaining({
        op: 'delete',
        noteId: n.id,
        vectorIds: [
          vectorId(name, n.id, 0),
          vectorId(name, n.id, 1),
        ],
      }),
    ])
    await drain(jobs, deps)

    expect(await vectorsOf(name, n.id)).toEqual([])
  })

  it('gives task notes no vectors', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Renew the domain', 'Before December.', { type: 'task' }))

    await drain(jobs, deps)

    expect(texts).toEqual([])
    expect(await vectorsOf(name, n.id)).toEqual([])
    expect((await stub.indexNote(n.id))!.chunks).toEqual([])
  })

  it('removes the vectors when a note becomes a task', async () => {
    const { name, stub, jobs, deps } = await vault()
    const n = await created(stub, note('Renew the domain', 'Before December.'))
    await drain(jobs, deps)

    await stub.edit(actor, {
      id: n.id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', type: 'task' },
      ],
    })
    await drain(jobs, deps)

    expect(await vectorsOf(name, n.id)).toEqual([])
  })

  it('lets an old job run after a newer one without going back to the old state', async () => {
    const { name, stub, jobs, texts, deps } = await vault()
    const n = await created(stub, note('Kioku design', 'Version one body.'))
    const v1 = jobs.splice(0)
    await stub.edit(actor, {
      id: n.id,
      if_version: 1,
      ops: [
        {
          op: 'find_replace',
          find: 'one',
          replace: 'two',
          all: true,
        },
      ],
    })
    await drain(jobs, deps)

    jobs.push(...v1)
    await drain(jobs, deps)

    expect(texts).toEqual([
      ['Kioku design\n\nVersion two body.'],
    ])
    expect((await vectorsOf(name, n.id)).map(v => v.metadata!.version)).toEqual([2])
  })

  it('repairs the vectors when a newer version commits while a job is writing an older one', async () => {
    const { name, stub, jobs, deps } = await vault()
    const n = await created(stub, note('Kioku design', 'Version one body.'))
    const snapshot = (await stub.indexNote(n.id))!
    await stub.edit(actor, {
      id: n.id,
      if_version: 1,
      ops: [
        {
          op: 'find_replace',
          find: 'one',
          replace: 'two',
          all: true,
        },
      ],
    })
    await drain([
      ...jobs.splice(-1),
    ], deps)
    let first = true
    const racing: IndexerDeps = {
      ...deps,
      loadNote: async (vaultName, id) => {
        if (first) {
          first = false
          return snapshot
        }
        return deps.loadNote(vaultName, id)
      },
    }

    jobs.splice(0)
    jobs.push({
      vault: name,
      noteId: n.id,
      version: 1,
      op: 'upsert',
    })
    const result = await drain(jobs, racing)

    expect(result.explicitAcks).toEqual(['m0'])
    const vectors = await vectorsOf(name, n.id)
    expect(vectors.map(v => v.metadata!.version)).toEqual([2])
    expect((await stub.indexNote(n.id))!.chunks.map(row => row.embedded_version)).toEqual([2])
  })

  it('retries only the message whose vector write failed', async () => {
    const { name, stub, jobs, deps } = await vault()
    const ok = await created(stub, note('Healthy note', 'Indexed fine.'))
    const bad = await created(stub, note('Broken note', 'Vectorize refuses this one.'))
    const failing: IndexerDeps = {
      ...deps,
      vectorize: {
        ...env.VECTORIZE,
        getByIds: ids => env.VECTORIZE.getByIds(ids),
        deleteByIds: ids => env.VECTORIZE.deleteByIds(ids),
        upsert: async (vectors) => {
          if (vectors.some(v => v.metadata?.note_id === bad.id))
            throw new Error('vectorize unavailable')
          return env.VECTORIZE.upsert(vectors)
        },
      } as VectorizeIndex,
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await drain(jobs, failing)

    expect(result.explicitAcks).toEqual(['m0'])
    expect(result.retryMessages).toEqual([
      { msgId: 'm1' },
    ])
    expect(await vectorsOf(name, ok.id)).toHaveLength(1)
    expect(await vectorsOf(name, bad.id)).toEqual([])
  })
})
