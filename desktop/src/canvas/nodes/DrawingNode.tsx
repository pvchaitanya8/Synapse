import { memo } from 'react'
import { Handle, Position, type Node, type NodeProps, NodeResizer } from '@xyflow/react'

export interface DrawingPath {
  d: string
  stroke: string
  strokeWidth: number
  opacity?: number
  tool?: 'pen' | 'highlighter'
  points?: number[][]
}

export interface DrawingNodeData extends Record<string, unknown> {
  type: 'drawing'
  paths: DrawingPath[]
  bounds: { width: number; height: number }
  onEditDrawing?: (nodeId: string) => void
}

export const DrawingNode = memo(({ id, data, selected }: NodeProps<Node<DrawingNodeData>>) => {
  return (
    <div className="relative h-full w-full">
      <NodeResizer
        color="var(--accent-blue-bright)"
        isVisible={selected}
        minWidth={80}
        minHeight={60}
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
      <svg
        width={data.bounds.width}
        height={data.bounds.height}
        className="h-full w-full overflow-visible"
        style={{ pointerEvents: 'none' }}
      >
        {data.paths.map((path, index) => (
          <path
            key={`${path.d}-${index}`}
            d={path.d}
            fill={path.stroke}
            stroke={path.stroke}
            strokeWidth={Math.max(1, path.strokeWidth / 4)}
            strokeLinejoin="round"
            strokeLinecap="round"
            opacity={path.opacity ?? 1}
          />
        ))}
      </svg>
      {selected && data.onEditDrawing ? (
        <button
          type="button"
          onClick={() => data.onEditDrawing?.(id)}
          className="absolute left-2 top-2 rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] shadow-[var(--glow-panel)] hover:bg-[var(--bg-surface-3)]"
        >
          Edit
        </button>
      ) : null}
    </div>
  )
})

DrawingNode.displayName = 'DrawingNode'
