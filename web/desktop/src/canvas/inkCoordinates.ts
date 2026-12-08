export type InkViewport = { x: number; y: number; zoom: number }

export function screenToInk(x: number, y: number, viewport: InkViewport): [number, number] {
  return [(x - viewport.x) / viewport.zoom, (y - viewport.y) / viewport.zoom]
}

export function resolveInkColor(value: string, element: Element): string {
  const token = /^var\((--[\w-]+)\)$/.exec(value.trim())
  if (!token) return value
  return getComputedStyle(element).getPropertyValue(token[1]).trim() || getComputedStyle(element).color
}

export function pointNearPolyline(points: number[][], point: number[], radius: number): boolean {
  for (let index = 0; index < points.length; index++) {
    const start = points[index]
    const end = points[index + 1] ?? start
    const dx = end[0] - start[0], dy = end[1] - start[1]
    const length = dx * dx + dy * dy
    const t = length ? Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length)) : 0
    if (Math.hypot(point[0] - start[0] - t * dx, point[1] - start[1] - t * dy) <= radius) return true
  }
  return false
}
