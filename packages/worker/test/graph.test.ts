import type { VaultDurableObject } from '../src/vault'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { GRAPH_NODES_MAX } from '../src/vault/graph'
import { origin } from './fixtures/mcp'
import { api, dashboard, sessionBrowser } from './fixtures/session'
import { actor, created, derive, holdJobs, note, openVault, rejection } from './fixtures/vault'

type Stub = DurableObjectStub<VaultDurableObject>

async function linked(vault: Stub, title: string, body: string, extra: Parameters<typeof note>[2] = {}): Promise<string> {
  const { id } = await created(vault, note(title, body, extra))
  await derive(vault, id)
  return id
}

async function seed(vault: Stub) {
  await holdJobs(vault)
  const old = await linked(vault, 'Old design', 'Replaced.', { type: 'decision', path: 'design/old' })
  const queues = await linked(vault, 'Queues', 'Mirror writes.', { type: 'project', path: 'infra/queues' })
  const kioku = await linked(vault, 'Kioku', [
    '- uses [[Queues]]',
    '- part_of [[Queues]]',
    '- relates_to [[Kioku]]',
    '- replaces [[Old design]]',
    '- relates_to [[Missing page]]',
  ].join('\n'), { type: 'project', path: 'infra/kioku' })
  await vault.edit(actor, {
    id: queues,
    if_version: 1,
    ops: [
      { op: 'append', text: '- part_of [[Kioku]]\n- relates_to [[missing PAGE]]' },
    ],
  })
  await derive(vault, queues)
  const lonely = await linked(vault, 'Lonely', 'No links.', { path: 'facts/lonely' })
  await vault.forget(actor, {
    ids: [old],
    mode: 'archive',
    reason: 'replaced',
  })
  return { old, queues, kioku, lonely }
}

