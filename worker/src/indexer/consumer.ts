import type { Derived } from '../markdown/derived'
import type { MirrorNote } from '../markdown/note'
import { z } from 'zod'
import { extractDerived } from '../markdown/derived'
import { deleteNoteMirrors, deleteOwnMirrorAt, writeMirror } from './mirror'

const indexJobSchema = z.object({
  vault: z.string().min(1),
  noteId: z.string().min(1),
  version: z.int().positive(),
  op: z.enum(['upsert', 'delete']),
  previousPath: z.string().min(1).optional(),
})

export type IndexJob = z.infer<typeof indexJobSchema>

export interface DerivedInput extends Derived {
  noteId: string
  version: number
}

export interface IndexerDeps {
  loadNote: (vault: string, id: string) => Promise<MirrorNote | null>
  applyDerived: (vault: string, input: DerivedInput) => Promise<unknown>
  bucket: R2Bucket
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
      await runJob(job.data, deps)
      message.ack()
    }
    catch (error) {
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

async function runJob(job: IndexJob, deps: IndexerDeps): Promise<void> {
  if (job.op === 'delete') {
    await deleteNoteMirrors(deps.bucket, job.vault, job.noteId)
    return
  }
  const note = await deps.loadNote(job.vault, job.noteId)
  if (!note)
    return
  await writeMirror(deps.bucket, job.vault, note)
  if (job.previousPath && job.previousPath !== note.path)
    await deleteOwnMirrorAt(deps.bucket, job.vault, job.previousPath, note.id)
  await deps.applyDerived(job.vault, {
    noteId: note.id,
    version: note.version,
    ...extractDerived(note.body),
  })
}
