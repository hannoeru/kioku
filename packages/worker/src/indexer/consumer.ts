import type { Derived } from '../markdown/derived'
import type { VaultDurableObject } from '../vault'
import type { VectorDeps } from './vectors'
import { z } from 'zod'
import { extractDerived } from '../markdown/derived'
import { vaultStub } from '../vault/stub'
import { deleteNoteMirrors, deleteOwnMirrorAt, writeMirror } from './mirror'
import { deleteVectors, syncVectors } from './vectors'

const indexJobSchema = z.object({
  vault: z.string().min(1),
  noteId: z.string().min(1),
  version: z.int().positive(),
  op: z.enum(['upsert', 'delete']),
  previousPath: z.string().min(1).optional(),
  vectorIds: z.array(z.string().min(1).max(64)).max(1000).optional(),
})

export type IndexJob = z.infer<typeof indexJobSchema>

export interface DerivedInput extends Derived {
  noteId: string
  version: number
}

export interface IndexerDeps extends VectorDeps {
  applyDerived: (vault: string, input: DerivedInput) => Promise<ReturnType<VaultDurableObject['applyDerived']>>
  bucket: R2Bucket
}

export function indexerDeps(env: Env): IndexerDeps {
  return {
    bucket: env.MIRROR,
    ai: env.AI,
    vectorize: env.VECTORIZE,
    loadNote: (vault, id) => vaultStub(env, vault).indexNote(id),
    applyDerived: (vault, input) => vaultStub(env, vault).applyDerived(input),
    applyChunks: (vault, input) => vaultStub(env, vault).applyChunks(input),
  }
}

const RETRY_BASE_SECONDS = 10
const RETRY_MAX_SECONDS = 300

export function retryDelaySeconds(attempts: number): number {
  return Math.min(RETRY_BASE_SECONDS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_SECONDS)
}

export async function handleIndexBatch(batch: MessageBatch<unknown>, deps: IndexerDeps): Promise<void> {
  await Promise.all(batch.messages.map(async (message) => {
    const job = indexJobSchema.safeParse(message.body)
    if (!job.success) {
      console.error('index job dropped: invalid body', { id: message.id, issues: job.error.issues })
      message.ack()
      return
    }
    try {
      await runJob(job.data, deps, message.attempts > 1)
      message.ack()
    }
    catch (error) {
      if (isRefusedInput(error)) {
        console.error('index job dropped: the vault refused its input', { id: message.id, job: job.data, error })
        message.ack()
        return
      }
      console.error('index job failed', {
        id: message.id,
        attempts: message.attempts,
        job: job.data,
        error,
      })
      message.retry({
        delaySeconds: retryDelaySeconds(message.attempts),
      })
    }
  }))
}

// The vault validates RPC input and throws `invalid input: …`; the same job fails the same way on every retry.
function isRefusedInput(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('invalid input:')
}

async function runJob(job: IndexJob, deps: IndexerDeps, retried: boolean): Promise<void> {
  if (job.op === 'delete') {
    await deleteNoteMirrors(deps.bucket, job.vault, job.noteId)
    await deleteVectors(deps.vectorize, job.vectorIds ?? [])
    return
  }
  const indexed = await deps.loadNote(job.vault, job.noteId)
  if (!indexed)
    return
  const { note } = indexed
  await writeMirror(deps.bucket, job.vault, note)
  if (job.previousPath && job.previousPath !== note.path)
    await deleteOwnMirrorAt(deps.bucket, job.vault, job.previousPath, note.id)
  const derived = await deps.applyDerived(job.vault, {
    noteId: note.id,
    version: note.version,
    ...extractDerived(note.body),
  })
  if (derived.status === 'not_found') {
    await deleteOwnMirrorAt(deps.bucket, job.vault, note.path, note.id)
    return
  }
  await syncVectors(job.vault, indexed, deps, retried)
}
