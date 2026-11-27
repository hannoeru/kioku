import type { IndexJob } from '../src/vault/model'
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { mirrorKey } from '../src/indexer/mirror'
import { parseNoteFile } from '../src/markdown/note'
import { patConnection, testEnv, text, tool } from './fixtures/mcp'

async function runQueue(jobs: IndexJob[]) {
  const batch = createMessageBatch<IndexJob>('kioku-index', jobs.map((body, index) => ({
    id: `m${index}`,
    timestamp: new Date(),
    attempts: 1,
    body,
  })))
  await worker.queue(batch, testEnv)
  return getQueueResult(batch, createExecutionContext())
}

describe('write through /mcp, index through the queue, read the links back', () => {
  it('mirrors the note to R2 with its frontmatter and shows the links that the indexer extracted', async () => {
    const connection = await patConnection(['memory:write'])
    const vault = connection.vaults[0]!
    const target = await tool(connection, 'memory_write', { title: 'Cloudflare Queues', body: 'Message queue.', type: 'project' })
    const written = await tool(connection, 'memory_write', {
      title: 'Kioku primary store',
      body: 'One SQLite Durable Object per vault.\n\n- [reason] Serialized writes #consistency\n- relates_to [[Cloudflare Queues]]\n- part_of [[Kioku]]',
      type: 'decision',
      tags: ['kioku'],
      topic_key: 'kioku/primary-store',
    })
    const note = written.structuredContent
    expect(note.status, text(written)).toBe('created')

    const outcome = await runQueue([
      {
        vault,
        noteId: target.structuredContent.id,
        version: 1,
        op: 'upsert',
      },
      {
        vault,
        noteId: note.id,
        version: 1,
        op: 'upsert',
      },
    ])
    expect(outcome.explicitAcks.sort()).toEqual(['m0', 'm1'])
    expect(outcome.retryMessages).toEqual([])

    const object = await env.MIRROR.get(mirrorKey(vault, note.path))
    expect(object?.customMetadata).toEqual({ id: note.id, version: '1' })
    const file = parseNoteFile(await object!.text())
    expect(file).toMatchObject({
      id: note.id,
      title: 'Kioku primary store',
      type: 'decision',
      tags: ['kioku'],
      path: note.path,
      topic_key: 'kioku/primary-store',
      status: 'active',
      version: 1,
      source: { client: connection.clientId, client_name: 'Claude Code hook token' },
    })
    expect(file.body).toContain('- relates_to [[Cloudflare Queues]]')

    const after = await tool(connection, 'memory_read', {
      ids: [note.id],
      include_links: true,
    })
    expect(after.structuredContent.notes[0].links.outgoing).toEqual([
      expect.objectContaining({
        rel: 'relates_to',
        to_title: 'Cloudflare Queues',
        to_id: target.structuredContent.id,
        to_path: target.structuredContent.path,
      }),
      expect.objectContaining({ rel: 'part_of', to_title: 'Kioku', to_id: null }),
    ])
    expect(text(after)).toContain('-> relates_to [[Cloudflare Queues]]')
    const incoming = await tool(connection, 'memory_read', {
      ids: [target.structuredContent.id],
    })
    expect(incoming.structuredContent.notes[0].links.incoming).toEqual([
      expect.objectContaining({ rel: 'relates_to', from_id: note.id, from_title: 'Kioku primary store' }),
    ])
  })

  it('removes the mirror after a hard delete through /mcp', async () => {
    const connection = await patConnection(['memory:admin'])
    const vault = connection.vaults[0]!
    const written = (await tool(connection, 'memory_write', { title: 'Short-lived', body: 'x', type: 'note' })).structuredContent
    await runQueue([
      {
        vault,
        noteId: written.id,
        version: 1,
        op: 'upsert',
      },
    ])
    expect(await env.MIRROR.head(mirrorKey(vault, written.path))).not.toBeNull()

    await tool(connection, 'memory_forget', {
      ids: [written.id],
      mode: 'delete',
      reason: 'test',
      confirm: true,
    })
    await runQueue([
      {
        vault,
        noteId: written.id,
        version: 2,
        op: 'delete',
        paths: [written.path],
      },
    ])
    expect(await env.MIRROR.head(mirrorKey(vault, written.path))).toBeNull()
  })
})
