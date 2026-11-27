import type { Connection } from './fixtures/mcp'
import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { snapshotKey } from '../src/ops/snapshot'
import { vaultRegistry } from '../src/vault/registry'
import { oauthConnection, patConnection, testEnv, text, tool } from './fixtures/mcp'
import { indexVectors } from './fixtures/semantic'
import { api, dashboard } from './fixtures/session'
import { actor, created, holdJobs, note, openVault, testVaultName } from './fixtures/vault'

function vaultName(): string {
  return `w${crypto.randomUUID().slice(0, 8)}`
}

async function write(connection: Connection, vault: string, title: string, body: string): Promise<{ id: string, path: string }> {
  const result = await tool(connection, 'memory_write', {
    vault,
    title,
    body,
    type: 'fact',
    on_duplicate: 'create',
  })
  expect(result.structuredContent?.status, text(result)).toBe('created')
  return result.structuredContent
}

describe('vault registry', () => {
  it('starts with personal as the default vault', async () => {
    const vaults = await vaultRegistry(env).list()
    expect(vaults).toEqual([
      {
        name: 'personal',
        description: '',
        created_at: expect.any(String),
        default: true,
      },
    ])
  })

  it('creates a vault once, lists the default first and moves the default', async () => {
    const registry = vaultRegistry(env)
    const work = vaultName()
    expect(await registry.create(work)).toEqual({
      name: work,
      description: '',
      created_at: expect.any(String),
      default: false,
    })
    expect(await registry.create(work), 'a second create of the same name creates nothing').toBeUndefined()

    expect(await registry.setDefault(work)).toBe(true)
    expect((await registry.list()).map(vault => [vault.name, vault.default])).toEqual([
      [work, true],
      ['personal', false],
    ])
    expect(await registry.setDefault('missing'), 'an unknown vault cannot become the default').toBe(false)
    expect((await registry.list())[0]!.name).toBe(work)
  })
})

describe('vaults REST API', () => {
  it('lists, creates and sets the default vault, and the session lists the default first', async () => {
    const session = await dashboard()
    const work = vaultName()
    const createdVault = await api(session, '/vaults', {
      method: 'POST',
      body: { name: work },
    })
    expect(createdVault.status).toBe(201)
    expect((await createdVault.json<any>()).vault).toMatchObject({ name: work, default: false })

    const again = await api(session, '/vaults', {
      method: 'POST',
      body: { name: work },
    })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: 'conflict' })

    const invalid = await api(session, '/vaults', {
      method: 'POST',
      body: { name: 'Work Vault' },
    })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toMatchObject({ error: 'invalid_request' })

    const moved = await api(session, `/vaults/${work}/default`, { method: 'POST' })
    expect(moved.status).toBe(200)
    expect((await moved.json<any>()).vaults.map((vault: { name: string }) => vault.name)).toEqual([work, 'personal'])

    const listed = await (await api(session, '/vaults')).json<any>()
    expect(listed.vaults.map((vault: { name: string, default: boolean }) => [vault.name, vault.default])).toEqual([
      [work, true],
      ['personal', false],
    ])
    expect((await (await api(session, '/session')).json<any>()).vaults).toEqual([work, 'personal'])

    const unknown = await api(session, '/vaults/nothing/default', { method: 'POST' })
    expect(unknown.status).toBe(404)
  })

  it('creates a token for a new vault, with its vaults in registry order', async () => {
    const session = await dashboard()
    const work = vaultName()
    await vaultRegistry(env).create(work)
    const response = await api(session, '/tokens', {
      method: 'POST',
      body: {
        name: 'two vaults',
        scopes: ['memory:read'],
        vaults: [work, 'personal'],
      },
    })
    expect(response.status).toBe(201)
    expect((await response.json<any>()).record.vaults).toEqual(['personal', work])
  })

  it('serves the notes of a registered vault other than personal to the dashboard', async () => {
    const session = await dashboard()
    const work = vaultName()
    await vaultRegistry(env).create(work)
    const written = await created(openVault(work), note('Work note', 'Only in work.'))
    const listed = await (await api(session, `/vaults/${work}/notes`)).json<any>()
    expect(listed.items.map((item: { id: string }) => item.id)).toEqual([written.id])
  })
})

