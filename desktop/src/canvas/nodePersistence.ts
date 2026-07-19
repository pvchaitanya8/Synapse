import type { CanvasNode } from '../types/workspace'

export type CanvasGeometryPatch = Partial<
  Pick<CanvasNode, 'position_x' | 'position_y' | 'width' | 'height'>
>

const POSITION_EPSILON = 0.01
const DIMENSION_EPSILON = 0.5

export function changedCanvasGeometry(
  node: CanvasNode,
  patch: CanvasGeometryPatch,
): CanvasGeometryPatch {
  const changed: CanvasGeometryPatch = {}

  if (
    patch.position_x !== undefined
    && Math.abs(patch.position_x - node.position_x) >= POSITION_EPSILON
  ) {
    changed.position_x = patch.position_x
  }
  if (
    patch.position_y !== undefined
    && Math.abs(patch.position_y - node.position_y) >= POSITION_EPSILON
  ) {
    changed.position_y = patch.position_y
  }
  if (patch.width !== undefined && Math.abs(patch.width - node.width) >= DIMENSION_EPSILON) {
    changed.width = patch.width
  }
  if (patch.height !== undefined && Math.abs(patch.height - node.height) >= DIMENSION_EPSILON) {
    changed.height = patch.height
  }

  return changed
}

export function hasCanvasGeometryChanges(patch: CanvasGeometryPatch): boolean {
  return Object.keys(patch).length > 0
}
