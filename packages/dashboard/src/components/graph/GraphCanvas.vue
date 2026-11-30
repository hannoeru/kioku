<script setup lang="ts">
import type { Transform } from '../../lib/graph/geometry'
import type { GraphView, ViewNode } from '../../lib/graph/model'
import type { Layout, LayoutNode } from '../../lib/graph/simulation'
import type { GraphTheme } from '../../lib/graph/theme'
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { centerOn, fitTransform, hitTest, identity, nodeRadius, toWorld, zoomAt } from '../../lib/graph/geometry'
import { drawGraph } from '../../lib/graph/render'
import { createLayout, settled } from '../../lib/graph/simulation'

const props = defineProps<{
  view: GraphView
  theme: GraphTheme
  colorOf: (node: ViewNode) => string
  matches: ReadonlySet<string>
  focus: string | null
  selected: string | null
  label: string
}>()
const emit = defineEmits<{ open: [id: string], pinned: [count: number] }>()

const wrapper = useTemplateRef<HTMLDivElement>('wrapper')
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
const hovered = shallowRef<LayoutNode | null>(null)
const arranging = shallowRef(false)
const grabbing = shallowRef(false)

let ctx: CanvasRenderingContext2D | null = null
let layout: Layout | undefined
let transform: Transform = identity
let width = 0
let height = 0
let ratio = 1
let frame = 0
let dirty = true
let autoFit = true
let reduced = false
let dragging = false
const cleanups: (() => void)[] = []

type Gesture
  = | { kind: 'pan', lastX: number, lastY: number }
    | { kind: 'drag', node: LayoutNode, startX: number, startY: number, moved: boolean }
    | { kind: 'pinch', distance: number }
const pointers = new Map<number, { x: number, y: number }>()
let gesture: Gesture | null = null

const hoverCard = computed(() => {
  const node = hovered.value?.node
  if (!node)
    return null
  return {
    title: node.title,
    lang: node.ghost ? undefined : node.lang ?? undefined,
    path: node.ghost ? 'No such note yet' : node.path,
    detail: `${node.ghost ? 'Unresolved link' : node.type}, ${node.degree} ${node.degree === 1 ? 'link' : 'links'}`,
  }
})

function draw(): void {
  if (!ctx || !layout)
    return
  const active = hovered.value?.node.id ?? props.selected
  drawGraph(ctx, {
    nodes: layout.nodes,
    edges: layout.edges,
    transform,
    width,
    height,
    active,
    neighbors: (active && props.view.adjacency.get(active)) || new Set(),
    matches: props.matches,
    focus: props.focus,
  }, props.theme, ratio)
}

function step(): void {
  frame = 0
  if (!layout || document.hidden)
    return
  const running = !settled(layout)
  if (running && !(reduced && dragging)) {
    if (reduced) {
      const start = performance.now()
      while (!settled(layout) && performance.now() - start < 12)
        layout.simulation.tick()
    }
    else {
      layout.simulation.tick()
    }
    dirty = true
  }
  const done = settled(layout)
  arranging.value = reduced && !done && !dragging
  if (autoFit && (!reduced || done)) {
    transform = fitTransform(layout.nodes, width, height)
    dirty = true
  }
  if (dirty && !arranging.value) {
    draw()
    dirty = false
  }
  if (!settled(layout))
    schedule()
}

function schedule(): void {
  if (frame === 0 && !document.hidden)
    frame = requestAnimationFrame(step)
}

function redraw(): void {
  dirty = true
  schedule()
}

function rebuild(): void {
  const nodes = props.view.nodes.map(node => ({ node, x: Number.NaN, y: Number.NaN, r: nodeRadius(node.degree), color: props.colorOf(node), pinned: false }))
  layout?.simulation.stop()
  layout = createLayout(nodes, props.view.edges, layout)
  hovered.value = null
  autoFit = true
  emit('pinned', layout.nodes.filter(node => node.pinned).length)
  redraw()
}

function recolor(): void {
  for (const node of layout?.nodes ?? [])
    node.color = props.colorOf(node.node)
  redraw()
}

watch(() => props.view, rebuild)
watch(() => props.colorOf, recolor)
watch(() => [props.theme, props.matches, props.focus, props.selected], redraw)

function resize(): void {
  const element = wrapper.value
  const target = canvas.value
  if (!element || !target)
    return
  width = element.clientWidth
  height = element.clientHeight
  ratio = window.devicePixelRatio || 1
  target.width = Math.round(width * ratio)
  target.height = Math.round(height * ratio)
  redraw()
}

function localPoint(event: { clientX: number, clientY: number }): [number, number] {
  const rect = canvas.value!.getBoundingClientRect()
  return [event.clientX - rect.left, event.clientY - rect.top]
}

function nodeAt(x: number, y: number): LayoutNode | null {
  if (!layout)
    return null
  const [worldX, worldY] = toWorld(transform, x, y)
  const index = hitTest(layout.nodes, worldX, worldY, 4 / transform.k)
  return index < 0 ? null : layout.nodes[index]!
}

function setHovered(node: LayoutNode | null): void {
  if (node !== hovered.value) {
    hovered.value = node
    redraw()
  }
}

function pinchDistance(): number {
  const [a, b] = [...pointers.values()]
  return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
}

function endDrag(): void {
  if (gesture?.kind !== 'drag' || !layout)
    return
  dragging = false
  layout.simulation.alphaTarget(0)
  emit('pinned', layout.nodes.filter(node => node.pinned).length)
}

