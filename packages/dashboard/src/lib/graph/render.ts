import type { Transform } from './geometry'
import type { ViewNode } from './model'
import type { GraphTheme } from './theme'
import { toScreen } from './geometry'

export interface PlacedNode {
  node: ViewNode
  x: number
  y: number
  r: number
  color: string
  pinned: boolean
}

export interface PlacedEdge {
  source: PlacedNode
  target: PlacedNode
}

export interface Scene {
  nodes: readonly PlacedNode[]
  edges: readonly PlacedEdge[]
  transform: Transform
  width: number
  height: number
  active: string | null
  neighbors: ReadonlySet<string>
  matches: ReadonlySet<string>
  focus: string | null
}

export const LABEL_ZOOM = 1.2
const LABEL_MAX = 300
const FADED = 0.12

function visible(scene: Scene, { x, y, r }: PlacedNode): boolean {
  const [sx, sy] = toScreen(scene.transform, x, y)
  const margin = r * scene.transform.k + 80
  return sx > -margin && sy > -margin && sx < scene.width + margin && sy < scene.height + margin
}

function isBright(scene: Scene, id: string): boolean {
  return scene.active === null || id === scene.active || scene.neighbors.has(id)
}

export function labelled(scene: Scene): PlacedNode[] {
  const always = scene.nodes.filter(placed => placed.node.id === scene.active || scene.neighbors.has(placed.node.id) || scene.matches.has(placed.node.id) || placed.node.id === scene.focus)
  if (scene.transform.k < LABEL_ZOOM)
    return always
  const chosen = new Set(always)
  const rest = scene.nodes.filter(placed => !chosen.has(placed) && visible(scene, placed)).sort((a, b) => b.r - a.r).slice(0, Math.max(0, LABEL_MAX - always.length))
  return [
    ...always,
    ...rest,
  ]
}

function drawEdges(ctx: CanvasRenderingContext2D, scene: Scene, theme: GraphTheme): void {
  const { k } = scene.transform
  const highlighted: PlacedEdge[] = []
  ctx.beginPath()
  for (const edge of scene.edges) {
    if (scene.active !== null && (edge.source.node.id === scene.active || edge.target.node.id === scene.active)) {
      highlighted.push(edge)
      continue
    }
    ctx.moveTo(edge.source.x, edge.source.y)
    ctx.lineTo(edge.target.x, edge.target.y)
  }
  ctx.globalAlpha = scene.active === null
    ? 0.45
    : FADED
  ctx.strokeStyle = theme.edge
  ctx.lineWidth = 1 / k
  ctx.stroke()
  if (highlighted.length > 0) {
    ctx.beginPath()
    for (const edge of highlighted) {
      ctx.moveTo(edge.source.x, edge.source.y)
      ctx.lineTo(edge.target.x, edge.target.y)
    }
    ctx.globalAlpha = 1
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 1.6 / k
    ctx.stroke()
  }
}

function drawNodes(ctx: CanvasRenderingContext2D, scene: Scene, theme: GraphTheme): void {
  const { k } = scene.transform
  const groups = new Map<string, { color: string, alpha: number, nodes: PlacedNode[] }>()
  const ghosts: PlacedNode[] = []
  for (const placed of scene.nodes) {
    if (!visible(scene, placed))
      continue
    if (placed.node.ghost) {
      ghosts.push(placed)
      continue
    }
    const alpha = isBright(scene, placed.node.id)
      ? 1
      : FADED
    const key = `${placed.color}|${alpha}`
    const group = groups.get(key) ?? { color: placed.color, alpha, nodes: [] }
    group.nodes.push(placed)
    groups.set(key, group)
  }
  for (const { color, alpha, nodes } of groups.values()) {
    ctx.beginPath()
    for (const { x, y, r } of nodes) {
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, Math.PI * 2)
    }
    ctx.globalAlpha = alpha
    ctx.fillStyle = color
    ctx.fill()
  }
  if (ghosts.length > 0) {
    ctx.setLineDash([3 / k, 2 / k])
    ctx.lineWidth = 1.4 / k
    for (const placed of ghosts) {
      ctx.globalAlpha = isBright(scene, placed.node.id)
        ? 1
        : FADED
      ctx.beginPath()
      ctx.arc(placed.x, placed.y, placed.r, 0, Math.PI * 2)
      ctx.fillStyle = theme.background
      ctx.fill()
      ctx.strokeStyle = placed.color
      ctx.stroke()
    }
    ctx.setLineDash([])
  }
  ctx.globalAlpha = 1
  ctx.fillStyle = theme.background
  for (const placed of scene.nodes) {
    if (placed.pinned && !placed.node.ghost) {
      ctx.beginPath()
      ctx.arc(placed.x, placed.y, Math.min(placed.r * 0.4, 3 / k), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.strokeStyle = theme.accent
  for (const placed of scene.nodes) {
    const ring = placed.node.id === scene.focus || placed.node.id === scene.active || scene.matches.has(placed.node.id)
    if (!ring)
      continue
    ctx.lineWidth = (placed.node.id === scene.active
      ? 2.5
      : 1.8) / k
    ctx.beginPath()
    ctx.arc(placed.x, placed.y, placed.r + 3 / k, 0, Math.PI * 2)
    ctx.stroke()
  }
}

function drawLabels(ctx: CanvasRenderingContext2D, scene: Scene, theme: GraphTheme): void {
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.lineJoin = 'round'
  for (const placed of labelled(scene)) {
    const strong = placed.node.id === scene.active || placed.node.id === scene.focus
    const [sx, sy] = toScreen(scene.transform, placed.x, placed.y)
    const text = placed.node.title.length > 48
      ? `${placed.node.title.slice(0, 47)}…`
      : placed.node.title
    ctx.font = `${strong ? 600 : 400} ${strong ? 13 : 12}px ${theme.font}`
    ctx.globalAlpha = isBright(scene, placed.node.id)
      ? 1
      : 0.35
    const y = sy + placed.r * scene.transform.k + 4
    ctx.strokeStyle = theme.background
    ctx.lineWidth = 3
    ctx.strokeText(text, sx, y)
    ctx.fillStyle = strong || scene.matches.has(placed.node.id)
      ? theme.text
      : theme.muted
    ctx.fillText(text, sx, y)
  }
  ctx.globalAlpha = 1
}

export function drawGraph(ctx: CanvasRenderingContext2D, scene: Scene, theme: GraphTheme, pixelRatio: number): void {
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  ctx.clearRect(0, 0, scene.width, scene.height)
  const { x, y, k } = scene.transform
  ctx.setTransform(pixelRatio * k, 0, 0, pixelRatio * k, pixelRatio * x, pixelRatio * y)
  drawEdges(ctx, scene, theme)
  drawNodes(ctx, scene, theme)
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  drawLabels(ctx, scene, theme)
}
