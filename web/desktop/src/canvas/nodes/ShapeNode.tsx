import { memo } from 'react'
import { Handle, Position, type Node, type NodeProps, NodeResizer } from '@xyflow/react'
import type { CanvasNode } from '../../types/workspace'
import { getShapeKind, type ShapeKind } from './shapeTypes'

export interface ShapeNodeData extends Record<string, unknown> {
  node: CanvasNode
  shapeKind: ShapeKind
  onContentBlur: (nodeId: string, nextContent: string) => void
}

function renderShape(kind: ShapeKind, width: number, height: number) {
  const stroke = 'var(--accent-blue-bright)'
  const fill = 'color-mix(in srgb, var(--accent-blue-bright) 14%, transparent)'
  const mutedFill = 'color-mix(in srgb, var(--bg-surface-3) 72%, transparent)'
  const safeWidth = Math.max(width, 1)
  const safeHeight = Math.max(height, 1)

  if (kind === 'ellipse') {
    return (
      <ellipse
        cx={safeWidth / 2}
        cy={safeHeight / 2}
        rx={Math.max(safeWidth / 2 - 8, 1)}
        ry={Math.max(safeHeight / 2 - 8, 1)}
        fill={fill}
        stroke={stroke}
        strokeWidth={2}
      />
    )
  }

  if (kind === 'diamond') {
    const points = `${safeWidth / 2},8 ${safeWidth - 8},${safeHeight / 2} ${safeWidth / 2},${safeHeight - 8} 8,${safeHeight / 2}`
    return <polygon points={points} fill={fill} stroke={stroke} strokeWidth={2} />
  }

  if (kind === 'arrow') {
    return (
      <g fill="none" stroke={stroke} strokeLinecap="round" strokeLinejoin="round" strokeWidth={3}>
        <line x1={12} y1={safeHeight / 2} x2={safeWidth - 24} y2={safeHeight / 2} />
        <polyline points={`${safeWidth - 36},${safeHeight / 2 - 14} ${safeWidth - 16},${safeHeight / 2} ${safeWidth - 36},${safeHeight / 2 + 14}`} />
      </g>
    )
  }

  if (kind === 'line') {
    return (
      <line
        x1={12}
        y1={safeHeight / 2}
        x2={safeWidth - 12}
        y2={safeHeight / 2}
        stroke={stroke}
        strokeLinecap="round"
        strokeWidth={3}
      />
    )
  }

  return (
    <rect
      x={6}
      y={6}
      width={Math.max(safeWidth - 12, 1)}
      height={Math.max(safeHeight - 12, 1)}
      rx={8}
      fill={kind === 'rectangle' ? fill : mutedFill}
      stroke={stroke}
      strokeWidth={2}
    />
  )
}

export const ShapeNode = memo(({ data, selected }: NodeProps<Node<ShapeNodeData>>) => {
  const shapeKind = data.shapeKind || getShapeKind(data.node)
  const isLinear = shapeKind === 'arrow' || shapeKind === 'line'

  return (
    <div className="relative h-full w-full">
      <NodeResizer
        color="var(--accent-blue-bright)"
        isVisible={selected}
        minWidth={80}
        minHeight={isLinear ? 32 : 60}
      />
      <Handle
        type="target"
        position={Position.Top}
        className="!h-2 !w-2 !border-2 !border-[var(--bg-surface-1)] !bg-[var(--accent-blue-bright)]"
      />
      <Handle
        type="source"
        position={Position.Bottom}
        className="!h-2 !w-2 !border-2 !border-[var(--bg-surface-1)] !bg-[var(--accent-blue-bright)]"
      />
      <svg className="h-full w-full overflow-visible" style={{ pointerEvents: 'none' }}>
        {renderShape(shapeKind, data.node.width, data.node.height)}
      </svg>
      {!isLinear ? (
        <textarea
          key={`${data.node.id}:${data.node.content}`}
          defaultValue={data.node.content}
          onBlur={(event) => data.onContentBlur(data.node.id, event.currentTarget.value)}
          className="absolute inset-[12%] resize-none border border-transparent bg-transparent text-center text-sm font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-blue-bright)]"
        />
      ) : null}
    </div>
  )
})

ShapeNode.displayName = 'ShapeNode'
