import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { patConnection, rpc, text, tool } from './fixtures/mcp'
import { storeVectors, vectorOf } from './fixtures/semantic'
import { actor, created, holdJobs, note, openVault } from './fixtures/vault'

const numbered = (count: number) => Array.from({ length: count }, (_line, index) => `line ${index + 1}`).join('\n')

async function initialize(): Promise<string> {
  const result = await rpc(await patConnection(['memory:read']), 'initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1.0.0' },
  })
  return result.instructions
}

describe('memory_read line ranges', () => {
  it('returns only the asked body lines, with the range and the total line count', async () => {
    const stored = await created(openVault(), note('Long note', `${numbered(10)}\n`, { path: 'notes/long' }))
    const connection = await patConnection(['memory:read'])

    const ranged = await tool(connection, 'memory_read', {
      ids: [stored.id],
      from_line: 3,
      max_lines: 2,
    })
    const [read] = ranged.structuredContent.notes
    expect(read.text).toBe('line 3\nline 4')
    expect(read.lines).toEqual({ from: 3, to: 4, total: 10 })
    expect(text(ranged)).toContain('Lines 3 to 4 of 10.')

    const tail = (await tool(connection, 'memory_read', {
      ids: ['notes/long'],
      from_line: 9,
    })).structuredContent.notes[0]
    expect(tail.text).toBe('line 9\nline 10')
    expect(tail.lines).toEqual({ from: 9, to: 10, total: 10 })

    const past = (await tool(connection, 'memory_read', {
      ids: [stored.id],
      from_line: 20,
    })).structuredContent.notes[0]
    expect(past.text, 'a range after the last line is empty').toBe('')
    expect(past.lines).toEqual({ from: 20, to: 19, total: 10 })

    const whole = (await tool(connection, 'memory_read', {
      ids: [stored.id],
    })).structuredContent.notes[0]
    expect(whole.text, 'without a range the body is unchanged').toBe(`${numbered(10)}\n`)
    expect(whole.lines).toEqual({ from: 1, to: 10, total: 10 })
  })
})

describe('memory_read glob', () => {
  it('reads the active notes that match, in path order, within max_bytes, and lists the skipped paths', async () => {
    const vault = openVault()
    await created(vault, note('Alpha', 'a'.repeat(400), { path: 'projects/kioku/alpha' }))
    await created(vault, note('Big', Array.from({ length: 20 }, () => 'b'.repeat(100)).join('\n'), { path: 'projects/kioku/big' }))
    await created(vault, note('Gamma', 'c'.repeat(400), { path: 'projects/kioku/deep/gamma' }))
    await created(vault, note('Other', 'other body', { path: 'projects/other/top' }))
    await created(vault, note('Elsewhere', 'elsewhere body', { path: 'decision/elsewhere' }))
    const archived = await created(vault, note('Archived', 'archived body', { path: 'projects/kioku/archived' }))
    await vault.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'test',
    })
    const connection = await patConnection(['memory:read'])

    const all = await tool(connection, 'memory_read', { glob: 'projects/kioku/**', include_links: false })
    expect(all.structuredContent.notes.map((read: { path: string }) => read.path), 'archived notes are left out').toEqual([
      'projects/kioku/alpha',
      'projects/kioku/big',
      'projects/kioku/deep/gamma',
    ])
    expect(all.structuredContent).toMatchObject({ skipped: [], skipped_total: 0 })
    expect(all.structuredContent.notice).toBeUndefined()

    const oneFolder = await tool(connection, 'memory_read', { glob: 'projects/*/a?pha' })
    expect(oneFolder.structuredContent.notes.map((read: { path: string }) => read.path), '"*" and "?" stay inside one folder').toEqual(['projects/kioku/alpha'])

    const budget = await tool(connection, 'memory_read', { glob: 'projects/**', max_bytes: 1000 })
    expect(budget.structuredContent.notes.map((read: { path: string }) => read.path), 'a note that does not fit is skipped, and the next ones still fit').toEqual([
      'projects/kioku/alpha',
      'projects/kioku/deep/gamma',
      'projects/other/top',
    ])
    expect(budget.structuredContent.skipped).toEqual(['projects/kioku/big'])
    expect(budget.structuredContent.skipped_total).toBe(1)
    expect(budget.structuredContent.notice).toContain('Truncated: 1 matching notes did not fit max_bytes 1000')
    expect(text(budget)).toContain('Skipped: projects/kioku/big.')

    const ranged = await tool(connection, 'memory_read', {
      glob: 'projects/**',
      max_bytes: 1000,
      max_lines: 1,
      from_line: 1,
    })
    expect(ranged.structuredContent.skipped_total, 'the budget counts the returned lines, not the whole bodies').toBe(0)

    const none = await tool(connection, 'memory_read', { glob: 'nothing/**' })
    expect(text(none)).toBe('No active notes match "nothing/**".')
  })

  it('matches a glob of many wildcards in time proportional to the glob and the path', async () => {
    const vault = openVault()
    for (let index = 0; index < 50; index++)
      await created(vault, note(`Note ${index}`, `body ${index}`, { path: `projects/kioku/deep/folder/note-${index}`, on_duplicate: 'create' }))
    const connection = await patConnection(['memory:read'])
    const glob = `${'**'.repeat(149)}#`

    const start = performance.now()
    const read = await tool(connection, 'memory_read', { glob })
    const elapsed = performance.now() - start

    expect(read.isError).toBeFalsy()
    expect(read.structuredContent.notes).toEqual([])
    expect(elapsed, 'the vault is not held by a backtracking match').toBeLessThan(100)
  })

  it('refuses ids together with glob, and version with glob', async () => {
    const connection = await patConnection(['memory:read'])
    const both = await tool(connection, 'memory_read', {
      ids: ['a'],
      glob: 'a/*',
    })
    expect(both.isError).toBe(true)
    expect(text(both)).toContain('pass ids or glob')
    const versioned = await tool(connection, 'memory_read', { glob: 'a/*', version: 1 })
    expect(versioned.isError).toBe(true)
    expect(text(versioned)).toContain('version needs ids')
  })
})

