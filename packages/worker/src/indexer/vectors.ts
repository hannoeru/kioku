import type { MirrorNote } from '../markdown/note'
import type { ChunkRow, ChunksInput, ChunksResult } from '../vault/chunks'
import { chunkBody, chunkHash, embeddingText, estimateTokens } from '../semantic/chunk'
import { EMBEDDING_MODEL, embedTexts } from '../semantic/embed'

export interface IndexedNote {
  note: MirrorNote
  chunks: ChunkRow[]
}

export interface VectorDeps {
  ai: Ai
  loadNote: (vault: string, id: string) => Promise<IndexedNote | null>
  applyChunks: (vault: string, input: ChunksInput) => Promise<ChunksResult>
}

interface Planned {
  idx: number
  text: string
  hash: string
  input: string
}

const SYNC_ROUNDS = 3
const EMBED_BATCH_TEXTS = 32
const EMBED_BATCH_TOKENS = 16_000

export function hasVectors(note: MirrorNote): boolean {
  return note.type !== 'task' && note.status !== 'archived'
}

async function plan(note: MirrorNote): Promise<Planned[]> {
  if (!hasVectors(note))
    return []
  return Promise.all(chunkBody(note.body).map(async ({ idx, text }) => {
    const input = embeddingText(note.title, text)
    return {
      idx,
      text,
      hash: await chunkHash(EMBEDDING_MODEL, input),
      input,
    }
  }))
}

function isCurrent({ note, chunks }: IndexedNote, planned: Planned[]): boolean {
  return chunks.length === planned.length && planned.every((chunk, at) => {
    const row = chunks[at]!
    return row.idx === chunk.idx && row.hash === chunk.hash && row.text === chunk.text && row.embedded && row.embedded_version === note.version
  })
}

export function embedBatches(inputs: string[]): string[][] {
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

// Embeds only the chunk hashes that the note has no stored vector for; the vault keeps the vectors of the others.
async function newVectors(ai: Ai, { chunks }: IndexedNote, planned: Planned[]): Promise<Record<string, number[]>> {
  const stored = new Set(chunks.filter(row => row.embedded).map(row => row.hash))
  const missing = [
    ...new Map(planned.filter(chunk => !stored.has(chunk.hash)).map(chunk => [chunk.hash, chunk.input])),
  ]
  const vectors: Record<string, number[]> = {}
  let at = 0
  for (const batch of embedBatches(missing.map(([, input]) => input))) {
    for (const vector of await embedTexts(ai, batch))
      vectors[missing[at++]![0]] = vector
  }
  return vectors
}

export async function syncVectors(vault: string, first: IndexedNote, deps: VectorDeps): Promise<void> {
  let indexed = first
  for (let round = 0; round < SYNC_ROUNDS; round++) {
    const { note } = indexed
    const planned = await plan(note)
    if (isCurrent(indexed, planned))
      return
    const result = await deps.applyChunks(vault, {
      noteId: note.id,
      version: note.version,
      chunks: planned.map(({ idx, text, hash }) => ({ idx, text, hash })),
      vectors: await newVectors(deps.ai, indexed, planned),
    })
    if (result.status !== 'stale')
      return
    const next = await deps.loadNote(vault, note.id)
    if (!next)
      return
    indexed = next
  }
  throw new Error(`vectors of note ${first.note.id} lost ${SYNC_ROUNDS} version races in a row`)
}
