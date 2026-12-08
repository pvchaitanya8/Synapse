export type GraphLabelSide = 'right' | 'left' | 'above' | 'below' | 'upper-right' | 'upper-left' | 'lower-right' | 'lower-left'
export type GraphLabelRect = { x: number; y: number; width: number; height: number }
export type GraphLabelCircle = { id: string; x: number; y: number; radius: number }
export type GraphMeasuredLabel = GraphLabelCircle & { width: number; top: number; bottom: number; priority: number; previous?: GraphLabelSide }
export type GraphLabelPlacement = { side: GraphLabelSide; x: number; y: number; anchor: 'start' | 'middle' | 'end'; bounds: GraphLabelRect }

const sides: GraphLabelSide[] = ['right', 'left', 'above', 'below', 'upper-right', 'upper-left', 'lower-right', 'lower-left']
const gap = 6, halo = 2

function overlap(a: GraphLabelRect, b: GraphLabelRect): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
}

function nodeOverlap(rect: GraphLabelRect, node: GraphLabelCircle): number {
  const x = Math.max(rect.x, Math.min(node.x, rect.x + rect.width))
  const y = Math.max(rect.y, Math.min(node.y, rect.y + rect.height))
  if ((node.x - x) ** 2 + (node.y - y) ** 2 >= node.radius ** 2) return 0
  return overlap(rect, { x: node.x - node.radius, y: node.y - node.radius, width: node.radius * 2, height: node.radius * 2 })
}

function candidate(label: GraphMeasuredLabel, side: GraphLabelSide): GraphLabelPlacement {
  const left = side === 'left' || side.endsWith('-left')
  const right = side === 'right' || side.endsWith('-right')
  const above = side === 'above' || side.startsWith('upper-')
  const below = side === 'below' || side.startsWith('lower-')
  const x = left ? -label.radius - gap : right ? label.radius + gap : 0
  const y = above ? -label.radius - gap - label.bottom : below ? label.radius + gap - label.top : 0
  const anchor = left ? 'end' : right ? 'start' : 'middle'
  return { side, x, y, anchor, bounds: {
    x: label.x + x - (left ? label.width : right ? 0 : label.width / 2) - halo,
    y: label.y + y + label.top - halo,
    width: label.width + halo * 2, height: label.bottom - label.top + halo * 2,
  } }
}

function validCircle(node: GraphLabelCircle): boolean {
  return [node.x, node.y, node.radius].every(Number.isFinite) && node.radius > 0
}

// Screen-space geometry keeps readable type and clearance stable at every zoom.
// Crowded maps keep every requested label; choose least overlap rather than hide data.
export function placeGraphLabels(labels: readonly GraphMeasuredLabel[], nodes: readonly GraphLabelCircle[], viewport?: GraphLabelRect): Map<string, GraphLabelPlacement> {
  const result = new Map<string, GraphLabelPlacement>(), occupied: GraphLabelRect[] = []
  const circles = nodes.filter(validCircle)
  const bounds = viewport && [viewport.x, viewport.y, viewport.width, viewport.height].every(Number.isFinite)
    && viewport.width > 0 && viewport.height > 0 ? viewport : undefined
  const ordered = labels.filter(label => validCircle(label) && [label.width, label.top, label.bottom, label.priority].every(Number.isFinite)
    && label.width > 0 && label.bottom > label.top).slice().sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
  for (const label of ordered) {
    const options = label.previous ? [label.previous, ...sides.filter(side => side !== label.previous)] : sides
    let best: GraphLabelPlacement | undefined, bestScore = Infinity
    for (const side of options) {
      const placement = candidate(label, side), rect = placement.bounds
      const outside = bounds ? Math.max(0, rect.width * rect.height - overlap(rect, bounds)) : 0
      const score = outside * 4 + occupied.reduce((total, other) => total + overlap(rect, other), 0)
        + circles.reduce((total, node) => total + nodeOverlap(rect, node), 0)
      if (score < bestScore) { best = placement; bestScore = score }
      if (score === 0) break
    }
    if (best) { result.set(label.id, best); occupied.push(best.bounds) }
  }
  return result
}
