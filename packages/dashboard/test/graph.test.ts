import type { GraphResponse } from '../src/api/types'
import type { Palette } from '../src/lib/graph/model'
import type { Scene } from '../src/lib/graph/render'
import { describe, expect, it } from 'vitest'
import { noteTypes } from '../src/api/types'
import { fitTransform, hitTest, nodeRadius, toScreen, toWorld, ZOOM_MAX, zoomAt } from '../src/lib/graph/geometry'
import { buildView, ghostId, legendOf, neighborhood, searchNodes } from '../src/lib/graph/model'
import { graphParams, graphQuery, parseGraphQuery } from '../src/lib/graph/query'
import { LABEL_ZOOM, labelled } from '../src/lib/graph/render'

function graphNode(id: string, title: string, extra: Partial<GraphResponse['nodes'][number]> = {}): GraphResponse['nodes'][number] {
  return {
    id,
    title,
    path: `facts/${title.toLowerCase()}`,
    type: 'fact',
    status: 'active',
    collection: null,
    degree: 0,
    ...extra,
  }
}

// a - b - c - d in a line, e alone, and a and c link to the missing note "Ghost".
const graph: GraphResponse = {
  nodes: [
    graphNode('a', 'Alpha', { type: 'project', path: 'projects/alpha' }),
    graphNode('b', 'Beta'),
    graphNode('c', 'Gamma', { path: 'docs/gamma', collection: 'docs' }),
    graphNode('d', 'Delta', { path: 'docs/delta', collection: 'docs' }),
    graphNode('e', 'Alphabet soup'),
  ],
  edges: [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'c' },
    { from: 'c', to: 'd' },
  ],
  unresolved: [
    {
      title: 'Ghost',
      from: ['a', 'c', 'gone'],
    },
  ],
  truncated: false,
}

const full = { orphans: true, unresolved: false, depth: 1 }

