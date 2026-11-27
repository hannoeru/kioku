import type { Simulation, SimulationLinkDatum, SimulationNodeDatum } from 'd3-force'
import type { PlacedEdge, PlacedNode } from './render'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force'

export type LayoutNode = PlacedNode & SimulationNodeDatum
type LayoutLink = SimulationLinkDatum<LayoutNode> & PlacedEdge & { source: LayoutNode, target: LayoutNode }

export interface Layout {
  nodes: LayoutNode[]
  edges: PlacedEdge[]
  byId: Map<string, LayoutNode>
  simulation: Simulation<LayoutNode, LayoutLink>
}

// A stopped force simulation: the caller runs tick() from its own animation frame, so that it can pause and settle at will.
// Nodes keep the position (and pin) of the node with the same id in the previous layout.
export function createLayout(nodes: PlacedNode[], edges: { from: string, to: string }[], previous?: Layout): Layout {
  const byId = new Map<string, LayoutNode>()
  const laid = nodes.map((placed) => {
    const before = previous?.byId.get(placed.node.id)
    const node: LayoutNode = before
      ? {
          ...placed,
          x: before.x,
          y: before.y,
          fx: before.fx,
          fy: before.fy,
          pinned: before.pinned,
        }
      : { ...placed }
    byId.set(placed.node.id, node)
    return node
  })
  const links = edges.map(({ from, to }) => ({
    source: byId.get(from)!,
    target: byId.get(to)!,
  }))
  const simulation = forceSimulation<LayoutNode, LayoutLink>(laid)
    .stop()
    .alphaDecay(laid.length > 2000
      ? 0.04
      : 0.0228)
    .force('link', forceLink<LayoutNode, LayoutLink>(links).distance(link => 36 + link.source.r + link.target.r))
    .force('charge', forceManyBody<LayoutNode>().strength(-110).distanceMax(600).theta(0.9))
    .force('collide', forceCollide<LayoutNode>(node => node.r + 6))
    .force('x', forceX<LayoutNode>(0).strength(0.05))
    .force('y', forceY<LayoutNode>(0).strength(0.05))
  if (previous && laid.every(node => previous.byId.has(node.node.id)))
    simulation.alpha(0.3)
  return {
    nodes: laid,
    edges: links,
    byId,
    simulation,
  }
}

export function settled(layout: Layout): boolean {
  return layout.simulation.alpha() < layout.simulation.alphaMin()
}