function onPointerDown(event: PointerEvent): void {
  const [x, y] = localPoint(event)
  canvas.value!.setPointerCapture?.(event.pointerId)
  pointers.set(event.pointerId, { x, y })
  if (pointers.size === 2) {
    endDrag()
    gesture = { kind: 'pinch', distance: pinchDistance() }
    return
  }
  const node = nodeAt(x, y)
  gesture = node
    ? { kind: 'drag', node, startX: x, startY: y, moved: false }
    : { kind: 'pan', lastX: x, lastY: y }
  grabbing.value = !node
}

function onPointerMove(event: PointerEvent): void {
  const [x, y] = localPoint(event)
  if (!pointers.has(event.pointerId)) {
    setHovered(nodeAt(x, y))
    return
  }
  pointers.set(event.pointerId, { x, y })
  if (gesture?.kind === 'pinch') {
    const distance = pinchDistance()
    const [a, b] = [...pointers.values()]
    if (gesture.distance > 0 && a && b) {
      transform = zoomAt(transform, (a.x + b.x) / 2, (a.y + b.y) / 2, distance / gesture.distance)
      autoFit = false
      redraw()
    }
    gesture.distance = distance
  }
  else if (gesture?.kind === 'pan') {
    transform = { ...transform, x: transform.x + x - gesture.lastX, y: transform.y + y - gesture.lastY }
    gesture.lastX = x
    gesture.lastY = y
    autoFit = false
    redraw()
  }
  else if (gesture?.kind === 'drag' && layout) {
    if (!gesture.moved && Math.hypot(x - gesture.startX, y - gesture.startY) > 3) {
      gesture.moved = true
      dragging = true
      autoFit = false
      if (!reduced)
        layout.simulation.alphaTarget(0.3).alpha(Math.max(layout.simulation.alpha(), 0.3))
    }
    if (gesture.moved) {
      const [worldX, worldY] = toWorld(transform, x, y)
      const node = gesture.node
      node.fx = worldX
      node.fy = worldY
      node.pinned = true
      if (reduced) {
        node.x = worldX
        node.y = worldY
      }
      setHovered(node)
      redraw()
    }
  }
}

function onPointerUp(event: PointerEvent): void {
  pointers.delete(event.pointerId)
  grabbing.value = false
  if (gesture?.kind === 'drag') {
    if (gesture.moved)
      endDrag()
    else if (!gesture.node.node.ghost)
      emit('open', gesture.node.node.id)
  }
  const [rest] = [...pointers.values()]
  gesture = rest ? { kind: 'pan', lastX: rest.x, lastY: rest.y } : null
}

function onWheel(event: WheelEvent): void {
  event.preventDefault()
  const [x, y] = localPoint(event)
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
  transform = zoomAt(transform, x, y, Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0015)))
  autoFit = false
  redraw()
}

function zoomBy(factor: number): void {
  transform = zoomAt(transform, width / 2, height / 2, factor)
  autoFit = false
  redraw()
}

function fit(): void {
  autoFit = true
  redraw()
}

function center(id: string): void {
  const node = layout?.byId.get(id)
  if (!node)
    return
  transform = centerOn(transform, node.x, node.y, width, height)
  autoFit = false
  redraw()
}

function releasePins(): void {
  if (!layout)
    return
  for (const node of layout.nodes) {
    node.fx = null
    node.fy = null
    node.pinned = false
  }
  layout.simulation.alpha(Math.max(layout.simulation.alpha(), 0.3))
  emit('pinned', 0)
  redraw()
}

defineExpose({ zoomIn: () => zoomBy(1.4), zoomOut: () => zoomBy(1 / 1.4), fit, center, releasePins })

onMounted(() => {
  ctx = canvas.value!.getContext('2d')
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  reduced = motion.matches
  const onMotion = (event: MediaQueryListEvent) => {
    reduced = event.matches
    redraw()
  }
  motion.addEventListener('change', onMotion)
  cleanups.push(() => motion.removeEventListener('change', onMotion))
  canvas.value!.addEventListener('wheel', onWheel, { passive: false })
  cleanups.push(() => canvas.value?.removeEventListener('wheel', onWheel))
  const observer = new ResizeObserver(resize)
  observer.observe(wrapper.value!)
  cleanups.push(() => observer.disconnect())
  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    else {
      redraw()
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility))
  resize()
  rebuild()
})

onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  frame = 0
  layout?.simulation.stop()
  layout = undefined
  for (const cleanup of cleanups)
    cleanup()
})
</script>

<template>
  <div ref="wrapper" class="relative size-full overflow-hidden">
    <canvas
      ref="canvas"
      role="img"
      :aria-label="props.label"
      class="absolute inset-0 size-full touch-none select-none"
      :class="grabbing ? 'cursor-grabbing' : hovered ? 'cursor-pointer' : 'cursor-grab'"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @pointerleave="setHovered(null)"
    />
    <p v-if="arranging" class="absolute inset-0 grid place-items-center text-sm text-muted" role="status">
      Arranging the graph…
    </p>
    <div
      v-if="hoverCard"
      class="pointer-events-none absolute start-3 bottom-3 max-w-[min(28rem,calc(100%-5rem))] rounded-sm border border-default bg-default/90 px-3 py-2 shadow-sm backdrop-blur"
      aria-hidden="true"
    >
      <p class="truncate font-serif text-base text-highlighted" :lang="hoverCard.lang">
        {{ hoverCard.title }}
      </p>
      <p class="truncate text-xs text-muted">
        {{ hoverCard.path }}
      </p>
      <p class="text-xs text-muted">
        {{ hoverCard.detail }}
      </p>
    </div>
  </div>
</template>