describe('graph view', () => {
  it('counts the degree of each node from the edges it draws', () => {
    const view = buildView(graph, full)
    expect(view.nodes.map(node => [node.id, node.degree])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 2],
      ['d', 1],
      ['e', 0],
    ])
    expect(view.edges).toHaveLength(3)
  })

  it('adds a ghost node for each unresolved target, linked only from the notes in the graph', () => {
    const view = buildView(graph, { ...full, unresolved: true })
    const ghost = view.nodes.find(node => node.ghost)
    expect(ghost).toEqual({
      id: ghostId('Ghost'),
      title: 'Ghost',
      ghost: true,
      degree: 2,
    })
    expect(view.edges).toContainEqual({
      from: 'a',
      to: ghostId('Ghost'),
    })
    expect(view.edges).toContainEqual({
      from: 'c',
      to: ghostId('Ghost'),
    })
    expect(view.nodes.find(node => node.id === 'a')!.degree).toBe(2)
  })

  it('hides the notes without links when orphans are off', () => {
    expect(buildView(graph, { ...full, orphans: false }).nodes.map(node => node.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps only the neighborhood of the focus within the depth for a local graph', () => {
    expect(buildView(graph, { ...full, focus: 'b', depth: 1 }).nodes.map(node => node.id)).toEqual(['a', 'b', 'c'])
    const two = buildView(graph, { ...full, focus: 'b', depth: 2 })
    expect(two.nodes.map(node => node.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(two.edges).toHaveLength(3)
    expect(buildView(graph, {
      ...full,
      focus: 'e',
      depth: 3,
      orphans: false,
    }).nodes.map(node => node.id)).toEqual(['e'])
    expect(neighborhood(buildView(graph, full).adjacency, 'd', 2)).toEqual(new Set(['d', 'c', 'b']))
  })

  it('says when the focus is not in the graph', () => {
    const view = buildView(graph, { ...full, focus: 'zzz' })
    expect(view).toMatchObject({ focusMissing: true, nodes: [], edges: [] })
  })

  it('finds titles and paths, the equal title first and then by links', () => {
    const view = buildView(graph, full)
    expect(searchNodes(view.nodes, 'alpha').map(node => node.id)).toEqual(['a', 'e'])
    expect(searchNodes(view.nodes, ' GAMMA ').map(node => node.id)).toEqual(['c'])
    expect(searchNodes(view.nodes, 'docs/').map(node => node.id)).toEqual(['c', 'd'])
    expect(searchNodes(view.nodes, '')).toEqual([])
  })
})

const palette: Palette = {
  types: Object.fromEntries(noteTypes.map(type => [type, `color-${type}`])) as Palette['types'],
  folders: ['f1', 'f2'],
  other: 'other',
  ghost: 'ghost',
}

describe('graph colors', () => {
  it('colors by note type with a legend of the types in the graph, in the order of the types', () => {
    const view = buildView(graph, { ...full, unresolved: true })
    const legend = legendOf(view.nodes, 'type', palette, noteTypes)
    expect(legend.entries.map(entry => [entry.label, entry.color, entry.count])).toEqual([
      ['fact', 'color-fact', 4],
      ['project', 'color-project', 1],
      ['No such note yet', 'ghost', 1],
    ])
    expect(legend.colorOf(view.nodes[0]!)).toBe('color-project')
  })

  it('colors the largest folders in order, marks collections and puts the rest in Other folders', () => {
    const view = buildView(graph, full)
    const legend = legendOf(view.nodes, 'folder', palette, noteTypes)
    expect(legend.entries).toEqual([
      {
        key: 'docs',
        label: 'docs/',
        color: 'f1',
        count: 2,
        collection: true,
      },
      {
        key: 'facts',
        label: 'facts/',
        color: 'f2',
        count: 2,
        collection: false,
      },
      {
        key: 'other',
        label: 'Other folders',
        color: 'other',
        count: 1,
        collection: false,
      },
    ])
    expect(legend.colorOf(view.nodes.find(node => node.id === 'a')!)).toBe('other')
  })
})

describe('graph geometry', () => {
  it('maps between screen and world and zooms around the pointer', () => {
    const transform = zoomAt({ x: 10, y: 20, k: 1 }, 100, 100, 2)
    expect(toWorld(transform, 100, 100)).toEqual(toWorld({ x: 10, y: 20, k: 1 }, 100, 100))
    expect(toScreen(transform, ...toWorld(transform, 30, 40))).toEqual([30, 40])
    expect(zoomAt(transform, 0, 0, 1000).k).toBe(ZOOM_MAX)
  })

  it('hits the nearest node under the point, with slop for small nodes', () => {
    const circles = [
      { x: 0, y: 0, r: 5 },
      { x: 8, y: 0, r: 5 },
    ]
    expect(hitTest(circles, 1, 0)).toBe(0)
    expect(hitTest(circles, 5, 0)).toBe(1)
    expect(hitTest(circles, 0, 7)).toBe(-1)
    expect(hitTest(circles, 0, 7, 3)).toBe(0)
  })

  it('fits every node inside the view and grows the radius with the degree', () => {
    const transform = fitTransform([
      { x: -100, y: 0, r: 0 },
      { x: 100, y: 50, r: 0 },
    ], 400, 300, 0)
    expect(toScreen(transform, -100, 25)).toEqual([0, 150])
    expect(toScreen(transform, 100, 25)).toEqual([400, 150])
    expect(nodeRadius(9)).toBeGreaterThan(nodeRadius(1))
    expect(nodeRadius(10_000)).toBe(26)
  })

  it('labels only the active node, its neighbors and the matches until the view is zoomed in', () => {
    const view = buildView(graph, full)
    const placed = view.nodes.map((node, index) => ({
      node,
      x: index * 10,
      y: 0,
      r: 4,
      color: 'c',
      pinned: false,
    }))
    const scene: Scene = {
      nodes: placed,
      edges: [],
      transform: { x: 0, y: 0, k: 1 },
      width: 400,
      height: 300,
      active: 'b',
      neighbors: view.adjacency.get('b')!,
      matches: new Set(['e']),
      focus: null,
    }
    expect(labelled(scene).map(item => item.node.id).sort()).toEqual(['a', 'b', 'c', 'e'])
    expect(labelled({
      ...scene,
      transform: { x: 0, y: 0, k: LABEL_ZOOM },
    })).toHaveLength(5)
  })
})

describe('graph address', () => {
  it('reads the filters from the address and writes back only what differs from the defaults', () => {
    const filters = parseGraphQuery({
      status: 'archived,active,gone',
      type: 'fact',
      folder: 'docs/',
      orphans: 'hide',
      unresolved: 'show',
      color: 'folder',
      focus: 'a',
      depth: '3',
      q: 'alp',
    })
    expect(filters).toEqual({
      q: 'alp',
      type: 'fact',
      status: ['archived', 'active'],
      folder: 'docs/',
      orphans: false,
      unresolved: true,
      color: 'folder',
      focus: 'a',
      depth: 3,
    })
    expect(graphQuery(filters)).toEqual({
      q: 'alp',
      type: 'fact',
      status: 'archived,active',
      folder: 'docs/',
      orphans: 'hide',
      unresolved: 'show',
      color: 'folder',
      focus: 'a',
      depth: '3',
    })
    expect(graphParams(filters)).toEqual({
      status: ['archived', 'active'],
      type: 'fact',
      path_prefix: 'docs/',
      include_unresolved: true,
    })

    const defaults = parseGraphQuery({ depth: '9', color: 'rainbow' })
    expect(defaults).toMatchObject({
      orphans: true,
      unresolved: false,
      color: 'type',
      depth: 1,
    })
    expect(graphQuery(defaults)).toEqual({})
  })
})