describe('grants limited to vaults', () => {
  it('lets a grant for work alone read work and refuses personal, also through vaults and "*"', async () => {
    const work = testVaultName()
    const connection = await oauthConnection(['memory:write'], [work])
    await write(connection, work, 'Work only fact', 'The work standup is at 10.')

    const personal = await tool(connection, 'memory_search', { query: 'standup', vault: 'personal' })
    expect(personal.isError).toBe(true)
    expect(text(personal)).toContain('vault "personal" is not available')

    const listed = await tool(connection, 'memory_search', {
      query: 'standup',
      vaults: [work, 'personal'],
    })
    expect(listed.isError).toBe(true)
    expect(text(listed)).toContain('vault "personal" is not available')

    const all = await tool(connection, 'memory_search', { query: 'standup', vaults: '*' })
    expect(all.structuredContent.vaults).toEqual([work])
    expect(all.structuredContent.results.map((hit: { vault: string }) => hit.vault)).toEqual([work])

    const read = await tool(connection, 'memory_list', { vault: 'personal' })
    expect(read.isError).toBe(true)

    const status = await tool(connection, 'memory_status')
    expect(status.structuredContent.vaults.map((vault: { name: string }) => vault.name)).toEqual([work])
  })

  it('refuses vault and vaults together', async () => {
    const connection = await patConnection(['memory:read'])
    const result = await tool(connection, 'memory_search', { query: 'x', vault: connection.vaults[0], vaults: '*' })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('pass vault or vaults, not both')
  })
})

