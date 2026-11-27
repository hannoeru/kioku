import type { Actor, IndexJob, Note } from './model'
import type { NoteChange, VaultStore } from './store'
import { changeSummary } from './store'
import { contentHash } from './text'

export interface VaultWriter {
  store: VaultStore
  storage: DurableObjectStorage
  // Sends the index jobs after the commit.
  send: (jobs: IndexJob[]) => Promise<void>
}

type ChangeableField = 'title' | 'body' | 'type' | 'tags' | 'path' | 'topic_key' | 'pinned' | 'status' | 'extra_frontmatter'

// The fields of `wanted` that differ from the note.
export function changedFields(note: Note, wanted: Partial<Pick<Note, ChangeableField>>): NoteChange {
  const change: NoteChange = {}
  for (const [key, value] of Object.entries(wanted)) {
    if (value !== undefined && JSON.stringify(value) !== JSON.stringify(note[key as ChangeableField]))
      Object.assign(change, { [key]: value })
  }
  return change
}

export type CommitResult<R>
  = | { status: 'unchanged' | 'updated', note: Note }
    | { status: 'stopped', result: R }

export interface CommitPlan<R> {
  op: string
  // The start of the audit summary; the changed fields follow it.
  label: string
  // Runs in the transaction on the current note, because other requests can run during the hash. A result stops the commit.
  recheck: (current: Note | undefined) => R | undefined
  // Runs in the transaction after the update.
  also?: (updated: Note) => void
}

// The one path that commits a change of an existing note as a new version and sends its index job.
export async function commitChange<R>(writer: VaultWriter, actor: Actor, note: Note, change: NoteChange, plan: CommitPlan<R>): Promise<CommitResult<R>> {
  if (Object.keys(change).length === 0)
    return { status: 'unchanged', note }
  const hashed: NoteChange = change.title !== undefined || change.body !== undefined
    ? { ...change, contentHash: await contentHash(change.title ?? note.title, change.body ?? note.body) }
    : change
  const outcome = writer.storage.transactionSync(() => {
    const current = writer.store.byId(note.id)
    const stop = plan.recheck(current)
    if (stop !== undefined)
      return { stop }
    const committed = writer.store.update(current!, hashed, actor, plan.op, `${plan.label}changed ${changeSummary(hashed)}`)
    plan.also?.(committed.note)
    return { committed }
  })
  if ('stop' in outcome)
    return { status: 'stopped', result: outcome.stop as R }
  await writer.send([outcome.committed.job])
  return { status: 'updated', note: outcome.committed.note }
}