describe('memory_status', () => {
  it('gives the note counts by status and the notes waiting for vectors', async () => {
    const vault = openVault()
    await holdJobs(vault)
    const embedded = await created(vault, note('Embedded', 'Has a vector.'))
    await storeVectors(embedded.id, [
      vectorOf(1),
    ])
    await created(vault, note('Waiting', 'No vector yet.'))
    await created(vault, note('A task', 'Tasks get no vectors.', { type: 'task' }))
    const archived = await created(vault, note('Archived', 'Archived notes get no vectors.'))
    await vault.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'test',
    })

    const status = await tool(await patConnection(['memory:read']), 'memory_status')
    expect(status.structuredContent).toMatchObject({
      notes: { active: 3, superseded: 0, archived: 1 },
      waiting_for_vectors: 1,
      collections: [],
    })
    expect(status.structuredContent).not.toHaveProperty('vaults')
    expect(text(status)).toContain('Notes: 3 active, 0 superseded, 1 archived. Waiting for vectors: 1.')
  })
})

describe('server instructions', () => {
  it('give the active note count after the protocol', async () => {
    await created(openVault(), note('One note', 'Body.'))

    const instructions = await initialize()
    expect(instructions).toContain('Search before you write')
    expect(instructions).toContain('Memory: 1 active notes (memory_status gives the details).')
    expect(instructions).not.toContain('read-only')
    expect(instructions.split(/\s+/).length).toBeLessThanOrEqual(250)
  })

  it('fall back to the protocol without the status lines, and log, when the vault status fails', async () => {
    const connection = await patConnection(['memory:read'])
    const target = env as unknown as Record<string, unknown>
    const vault = env.VAULT
    target.VAULT = {
      getByName: () => ({
        status: () => Promise.reject(new Error('vault is down')),
      }),
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await rpc(connection, 'initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      })
      expect(result.instructions).toContain('Search before you write')
      expect(result.instructions).not.toContain('Memory:')
      expect(error).toHaveBeenCalledWith('server instructions without status lines: the vault status failed', expect.objectContaining({
        error: expect.any(Error),
      }))
    }
    finally {
      target.VAULT = vault
      error.mockRestore()
    }
  })
})
