import type { CanvasNode } from '../../types/workspace'

export type ShapeKind = 'rectangle' | 'ellipse' | 'diamond' | 'arrow' | 'line'

export function getShapeKind(node: CanvasNode): ShapeKind {
  if (!node.properties) return 'rectangle'
  try {
    const parsed = JSON.parse(node.properties) as { kind?: string }
    if (
      parsed.kind === 'rectangle' ||
      parsed.kind === 'ellipse' ||
      parsed.kind === 'diamond' ||
      parsed.kind === 'arrow' ||
      parsed.kind === 'line'
    ) {
      return parsed.kind
    }
  } catch {
    return 'rectangle'
  }
  return 'rectangle'
}