describe('cross-vault search and context', () => {
  it('searches every vault of the connection, fuses the ranked lists with RRF and names the vault of each hit', async () => {
    const [first, second] = [
      testVaultName(),
      testVaultName(),
    ]
    const connection = await patConnection(['memory:write'], [first, second])
    const a1 = await write(connection, first, 'Deploy checklist one', 'Deploy the worker with cf deploy.')
    const a2 = await write(connection, first, 'Deploy notes', 'Deploy after the tests pass.')
    const b1 = await write(connection, second, 'Deploy checklist two', 'Deploy the dashboard with cf deploy.')
    await indexVectors(first, a1, ['deploy checklist'])
    await indexVectors(second, b1, ['deploy checklist'])

    const result = await tool(connection, 'memory_search', { query: 'deploy checklist', vaults: '*' })
    const hits = result.structuredContent.results as { vault: string, id: string, score: number, url: string }[]
    expect(result.structuredContent.vaults).toEqual([first, second])
    expect(result.structuredContent.notice, 'a2 has no vectors').toBe('1 note has no vectors yet, so search by meaning can miss it.')
    expect(hits.map(hit => [hit.vault, hit.id])).toEqual([
      [first, a1.id],
      [second, b1.id],
      [first, a2.id],
    ])
    expect(hits.map(hit => hit.score)).toEqual([1 / 6, 1 / 6, 1 / 7])
    expect(hits.map(hit => hit.url)).toEqual([
      `memory://${first}/${a1.path}`,
      `memory://${second}/${b1.path}`,
      `memory://${first}/${a2.path}`,
    ])
    expect(text(result)).toContain(`3 notes in ${first}, ${second}`)

    const limited = await tool(connection, 'memory_search', {
      query: 'deploy checklist',
      vaults: [second, first],
      limit: 2,
    })
    expect(limited.structuredContent.vaults).toEqual([second, first])
    expect(limited.structuredContent.results).toHaveLength(2)
  })

  it('reads search hits from two vaults in one memory_read call, each URL from its own vault', async () => {
    const [first, second] = [
      testVaultName(),
      testVaultName(),
    ]
    const connection = await patConnection(['memory:write'], [first, second])
    const inFirst = await write(connection, first, 'Harbor note one', 'Harbor in the first vault.')
    const inSecond = await write(connection, second, 'Harbor note two', 'Harbor in the second vault.')

    const result = await tool(connection, 'memory_read', {
      ids: [
        `memory://${second}/${inSecond.path}`,
        inFirst.id,
        `memory://${second}/fact/nothing-here`,
      ],
    })

    expect(result.isError, text(result)).toBeUndefined()
    expect(result.structuredContent.vaults).toEqual([second, first])
    expect(result.structuredContent.notes.map((note: { vault: string, id: string }) => [note.vault, note.id])).toEqual([
      [second, inSecond.id],
      [first, inFirst.id],
    ])
    expect(result.structuredContent.missing).toEqual([`memory://${second}/fact/nothing-here`])
    expect(text(result)).toContain(`Not found in ${second}: memory://${second}/fact/nothing-here`)
  })

  it('refuses a memory:// URL of another vault when vault is set, and names the fix', async () => {
    const [first, second] = [
      testVaultName(),
      testVaultName(),
    ]
    const connection = await patConnection(['memory:write'], [first, second])
    const inSecond = await write(connection, second, 'Other vault note', 'Only in the second vault.')

    const result = await tool(connection, 'memory_read', {
      vault: first,
      ids: [`memory://${second}/${inSecond.path}`],
    })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain(`names vault "${second}", but vault is "${first}". Leave out vault to read each URL from its own vault, or pass vault "${second}".`)
  })

  it('refuses a memory:// URL of a vault that the connection does not have', async () => {
    const connection = await patConnection(['memory:read'])
    const result = await tool(connection, 'memory_read', {
      ids: ['memory://elsewhere/fact/x'],
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('vault "elsewhere" is not available to this connection')
  })

  it('keeps the single-vault scores when only one vault is searched', async () => {
    const connection = await patConnection(['memory:write'])
    const vault = connection.vaults[0]!
    await write(connection, vault, 'Lone note', 'A lone keyword: zebra.')
    const viaVault = await tool(connection, 'memory_search', { query: 'zebra', vault })
    const viaVaults = await tool(connection, 'memory_search', {
      query: 'zebra',
      vaults: [vault],
    })
    expect(viaVaults.structuredContent.results).toEqual(viaVault.structuredContent.results)
  })

  it('loads context from several vaults, splits the token budget and tags each item with its vault', async () => {
    const [first, second] = [
      testVaultName(),
      testVaultName(),
    ]
    const connection = await patConnection(['memory:write'], [first, second])
    await write(connection, first, 'First recent', 'In the first vault.')
    await write(connection, second, 'Second recent', 'In the second vault.')

    const result = await tool(connection, 'memory_context', { vaults: '*', budget_tokens: 2000 })
    expect(result.structuredContent.vaults).toEqual([first, second])
    expect(result.structuredContent.recent.map((item: { vault: string, title: string }) => [item.vault, item.title])).toEqual([
      [first, 'First recent'],
      [second, 'Second recent'],
    ])
    expect(result.structuredContent.budget_tokens).toBe(2000)

    const tooSmall = await tool(connection, 'memory_context', { vaults: '*', budget_tokens: 150 })
    expect(tooSmall.isError).toBe(true)
    expect(text(tooSmall)).toContain('Raise budget_tokens to at least 200')
  })
})

describe('nightly over the registry', () => {
  it('snapshots every registered vault', async () => {
    const work = vaultName()
    await vaultRegistry(env).create(work)
    for (const name of ['personal', work]) {
      const stub = openVault(name)
      await holdJobs(stub)
      await stub.write(actor, note(`Nightly note in ${name}`, 'Body.'))
    }
    const day = new Date()
    await worker.scheduled(createScheduledController({ scheduledTime: day, cron: '0 18 * * *' }), testEnv)
    for (const name of ['personal', work])
      expect(await env.MIRROR.head(snapshotKey(name, day)), `snapshot of ${name}`).not.toBeNull()
  })
})
