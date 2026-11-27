export interface Transform {
  x: number
  y: number
  k: number
}

export interface Circle {
  x: number
  y: number
  r: number
}

export const ZOOM_MIN = 0.05
export const ZOOM_MAX = 8
const FIT_ZOOM_MAX = 2
export const identity: Transform = { x: 0, y: 0, k: 1 }

export function nodeRadius(degree: number): number {
  return Math.min(4 + Math.sqrt(degree) * 2.2, 26)
}

export function toWorld(transform: Transform, screenX: number, screenY: number): [number, number] {
  return [(screenX - transform.x) / transform.k, (screenY - transform.y) / transform.k]
}

export function toScreen(transform: Transform, worldX: number, worldY: number): [number, number] {
  return [worldX * transform.k + transform.x, worldY * transform.k + transform.y]
}

export function zoomAt(transform: Transform, screenX: number, screenY: number, factor: number): Transform {
  const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, transform.k * factor))
  const [worldX, worldY] = toWorld(transform, screenX, screenY)
  return { k, x: screenX - worldX * k, y: screenY - worldY * k }
}

export function fitTransform(circles: Iterable<Circle>, width: number, height: number, padding = 48): Transform {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const { x, y, r } of circles) {
    minX = Math.min(minX, x - r)
    minY = Math.min(minY, y - r)
    maxX = Math.max(maxX, x + r)
    maxY = Math.max(maxY, y + r)
  }
  if (minX === Infinity || width <= 0 || height <= 0)
    return { x: width / 2, y: height / 2, k: 1 }
  const spanX = Math.max(maxX - minX, 1)
  const spanY = Math.max(maxY - minY, 1)
  const k = Math.min(FIT_ZOOM_MAX, Math.max(ZOOM_MIN, Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY)))
  return {
    k,
    x: width / 2 - ((minX + maxX) / 2) * k,
    y: height / 2 - ((minY + maxY) / 2) * k,
  }
}

export function centerOn(transform: Transform, worldX: number, worldY: number, width: number, height: number, minZoom = 1.5): Transform {
  const k = Math.max(transform.k, minZoom)
  return { k, x: width / 2 - worldX * k, y: height / 2 - worldY * k }
}

export function hitTest(circles: readonly Circle[], worldX: number, worldY: number, slop = 0): number {
  let found = -1
  let best = Infinity
  for (let index = 0; index < circles.length; index++) {
    const { x, y, r } = circles[index]!
    const distance = Math.hypot(x - worldX, y - worldY)
    if (distance <= r + slop && distance < best) {
      best = distance
      found = index
    }
  }
  return found
}