describe('vault graph', () => {
  it('returns the active notes as nodes and each link between them once, without self links, unresolved targets or archived notes', async () => {
    const vault = openVault()
    const { queues, kioku, lonely } = await seed(vault)

    const graph = await vault.graph({})
    expect(graph.nodes).toEqual([
      {
        id: kioku,
        title: 'Kioku',
        path: 'infra/kioku',
        type: 'project',
        status: 'active',
        collection: null,
        degree: 2,
        lang: null,
      },
      {
        id: queues,
        title: 'Queues',
        path: 'infra/queues',
        type: 'project',
        status: 'active',
        collection: null,
        degree: 2,
        lang: null,
      },
      {
        id: lonely,
        title: 'Lonely',
        path: 'facts/lonely',
        type: 'fact',
        status: 'active',
        collection: null,
        degree: 0,
        lang: null,
      },
    ])
    expect(graph.edges).toEqual(expect.arrayContaining([
      { from: kioku, to: queues },
      { from: queues, to: kioku },
    ]))
    expect(graph.edges).toHaveLength(2)
    expect(graph.unresolved).toEqual([])
    expect(graph.truncated).toBe(false)
  })

  it('groups unresolved targets without case and lists the returned notes that link to each', async () => {
    const vault = openVault()
    const { queues, kioku } = await seed(vault)
    const { unresolved } = await vault.graph({ include_unresolved: true })
    expect(unresolved).toEqual([
      {
        title: 'Missing page',
        from: [kioku, queues],
      },
    ])
  })

  it('filters by status, type and folder, and keeps only the edges between the returned notes', async () => {
    const vault = openVault()
    const { old, queues, kioku, lonely } = await seed(vault)

    const all = await vault.graph({
      status: ['active', 'archived'],
    })
    expect(all.nodes.map(node => node.id).sort()).toEqual([old, queues, kioku, lonely].sort())
    expect(all.edges).toContainEqual({ from: kioku, to: old })
    expect(all.nodes.find(node => node.id === old)).toMatchObject({ status: 'archived', degree: 1 })

    const archived = await vault.graph({ status: 'archived' })
    expect(archived.nodes.map(node => node.id)).toEqual([old])
    expect(archived.edges).toEqual([])

    expect((await vault.graph({ type: 'fact' })).nodes.map(node => node.id)).toEqual([lonely])
    const infra = await vault.graph({ path_prefix: 'infra/', include_unresolved: true })
    expect(infra.nodes.map(node => node.id)).toEqual([kioku, queues])
    expect(infra.edges).toHaveLength(2)
    expect(infra.unresolved).toEqual([
      {
        title: 'Missing page',
        from: [kioku, queues],
      },
    ])
  })

  it('names the collection of a collection note', async () => {
    const vault = openVault()
    const loose = await linked(vault, 'Loose', 'Not in a collection.', { path: 'docs-draft/loose' })
    await vault.putCollection({ name: 'docs', description: 'Docs', admin: true })
    const [file] = (await vault.uploadCollectionFiles(actor, {
      name: 'docs',
      files: [
        { path: 'guide.md', content: '# Guide\n\n- relates_to [[Loose]]\n' },
      ],
    }))!
    expect(file).toMatchObject({ status: 'created' })
    const guide = file!.id!
    await derive(vault, guide)

    const graph = await vault.graph({})
    expect(graph.nodes.map(({ id, collection }) => ({ id, collection }))).toEqual(expect.arrayContaining([
      { id: guide, collection: 'docs' },
      { id: loose, collection: null },
    ]))
    expect(graph.edges).toEqual([
      { from: guide, to: loose },
    ])
  })

  it(`keeps the ${GRAPH_NODES_MAX} most linked notes and says that it truncated the graph`, async () => {
    const vault = openVault()
    await runInDurableObject(vault, (_instance, state) => {
      const now = new Date().toISOString()
      for (let index = 0; index <= GRAPH_NODES_MAX; index++) {
        const id = `n${String(index).padStart(5, '0')}`
        state.storage.sql.exec(
          `INSERT INTO notes (id, path, title, type, status, body, version, content_hash, created_at, updated_at)
           VALUES (?, ?, ?, 'fact', 'active', '', 1, ?, ?, ?)`,
          id,
          `bulk/${id}`,
          `Bulk ${id}`,
          id,
          now,
          now,
        )
      }
      for (const from of ['n05000', 'n04999'])
        state.storage.sql.exec(`INSERT INTO links (from_id, to_id, to_title, rel) VALUES (?, 'n04998', 'Bulk n04998', 'relates_to')`, from)
    })

    const graph = await vault.graph({})
    expect(graph.truncated).toBe(true)
    expect(graph.nodes).toHaveLength(GRAPH_NODES_MAX)
    expect(graph.nodes.slice(0, 3).map(node => [node.id, node.degree])).toEqual([
      ['n04998', 2],
      ['n04999', 1],
      ['n05000', 1],
    ])
    expect(graph.edges).toHaveLength(2)
  })

  it(`returns ${GRAPH_NODES_MAX} unresolved targets and says that it truncated the graph`, async () => {
    const vault = openVault()
    const id = await linked(vault, 'Index', 'Links to missing notes.')
    await runInDurableObject(vault, (_instance, state) => {
      for (let index = 0; index <= GRAPH_NODES_MAX; index++)
        state.storage.sql.exec(`INSERT INTO links (from_id, to_title, rel) VALUES (?, ?, 'relates_to')`, id, `Missing ${index}`)
    })

    const graph = await vault.graph({ include_unresolved: true })
    expect(graph.nodes).toHaveLength(1)
    expect(graph.unresolved).toHaveLength(GRAPH_NODES_MAX)
    expect(graph.truncated).toBe(true)
  })

  it('refuses an input outside the schema', async () => {
    expect(await rejection(openVault().graph({ status: 'gone' } as never))).toMatch(/invalid input/)
  })
})

describe('gET /api/v1/graph', () => {
  it('returns the graph of the vault and passes the filters', async () => {
    const { queues, kioku, old } = await seed(openVault())
    const session = await dashboard()

    const response = await api(session, `/graph?include_unresolved=true`)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const graph = await response.json<any>()
    expect(graph.nodes.map((node: { title: string }) => node.title)).toEqual(['Kioku', 'Queues', 'Lonely'])
    expect(graph.unresolved).toEqual([
      {
        title: 'Missing page',
        from: [kioku, queues],
      },
    ])

    const filtered = await (await api(session, `/graph?status=active,archived&type=decision&path_prefix=design/`)).json<any>()
    expect(filtered).toEqual({
      nodes: [
        expect.objectContaining({ id: old, status: 'archived' }),
      ],
      edges: [],
      unresolved: [],
      truncated: false,
    })
  })

  it('answers 400 for an unknown status, type or flag', async () => {
    const session = await dashboard()
    for (const query of [
      'status=gone',
      'status=',
      'type=thing',
      'include_unresolved=maybe',
      'depth=2',
    ])
      expect((await api(session, `/graph?${query}`)).status, query).toBe(400)
  })

  it('refuses a request without an owner session', async () => {
    const stranger = await sessionBrowser({ githubId: 42, login: 'stranger' })
    expect((await stranger.fetch(`${origin}/api/v1/graph`)).status).toBe(401)
  })
})
