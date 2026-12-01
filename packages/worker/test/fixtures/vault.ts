import type { VaultDurableObject } from '../../src/vault'
import type { WriteInput } from '../../src/vault/inputs'
import type { Actor, IndexJob } from '../../src/vault/model'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { migrate } from 'drizzle-orm/durable-sqlite/migrator'
import { onTestFinished, vi } from 'vitest'
import migrations from '../../drizzle/migrations.js'
import { extractDerived } from '../../src/markdown/derived'
import { vaultStub } from '../../src/vault/stub'

export const actor: Actor = {
  clientId: 'https://claude.ai/oauth/client',
  clientName: 'Claude',
  clientDomain: 'claude.ai',
  tokenId: 'tok_1',
  githubId: 42,
}

// test/setup.ts empties the vault before each test.
export function openVault(): DurableObjectStub<VaultDurableObject> {
  return vaultStub(env)
}

// Deletes the storage of the vault and migrates it again in the same instance, which keeps no state outside storage.
// An abort also resets the vault, but workerd on Linux logs each abort as an uncaught outputGateBroken exception.
export async function emptyVault(): Promise<void> {
  await runInDurableObject(vaultStub(env), async (_instance, state) => {
    await state.storage.deleteAll()
    await migrate(drizzle(state.storage), migrations)
  })
}

export function note(title: string, body: string, extra: Partial<WriteInput> = {}): WriteInput {
  return {
    title,
    body,
    type: 'fact',
    source: { client: 'test' },
    ...extra,
  }
}

export async function created(vault: DurableObjectStub<VaultDurableObject>, input: WriteInput): Promise<{ id: string, version: number, path: string }> {
  const result = await vault.write(actor, input)
  if (result.status !== 'created')
    throw new Error(`expected a created note, got ${result.status}`)
  return result
}

// Applies the observations and links of the current body, as the Queue consumer does after a commit.
export async function derive(vault: DurableObjectStub<VaultDurableObject>, id: string): Promise<void> {
  const current = (await vault.exportNote(id))!
  await vault.applyDerived({
    noteId: id,
    version: current.version,
    ...extractDerived(current.body),
  })
}

export interface SentJob {
  job: IndexJob
  committedVersion: number | null
}

export async function captureJobs<R>(
  vault: DurableObjectStub<VaultDurableObject>,
  run: (instance: VaultDurableObject) => Promise<R>,
  failSend = false,
): Promise<{ result: R, jobs: IndexJob[], sent: SentJob[] }> {
  return runInDurableObject(vault, async (instance: VaultDurableObject) => {
    const queue = (instance as unknown as { env: Env }).env.INDEX_QUEUE
    const send = queue.sendBatch.bind(queue)
    const sent: SentJob[] = []
    const spy = vi.spyOn(queue, 'sendBatch').mockImplementation(async (messages, options) => {
      if (failSend)
        throw new Error('queue unavailable')
      for (const message of messages) {
        const job = message.body as IndexJob
        sent.push({ job, committedVersion: instance.exportNote(job.noteId)?.version ?? null })
      }
      return send(messages, options)
    })
    try {
      const result = await run(instance)
      return {
        result,
        jobs: sent.map(entry => entry.job),
        sent,
      }
    }
    finally {
      spy.mockRestore()
    }
  })
}

export async function rejection(call: Promise<unknown>): Promise<string> {
  try {
    await call
  }
  catch (error) {
    return (error as Error).message
  }
  throw new Error('expected the call to reject')
}

export async function holdJobs(vault: DurableObjectStub<VaultDurableObject>): Promise<IndexJob[]> {
  const held: IndexJob[] = []
  await runInDurableObject(vault, (instance: VaultDurableObject) => {
    const queue = (instance as unknown as { env: Env }).env.INDEX_QUEUE
    const spy = vi.spyOn(queue, 'sendBatch').mockImplementation(async (messages) => {
      held.push(...[...messages].map(message => message.body as IndexJob))
      return {
        metadata: {
          metrics: { backlogCount: 0, backlogBytes: 0 },
        },
      } as QueueSendBatchResponse
    })
    onTestFinished(() => runInDurableObject(vault, () => spy.mockRestore()))
  })
  return held
}
