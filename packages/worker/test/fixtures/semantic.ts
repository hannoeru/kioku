import type { NoteStatus, NoteType } from '../../src/markdown/note'
import type { VectorMetadata } from '../../src/semantic/vectors'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { embedTexts } from '../../src/semantic/embed'
import { pathPrefix, vectorId } from '../../src/semantic/vectors'
import { vaultStub } from '../../src/vault/stub'

export interface VectorMeta {
  type?: NoteType
  status?: NoteStatus
}

export async function indexVectors(vault: string, note: { id: string, path: string }, texts: string[], meta: VectorMeta = {}): Promise<void> {
  const values = await embedTexts(env.AI, texts)
  await env.VECTORIZE.upsert(values.map((vector, chunk) => ({
    id: vectorId(vault, note.id, chunk),
    namespace: vault,
    values: vector,
    metadata: {
      note_id: note.id,
      type: meta.type ?? 'fact',
      status: meta.status ?? 'active',
      path_prefix: pathPrefix(note.path),
      version: 1,
      chunk_hash: `hash-${chunk}`,
    } satisfies VectorMetadata as unknown as Record<string, VectorizeVectorMetadata>,
  })))
}

export async function storeChunks(vault: string, noteId: string, texts: string[]): Promise<void> {
  await runInDurableObject(vaultStub(env, vault), async (_instance, state) => {
    texts.forEach((text, idx) => {
      state.storage.sql.exec(
        'INSERT INTO chunks (note_id, idx, text, hash) VALUES (?, ?, ?, ?)',
        noteId,
        idx,
        text,
        `hash-${idx}`,
      )
    })
  })
}

type SemanticBindings = Pick<Env, 'AI' | 'VECTORIZE'>

export async function withBindings<R>(overrides: { [K in keyof SemanticBindings]?: unknown }, run: () => Promise<R>): Promise<R> {
  const target = env as unknown as Record<string, unknown>
  const original = { AI: env.AI, VECTORIZE: env.VECTORIZE }
  Object.assign(target, overrides)
  try {
    return await run()
  }
  finally {
    Object.assign(target, original)
  }
}

export function recordingVectorize(): { binding: Pick<VectorizeIndex, 'query'>, calls: [number[], VectorizeQueryOptions | undefined][] } {
  const calls: [number[], VectorizeQueryOptions | undefined][] = []
  const real = env.VECTORIZE
  return {
    calls,
    binding: {
      query: async (vector, options) => {
        calls.push([
          Array.from(vector),
          options,
        ])
        return real.query(vector, options)
      },
    },
  }
}
