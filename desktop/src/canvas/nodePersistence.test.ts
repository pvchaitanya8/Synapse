import { describe, expect, it } from 'vitest'

import type { CanvasNode } from '../types/workspace'
import { changedCanvasGeometry, hasCanvasGeometryChanges } from './nodePersistence'

const node: CanvasNode = {
  id: 'node-1',
  canvas_id: 'canvas-1',
  node_type: 'text',
  content: 'Example',
  content_hash: '',
  position_x: 120,
  position_y: 80,
  width: 320,
  height: 180,
  color: null,
  properties: null,
  hlc_timestamp: '0000000000000:000000:test',
  is_deleted: false,
  created_at: '2026-07-19T00:00:00Z',
  updated_at: '2026-07-19T00:00:00Z',
}

describe('changedCanvasGeometry', () => {
  it('ignores repeated layout measurements and floating-point noise', () => {
    const patch = changedCanvasGeometry(node, {
      position_x: 120.001,
      position_y: 79.999,
      width: 320.2,
      height: 179.8,
    })

    expect(patch).toEqual({})
    expect(hasCanvasGeometryChanges(patch)).toBe(false)
  })

  it('keeps meaningful user movement and resize changes', () => {
    const patch = changedCanvasGeometry(node, {
      position_x: 140,
      width: 400,
    })

    expect(patch).toEqual({ position_x: 140, width: 400 })
    expect(hasCanvasGeometryChanges(patch)).toBe(true)
  })
})
