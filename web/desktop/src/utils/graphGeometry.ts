import { placeGraphLabels, type GraphLabelCircle, type GraphLabelRect, type GraphLabelSide, type GraphMeasuredLabel } from './graphLabels'

type PositionedNode = { id: string; x?: number; y?: number }
type PositionedLink = { id: string; source: string | number | PositionedNode; target: string | number | PositionedNode }

function positioned(node: string | number | PositionedNode): node is PositionedNode & { x: number; y: number } {
  return typeof node === 'object' && Number.isFinite(node.x) && Number.isFinite(node.y)
}

// Hundredth-world-unit precision stays subpixel at the maximum supported zoom.
// Keep full simulation precision; only compact the transient SVG representation.
export function graphCoordinate(value: number): number { return Math.round(value * 100) / 100 }

const labelMetrics = new WeakMap<SVGTextElement, { text: string; width: number; top: number; bottom: number }>()
const labelSides = new WeakMap<SVGTextElement, GraphLabelSide>()

export function invalidateGraphLabelMetrics(labels: ReadonlyMap<string, SVGTextElement>) {
  labels.forEach(label => labelMetrics.delete(label))
}

export function paintGraphLabels(labels: ReadonlyMap<string, SVGTextElement>, scale: number, nodes: readonly GraphLabelCircle[] = [], viewport?: GraphLabelRect) {
  if (!labels.size || !Number.isFinite(scale) || scale <= 0) return
  const size = `${graphCoordinate(12 / scale)}px`, outline = `${graphCoordinate(4 / scale)}px`
  const measured: GraphMeasuredLabel[] = [], positions = new Map(nodes.map(node => [node.id, node]))
  for (const [id, label] of labels) {
    if (label.style.fontSize !== size) label.style.fontSize = size
    if (label.style.strokeWidth !== outline) label.style.strokeWidth = outline
    const node = positions.get(id)
    const radius = node?.radius ?? Number(label.parentElement?.querySelector('circle')?.getAttribute('r') ?? 0)
    const offset = String(graphCoordinate(radius + 6 / scale))
    if (!node) { attribute(label, 'x', offset); continue }
    let metrics = labelMetrics.get(label)
    if (!metrics || metrics.text !== label.textContent) {
      if (typeof label.getBBox !== 'function') continue
      let box: ReturnType<SVGTextElement['getBBox']>
      try { box = label.getBBox() } catch { continue }
      const baseline = Number(label.getAttribute('y') ?? 0)
      if (![box.width, box.height, box.y, baseline].every(Number.isFinite) || box.width <= 0 || box.height <= 0) continue
      metrics = { text: label.textContent ?? '', width: box.width * scale, top: (box.y - baseline) * scale, bottom: (box.y + box.height - baseline) * scale }
      labelMetrics.set(label, metrics)
    }
    measured.push({ id, x: node.x * scale, y: node.y * scale, radius: (node.radius + 1.5) * scale,
      width: metrics.width, top: metrics.top, bottom: metrics.bottom,
      priority: label.parentElement?.matches(':focus, :hover') ? 2 : label.parentElement?.hasAttribute('data-selected') ? 1 : 0,
      previous: labelSides.get(label) })
  }
  const placements = placeGraphLabels(measured, nodes.map(node => ({ ...node, x: node.x * scale, y: node.y * scale, radius: node.radius * scale + 1.5 * scale })), viewport ? {
    x: viewport.x * scale + 8, y: viewport.y * scale + 8, width: viewport.width * scale - 16, height: viewport.height * scale - 16,
  } : undefined)
  for (const [id, placement] of placements) {
    const label = labels.get(id)!
    attribute(label, 'x', String(graphCoordinate(placement.x / scale)))
    attribute(label, 'y', String(graphCoordinate(placement.y / scale)))
    attribute(label, 'text-anchor', placement.anchor)
    attribute(label, 'data-label-side', placement.side)
    labelSides.set(label, placement.side)
  }
}

function attribute(element: SVGElement, name: string, value: string) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}

export function paintGraphViewport(element: SVGSVGElement | null, viewport: { x: number; y: number; width: number; height: number }) {
  if (element) attribute(element, 'viewBox', `${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`)
}

// React owns graph semantics; the layout loop owns only these transient SVG attributes.
export function paintGraphGeometry(
  nodes: readonly PositionedNode[],
  links: readonly PositionedLink[],
  nodeElements: ReadonlyMap<string, SVGGElement>,
  linkElements: ReadonlyMap<string, SVGLineElement>,
  nodeScreenScale?: number,
) {
  // Dense Canvas maps retain precise drawing; SVG hit regions need only quarter-pixel motion.
  const coordinate = (value: number) => graphCoordinate(nodeScreenScale && Number.isFinite(nodeScreenScale) && nodeScreenScale > 0
    ? Math.round(value * nodeScreenScale * 4) / (nodeScreenScale * 4) : value)
  for (const node of nodes) {
    const element = nodeElements.get(node.id)
    if (element && positioned(node)) attribute(element, 'transform', `translate(${coordinate(node.x)} ${coordinate(node.y)})`)
  }
  for (const link of links) {
    const element = linkElements.get(link.id)
    if (!element || !positioned(link.source) || !positioned(link.target)) continue
    attribute(element, 'x1', String(graphCoordinate(link.source.x)))
    attribute(element, 'y1', String(graphCoordinate(link.source.y)))
    attribute(element, 'x2', String(graphCoordinate(link.target.x)))
    attribute(element, 'y2', String(graphCoordinate(link.target.y)))
  }
}
