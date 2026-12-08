import { memo } from 'react'
import { Handle, Position, type Node, type NodeProps, NodeResizer } from '@xyflow/react'
import type { CanvasNode } from '../../types/workspace'
import type { ImageNodePayload } from './imageTypes'

export interface ImageNodeData extends Record<string, unknown> {
  node: CanvasNode
  image: ImageNodePayload
  onCaptionBlur: (nodeId: string, caption: string) => void
}

export const ImageNode = memo(({ data, selected }: NodeProps<Node<ImageNodeData>>) => {
  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] shadow-sm">
      <NodeResizer
        color="var(--accent-blue-bright)"
        isVisible={selected}
        minWidth={140}
        minHeight={110}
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
      <div className="min-h-0 flex-1 bg-[var(--bg-surface-1)]">
        <img
          src={data.image.src}
          alt={data.image.alt}
          className="h-full w-full object-contain"
          draggable={false}
        />
      </div>
      <input
        key={`${data.node.id}:${data.node.content}`}
        defaultValue={data.node.content || data.image.fileName}
        onBlur={(event) => data.onCaptionBlur(data.node.id, event.currentTarget.value)}
        className="border-t border-[var(--border-subtle)] bg-transparent px-2 py-1 text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-blue-bright)]"
        aria-label="Image caption"
      />
    </div>
  )
})

ImageNode.displayName = 'ImageNode'
