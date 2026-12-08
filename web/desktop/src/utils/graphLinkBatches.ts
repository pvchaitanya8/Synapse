import { pointNearPolyline } from '../canvas/inkCoordinates'
import { graphCoordinate } from './graphGeometry'

type LinkNode = { x?: number; y?: number }
export type BatchableLink = {
  id: string; sourceKey: string; targetKey: string; edgeType: string
  source: string | number | LinkNode; target: string | number | LinkNode
}
export type GraphLinkBatch<T extends BatchableLink> = {
  key: string; focused: boolean; muted: boolean; suggested: boolean; links: T[]
}
export type PaintedGraphLink<T extends BatchableLink> = {
  link: T; focused: boolean; muted: boolean; suggested: boolean; x1: number; y1: number; x2: number; y2: number
}

export function groupGraphLinks<T extends BatchableLink>(links: readonly T[], focusedNodes: ReadonlySet<string>, hasFocus: boolean): GraphLinkBatch<T>[] {
  const batches = new Map<string, GraphLinkBatch<T>>()
  for (const link of links) {
    const focused = hasFocus && (focusedNodes.has(link.sourceKey) || focusedNodes.has(link.targetKey))
    const muted = hasFocus && !focused
    const suggested = link.edgeType === 'semantic_similarity'
    const key = `${focused ? 'focused' : muted ? 'muted' : 'normal'}:${suggested ? 'suggested' : 'explicit'}`
    let batch = batches.get(key)
    if (!batch) { batch = { key, focused, muted, suggested, links: [] }; batches.set(key, batch) }
    batch.links.push(link)
  }
  // Draw highlighted relationships last, above their dimmed context.
  return [...batches.values()].sort((a, b) => Number(a.focused) - Number(b.focused))
}

function positioned(node: string | number | LinkNode): node is { x: number; y: number } {
  return typeof node === 'object' && Number.isFinite(node.x) && Number.isFinite(node.y)
}

export function paintGraphLinkBatches<T extends BatchableLink>(batches: readonly GraphLinkBatch<T>[], elements: ReadonlyMap<string, SVGPathElement>): PaintedGraphLink<T>[] {
  return snapshotGraphLinks(batches, (batch, segments) => {
    const path = elements.get(batch.key)
    if (!path) return false
    const geometry = segments.map(segment => `M${segment.x1} ${segment.y1}L${segment.x2} ${segment.y2}`).join('')
    if (path.getAttribute('d') !== geometry) path.setAttribute('d', geometry)
    return true
  })
}

export function snapshotGraphLinks<T extends BatchableLink>(batches: readonly GraphLinkBatch<T>[], paint?: (batch: GraphLinkBatch<T>, segments: PaintedGraphLink<T>[]) => boolean): PaintedGraphLink<T>[] {
  const painted: PaintedGraphLink<T>[] = []
  for (const batch of batches) {
    const segments: PaintedGraphLink<T>[] = []
    for (const link of batch.links) {
      if (!positioned(link.source) || !positioned(link.target)) continue
      const x1 = graphCoordinate(link.source.x), y1 = graphCoordinate(link.source.y)
      const x2 = graphCoordinate(link.target.x), y2 = graphCoordinate(link.target.y)
      segments.push({ link, focused: batch.focused, muted: batch.muted, suggested: batch.suggested, x1, y1, x2, y2 })
    }
    if (!paint || paint(batch, segments)) painted.push(...segments)
  }
  return painted
}

export function hitGraphLink<T extends BatchableLink>(links: readonly PaintedGraphLink<T>[], x: number, y: number, radius: number): T | null {
  if (![x, y, radius].every(Number.isFinite) || radius <= 0) return null
  let contextual: T | null = null
  for (let index = links.length - 1; index >= 0; index--) {
    const segment = links[index]
    if (!pointNearPolyline([[segment.x1, segment.y1], [segment.x2, segment.y2]], [x, y], radius)) continue
    if (!segment.muted) return segment.link
    contextual ??= segment.link
  }
  return contextual
}
