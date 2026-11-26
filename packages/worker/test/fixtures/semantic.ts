import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { EMBEDDING_DIMENSIONS, embedTexts } from '../../src/semantic/embed'
import { vectorBlob } from '../../src/semantic/vectors'
import { vaultStub } from '../../src/vault/stub'

// A vector of EMBEDDING_DIMENSIONS values that starts with the given ones and has zeros after them.
export function vectorOf(...head: number[]): number[] {
  return [
    ...head,
    ...Array.from<number>({ length: EMBEDDING_DIMENSIONS - head.length }).fill(0),
  ]
}

// Stores one chunk row with a vector for each value list, at the current version of the note, as the indexer does.
export async function storeVectors(vault: string, noteId: string, vectors: number[][], texts: string[] = vectors.map((_vector, idx) => `chunk ${idx}`)): Promise<void> {
  await runInDurableObject(vaultStub(env, vault), async (_instance, state) => {
    const { version } = state.storage.sql.exec<{ version: number }>('SELECT version FROM notes WHERE id = ?', noteId).one()
    state.storage.sql.exec('DELETE FROM chunks WHERE note_id = ?', noteId)
    vectors.forEach((vector, idx) => {
      state.storage.sql.exec(
        'INSERT INTO chunks (note_id, idx, text, hash, vector, embedded_version) VALUES (?, ?, ?, ?, ?, ?)',
        noteId,
        idx,
        texts[idx]!,
        `hash-${idx}`,
        vectorBlob(vector),
        version,
      )
    })
  })
}

// Embeds each text with the fake AI and stores it as one chunk of the note. The chunk rows keep `texts`, which default to the embedded texts.
export async function indexVectors(vault: string, note: { id: string }, embedded: string[], texts: string[] = embedded): Promise<void> {
  await storeVectors(vault, note.id, await embedTexts(env.AI, embedded), texts)
}

export async function withAi<R>(ai: unknown, run: () => Promise<R>): Promise<R> {
  const target = env as unknown as Record<string, unknown>
  const original = env.AI
  target.AI = ai
  try {
    return await run()
  }
  finally {
    target.AI = original
  }
}
