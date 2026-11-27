import type { GraphResponse, NoteStatus, NoteType } from '../../api/types'

export type GraphNote = GraphResponse['nodes'][number]

// A ghost is the target of an unresolved wikilink: it has a title, but no note.
export type ViewNode
  = | (GraphNote & { ghost: false })
    | { id: string, title: string, ghost: true, degree: number }

export interface ViewEdge {
  from: string
  to: string
}

export interface ViewOptions {
  orphans: boolean
  unresolved: boolean
  focus?: string
  depth: number
}

export interface GraphView {
  nodes: ViewNode[]
  edges: ViewEdge[]
  adjacency: Map<string, Set<string>>
  focusMissing: boolean
}

export function ghostId(title: string): string {
  return `ghost:${title.toLowerCase()}`
}

function adjacencyOf(edges: ViewEdge[]): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>()
  const add = (from: string, to: string) => {
    const set = adjacency.get(from) ?? new Set()
    set.add(to)
    adjacency.set(from, set)
  }
  for (const { from, to } of edges) {
    add(from, to)
    add(to, from)
  }
  return adjacency
}

// The ids within depth links of the focus, in either direction.
export function neighborhood(adjacency: Map<string, Set<string>>, focus: string, depth: number): Set<string> {
  const reached = new Set([focus])
  let frontier = [focus]
  for (let step = 0; step < depth && frontier.length > 0; step++) {
    const next: string[] = []
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) ?? []) {
        if (!reached.has(neighbor)) {
          reached.add(neighbor)
          next.push(neighbor)
        }
      }
    }
    frontier = next
  }
  return reached
}

// The nodes and edges to draw: the notes, the ghosts of unresolved links when they are on, only the neighborhood of the focus
// for a local graph, and no notes without links when orphans are off. The degree counts the links to ghosts as well.
export function buildView(graph: GraphResponse, options: ViewOptions): GraphView {
  let nodes: ViewNode[] = graph.nodes.map(node => ({ ...node, ghost: false }))
  let edges: ViewEdge[] = [...graph.edges]
  if (options.unresolved) {
    const known = new Set(graph.nodes.map(node => node.id))
    for (const target of graph.unresolved) {
      const from = target.from.filter(id => known.has(id))
      if (from.length === 0)
        continue
      const id = ghostId(target.title)
      nodes.push({
        id,
        title: target.title,
        ghost: true,
        degree: 0,
      })
      edges.push(...from.map(source => ({ from: source, to: id })))
    }
  }
  const degrees = new Map<string, number>()
  for (const { from, to } of edges) {
    degrees.set(from, (degrees.get(from) ?? 0) + 1)
    degrees.set(to, (degrees.get(to) ?? 0) + 1)
  }
  nodes = nodes.map(node => ({ ...node, degree: degrees.get(node.id) ?? 0 }))

  let focusMissing = false
  if (options.focus !== undefined) {
    if (nodes.some(node => node.id === options.focus)) {
      const kept = neighborhood(adjacencyOf(edges), options.focus, options.depth)
      nodes = nodes.filter(node => kept.has(node.id))
      edges = edges.filter(edge => kept.has(edge.from) && kept.has(edge.to))
    }
    else {
      focusMissing = true
      nodes = []
      edges = []
    }
  }
  if (!options.orphans)
    nodes = nodes.filter(node => node.degree > 0 || node.id === options.focus)
  return {
    nodes,
    edges,
    adjacency: adjacencyOf(edges),
    focusMissing,
  }
}

function rank(node: ViewNode, query: string): number {
  const title = node.title.toLowerCase()
  if (title === query)
    return 0
  if (title.startsWith(query))
    return 1
  if (title.includes(query))
    return 2
  if (!node.ghost && node.path.toLowerCase().includes(query))
    return 3
  return -1
}

// The nodes whose title or path contains the query, best first: an equal title, then a title that starts with the query,
// then a title that contains it, then a path; more links first within each.
export function searchNodes(nodes: ViewNode[], query: string): ViewNode[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0)
    return []
  return nodes
    .map(node => ({
      node,
      rank: rank(node, needle),
    }))
    .filter(match => match.rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.node.degree - a.node.degree)
    .map(match => match.node)
}

export const colorModes = ['type', 'folder'] as const
export type ColorMode = typeof colorModes[number]

export const UNRESOLVED_KEY = 'unresolved'
export const OTHER_KEY = 'other'
export const NO_FOLDER_KEY = ''

export function topFolder(path: string): string {
  const slash = path.indexOf('/')
  return slash < 0
    ? NO_FOLDER_KEY
    : path.slice(0, slash)
}

// The legend group of a node. A collection's notes are in its folder, so the folder mode also groups by collection.
export function colorKey(node: ViewNode, mode: ColorMode): string {
  if (node.ghost)
    return UNRESOLVED_KEY
  return mode === 'type'
    ? node.type
    : topFolder(node.path)
}

export interface LegendEntry {
  key: string
  label: string
  color: string
  count: number
  collection: boolean
}

export interface Palette {
  types: Record<NoteType, string>
  folders: readonly string[]
  other: string
  ghost: string
}

export interface Legend {
  entries: LegendEntry[]
  colorOf: (node: ViewNode) => string
}

// Type mode gives each note type its own color. Folder mode gives the largest folders the palette colors in order and puts the
// rest in one Other group.
export function legendOf(nodes: ViewNode[], mode: ColorMode, palette: Palette, types: readonly NoteType[]): Legend {
  const counts = new Map<string, number>()
  const collections = new Set<string>()
  for (const node of nodes) {
    const key = colorKey(node, mode)
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (!node.ghost && node.collection !== null)
      collections.add(node.collection)
  }
  const colors = new Map<string, string>([
    [UNRESOLVED_KEY, palette.ghost],
  ])
  const entries: LegendEntry[] = []
  if (mode === 'type') {
    for (const type of types) {
      const count = counts.get(type) ?? 0
      colors.set(type, palette.types[type])
      if (count > 0) {
        entries.push({
          key: type,
          label: type,
          color: palette.types[type],
          count,
          collection: false,
        })
      }
    }
  }
  else {
    const folders = [...counts].filter(([key]) => key !== UNRESOLVED_KEY).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    const named = folders.slice(0, palette.folders.length)
    const rest = folders.slice(palette.folders.length)
    named.forEach(([key, count], index) => {
      const color = palette.folders[index]!
      colors.set(key, color)
      entries.push({
        key,
        label: key === NO_FOLDER_KEY
          ? 'No folder'
          : `${key}/`,
        color,
        count,
        collection: collections.has(key),
      })
    })
    if (rest.length > 0) {
      entries.push({
        key: OTHER_KEY,
        label: 'Other folders',
        color: palette.other,
        count: rest.reduce((sum, [, count]) => sum + count, 0),
        collection: false,
      })
    }
  }
  const ghosts = counts.get(UNRESOLVED_KEY) ?? 0
  if (ghosts > 0) {
    entries.push({
      key: UNRESOLVED_KEY,
      label: 'No such note yet',
      color: palette.ghost,
      count: ghosts,
      collection: false,
    })
  }
  return {
    entries,
    colorOf: node => colors.get(colorKey(node, mode)) ?? palette.other,
  }
}

export interface GraphFilters {
  q?: string
  type?: NoteType
  status?: NoteStatus[]
  folder?: string
  orphans: boolean
  unresolved: boolean
  color: ColorMode
  focus?: string
  depth: number
}
