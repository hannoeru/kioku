import type { Derived } from '../markdown/derived'
import type { VaultDurableObject } from '../vault'
import type { VectorDeps } from './vectors'
import { z } from 'zod'
import { extractDerived } from '../markdown/derived'
import { vaultStub } from '../vault/stub'
import { deleteOwnMirrorAt, writeMirror } from './mirror'
import { syncVectors } from './vectors'

const jobTarget = {
  vault: z.string().min(1),
  noteId: z.string().min(1),
  version: z.int().positive(),
}

// A delete job carries every path that a version of the note had, because the note and its versions are gone when the job runs.
const indexJobSchema = z.discriminatedUnion('op', [
  z.object({
    ...jobTarget,
    op: z.literal('upsert'),
    previousPath: z.string().min(1).optional(),
  }),
  z.object({
    ...jobTarget,
    op: z.literal('delete'),
    paths: z.array(z.string().min(1)),
  }),
])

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

// The messages of one note run as one job, so that two quick edits of a note do not load, embed and mirror the same version
// twice. A delete wins, because a later upsert of a deleted note has nothing to load.
interface NoteWork {
  vault: string
  noteId: string
  deletePaths: string[] | null
  previousPaths: string[]
  messages: { message: Message<unknown>, job: IndexJob }[]
}

function groupByNote(messages: readonly Message<unknown>[]): NoteWork[] {
  const groups = new Map<string, NoteWork>()
  for (const message of messages) {
    const parsed = indexJobSchema.safeParse(message.body)
    if (!parsed.success) {
      console.error('index job dropped: invalid body', { id: message.id, issues: parsed.error.issues })
      message.ack()
      continue
    }
    const job = parsed.data
    const key = `${job.vault}\0${job.noteId}`
    const work = groups.get(key) ?? {
      vault: job.vault,
      noteId: job.noteId,
      deletePaths: null,
      previousPaths: [],
      messages: [],
    }
    groups.set(key, work)
    work.messages.push({ message, job })
    if (job.op === 'delete') {
      work.deletePaths = [
        ...new Set([
          ...work.deletePaths ?? [],
          ...job.paths,
        ]),
      ]
    }
    else if (job.previousPath !== undefined && !work.previousPaths.includes(job.previousPath)) {
      work.previousPaths.push(job.previousPath)
    }
  }
  return [
    ...groups.values(),
  ]
}

export async function handleIndexBatch(batch: MessageBatch<unknown>, deps: IndexerDeps): Promise<void> {
  await Promise.all(groupByNote(batch.messages).map(async (work) => {
    try {
      await runWork(work, deps)
      for (const { message } of work.messages)
        message.ack()
    }
    catch (error) {
      const jobs = work.messages.map(({ job }) => job)
      if (isRefusedInput(error)) {
        console.error('index job dropped: the vault refused its input', {
          ids: work.messages.map(({ message }) => message.id),
          jobs,
          error,
        })
        for (const { message } of work.messages)
          message.ack()
        return
      }
      for (const { message, job } of work.messages) {
        console.error('index job failed', {
          id: message.id,
          attempts: message.attempts,
          job,
          error,
        })
        message.retry({
          delaySeconds: retryDelaySeconds(message.attempts),
        })
      }
    }
  }))
}

// The vault validates RPC input and throws `invalid input: …`; the same job fails the same way on every retry.
function isRefusedInput(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('invalid input:')
}

async function runWork({ vault, noteId, deletePaths, previousPaths }: NoteWork, deps: IndexerDeps): Promise<void> {
  if (deletePaths !== null) {
    for (const path of deletePaths)
      await deleteOwnMirrorAt(deps.bucket, vault, path, noteId)
    return
  }
  const indexed = await deps.loadNote(vault, noteId)
  if (!indexed)
    return
  const { note } = indexed
  await writeMirror(deps.bucket, vault, note)
  for (const path of previousPaths) {
    if (path !== note.path)
      await deleteOwnMirrorAt(deps.bucket, vault, path, note.id)
  }
  const derived = await deps.applyDerived(vault, {
    noteId: note.id,
    version: note.version,
    ...extractDerived(note.body),
  })
  if (derived.status === 'not_found') {
    await deleteOwnMirrorAt(deps.bucket, vault, note.path, note.id)
    return
  }
  await syncVectors(vault, indexed, deps)
}
