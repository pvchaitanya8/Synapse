import type { BatchableLink, PaintedGraphLink } from './graphLinkBatches'
import type { GraphViewport } from './graphViewport'

export type GraphCanvasNode = { x: number; y: number; radius: number; fill: string; muted: boolean }

export function paintGraphCanvas<T extends BatchableLink>(canvas: HTMLCanvasElement, links: readonly PaintedGraphLink<T>[], viewport: GraphViewport, size: { width: number; height: number }, stroke: string, pixelRatio: number, nodes: readonly GraphCanvasNode[] = [], background = stroke): boolean {
  const context = canvas.getContext('2d')
  if (!context || ![viewport.x, viewport.y].every(Number.isFinite) || ![size.width, size.height, viewport.width, viewport.height, pixelRatio].every(value => Number.isFinite(value) && value > 0)) return false
  const width = Math.max(1, Math.round(size.width * pixelRatio)), height = Math.max(1, Math.round(size.height * pixelRatio))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  context.setTransform(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, width, height)
  // Match SVG's default centered, aspect-preserving viewBox transform.
  const scale = Math.min(size.width / viewport.width, size.height / viewport.height)
  context.setTransform(pixelRatio * scale, 0, 0, pixelRatio * scale,
    pixelRatio * ((size.width - viewport.width * scale) / 2 - viewport.x * scale),
    pixelRatio * ((size.height - viewport.height * scale) / 2 - viewport.y * scale))
  context.strokeStyle = stroke
  let state = ''
  for (const link of links) {
    const next = `${link.focused}:${link.muted}:${link.suggested}`
    if (state !== next) {
      if (state) context.stroke()
      context.beginPath()
      context.globalAlpha = link.muted ? .06 : link.focused ? .85 : .55
      context.lineWidth = link.focused ? 2 : 1.5
      context.setLineDash(link.suggested ? [5, 5] : [])
      state = next
    }
    context.moveTo(link.x1, link.y1)
    context.lineTo(link.x2, link.y2)
  }
  if (state) context.stroke()
  const groups = new Map<string, GraphCanvasNode[]>()
  for (const node of nodes) {
    if (![node.x, node.y, node.radius].every(Number.isFinite) || node.radius <= 0) continue
    const key = `${node.fill}:${node.muted}`
    const group = groups.get(key)
    if (group) group.push(node); else groups.set(key, [node])
  }
  context.setLineDash([])
  context.strokeStyle = background
  context.lineWidth = 3
  for (const group of groups.values()) {
    context.globalAlpha = group[0].muted ? .12 : 1
    context.fillStyle = group[0].fill
    context.beginPath()
    for (const node of group) {
      context.moveTo(node.x + node.radius, node.y)
      context.arc(node.x, node.y, node.radius, 0, Math.PI * 2)
    }
    context.fill()
    context.stroke()
  }
  context.globalAlpha = 1
  context.setLineDash([])
  return true
}
