export type GraphViewport = { x: number; y: number; width: number; height: number }

export function graphNeedsExpansion(nodes: readonly { x?: number; y?: number }[], viewport: GraphViewport): boolean {
  const inset = 32
  return nodes.some(node => Number.isFinite(node.x) && Number.isFinite(node.y) && (
    node.x! < viewport.x + inset || node.x! > viewport.x + viewport.width - inset
    || node.y! < viewport.y + inset || node.y! > viewport.y + viewport.height - inset
  ))
}

// Grow the camera while layout settles; never zoom in and out on every force tick.
export function expandGraphViewport(current: GraphViewport, fit: GraphViewport): GraphViewport {
  const left = Math.min(current.x, fit.x), top = Math.min(current.y, fit.y)
  const right = Math.max(current.x + current.width, fit.x + fit.width)
  const bottom = Math.max(current.y + current.height, fit.y + fit.height)
  const aspect = fit.width / fit.height
  const width = Math.max(right - left, (bottom - top) * aspect)
  return { x: (left + right - width) / 2, y: (top + bottom - width / aspect) / 2, width, height: width / aspect }
}

export function zoomGraphViewport(current: GraphViewport, size: { width: number; height: number }, factor: number, anchor: { x: number; y: number }, graphWidth: number): GraphViewport {
  if (![size.width, size.height, factor, current.width, current.height].every(value => Number.isFinite(value) && value > 0)
    || ![anchor.x, anchor.y, current.x, current.y, graphWidth].every(Number.isFinite)) return current
  const maximum = Math.max(size.width * 4, graphWidth * 4, current.width)
  const width = Math.min(Math.max(current.width * factor, size.width * .35), maximum)
  const height = width * size.height / size.width
  return { x: current.x + (current.width - width) * anchor.x, y: current.y + (current.height - height) * anchor.y, width, height }
}

export function fitGraphViewport(
  nodes: readonly { x?: number; y?: number }[],
  viewportWidth: number,
  viewportHeight: number,
): GraphViewport | null {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) return null
  let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity
  for (const node of nodes) {
    if (node.x === undefined || node.y === undefined || !Number.isFinite(node.x) || !Number.isFinite(node.y)) continue
    left = Math.min(left, node.x); right = Math.max(right, node.x)
    top = Math.min(top, node.y); bottom = Math.max(bottom, node.y)
  }
  if (!Number.isFinite(left)) return null
  const padding = Math.max(96, Math.max(right - left, bottom - top) * .08)
  const aspect = viewportWidth / viewportHeight
  const width = Math.max(right - left + padding * 2, (bottom - top + padding * 2) * aspect)
  const height = width / aspect
  return { x: (left + right - width) / 2, y: (top + bottom - height) / 2, width, height }
}
