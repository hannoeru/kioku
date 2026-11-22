import type { MirrorNote } from '../markdown/note'
import type { VectorMetadata } from '../semantic/vectors'
import type { ChunkRow, ChunksResult } from '../vault/chunks'
import { chunkBody, chunkHash, embeddingText, estimateTokens } from '../semantic/chunk'
import { EMBEDDING_MODEL, embedTexts } from '../semantic/embed'
import { pathPrefix, vectorId } from '../semantic/vectors'

export interface IndexedNote {
  note: MirrorNote
  chunks: ChunkRow[]
}

export interface ChunksInput {
  noteId: string
  version: number
  chunks: ChunkRow[]
}

export interface VectorDeps {
  ai: Ai
  vectorize: VectorizeIndex
  loadNote: (vault: string, id: string) => Promise<IndexedNote | null>
  applyChunks: (vault: string, input: ChunksInput) => Promise<ChunksResult>
}

interface Planned {
  idx: number
  id: string
  text: string
  hash: string
  input: string
}

const SYNC_ROUNDS = 3
const VECTOR_ID_BATCH = 20
const EMBED_BATCH_TEXTS = 32
const EMBED_BATCH_TOKENS = 16_000

export function hasVectors(note: MirrorNote): boolean {
  return note.type !== 'task' && note.status !== 'archived'
}

async function plan(vault: string, note: MirrorNote): Promise<Planned[]> {
  if (!hasVectors(note))
    return []
  return Promise.all(chunkBody(note.body).map(async ({ idx, text }) => {
    const input = embeddingText(note.title, text)
    return {
      idx,
      id: vectorId(vault, note.id, idx),
      text,
      hash: await chunkHash(EMBEDDING_MODEL, input),
      input,
    }
  }))
}

function isCurrent({ note, chunks }: IndexedNote, planned: Planned[]): boolean {
  return chunks.length === planned.length && planned.every((chunk, at) => {
    const row = chunks[at]!
    return row.idx === chunk.idx && row.hash === chunk.hash && row.text === chunk.text && row.vector_id === chunk.id && row.embedded_version === note.version
  })
}

function batches<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let at = 0; at < items.length; at += size)
    out.push(items.slice(at, at + size))
  return out
}

function embedBatches(inputs: string[]): string[][] {
  const out: string[][] = []
  let current: string[] = []
  let tokens = 0
  for (const input of inputs) {
    const estimate = estimateTokens(input)
    if (current.length > 0 && (current.length >= EMBED_BATCH_TEXTS || tokens + estimate > EMBED_BATCH_TOKENS)) {
      out.push(current)
      current = []
      tokens = 0
    }
    current.push(input)
    tokens += estimate
  }
  if (current.length > 0)
    out.push(current)
  return out
}

export async function deleteVectors(vectorize: VectorizeIndex, ids: Iterable<string>): Promise<void> {
  for (const batch of batches([
    ...new Set(ids),
  ], VECTOR_ID_BATCH))
    await vectorize.deleteByIds(batch)
}

export async function getVectors(vectorize: VectorizeIndex, ids: string[]): Promise<Map<string, VectorizeVector>> {
  const found = new Map<string, VectorizeVector>()
  for (const batch of batches(ids, VECTOR_ID_BATCH)) {
    for (const vector of await vectorize.getByIds(batch))
      found.set(vector.id, vector)
  }
  return found
}

async function reusableValues(vectorize: VectorizeIndex, vault: string, noteId: string, ids: string[]): Promise<Map<string, VectorizeVector['values']>> {
  const values = new Map<string, VectorizeVector['values']>()
  for (const vector of (await getVectors(vectorize, ids)).values()) {
    const hash = vector.metadata?.chunk_hash
    if (vector.namespace === vault && vector.metadata?.note_id === noteId && typeof hash === 'string')
      values.set(hash, vector.values)
  }
  return values
}

async function writeVectors(vault: string, { note, chunks }: IndexedNote, planned: Planned[], written: Set<string>, deps: VectorDeps): Promise<void> {
  const wanted = new Set(planned.map(chunk => chunk.id))
  const known = [
    ...new Set([
      ...chunks.flatMap(row => row.vector_id ?? []),
      ...written,
      ...wanted,
    ]),
  ]
  if (planned.length > 0) {
    const values = await reusableValues(deps.vectorize, vault, note.id, known)
    const missing = [
      ...new Map(planned.filter(chunk => !values.has(chunk.hash)).map(chunk => [chunk.hash, chunk.input])),
    ]
    let at = 0
    for (const batch of embedBatches(missing.map(([, input]) => input))) {
      const vectors = await embedTexts(deps.ai, batch)
      for (const vector of vectors)
        values.set(missing[at++]![0], vector)
    }
    const prefix = pathPrefix(note.path)
    await deps.vectorize.upsert(planned.map((chunk) => {
      const metadata: VectorMetadata = {
        note_id: note.id,
        type: note.type,
        status: note.status,
        path_prefix: prefix,
        version: note.version,
        chunk_hash: chunk.hash,
      }
      return {
        id: chunk.id,
        values: values.get(chunk.hash)!,
        namespace: vault,
        metadata: { ...metadata },
      }
    }))
    for (const id of wanted)
      written.add(id)
  }
  await deleteVectors(deps.vectorize, known.filter(id => !wanted.has(id)))
}

export async function syncVectors(vault: string, first: IndexedNote, deps: VectorDeps, force: boolean): Promise<void> {
  let indexed = first
  let rewrite = force
  const written = new Set<string>()
  for (let round = 0; round < SYNC_ROUNDS; round++) {
    const { note } = indexed
    const planned = await plan(vault, note)
    if (!rewrite && isCurrent(indexed, planned))
      return
    await writeVectors(vault, indexed, planned, written, deps)
    const result = await deps.applyChunks(vault, {
      noteId: note.id,
      version: note.version,
      chunks: planned.map(chunk => ({
        idx: chunk.idx,
        text: chunk.text,
        hash: chunk.hash,
        vector_id: chunk.id,
        embedded_version: note.version,
      })),
    })
    if (result.status === 'applied')
      return
    const next = result.status === 'stale'
      ? await deps.loadNote(vault, note.id)
      : null
    if (!next) {
      await deleteVectors(deps.vectorize, written)
      return
    }
    indexed = next
    rewrite = true
  }
  throw new Error(`vectors of note ${first.note.id} lost ${SYNC_ROUNDS} version races in a row`)
}
