import { memo } from 'react'
import { Handle, Position, type Node, type NodeProps, NodeResizer } from '@xyflow/react'
import type { CanvasNode, Page } from '../../types/workspace'

export interface PageReferenceNodeData extends Record<string, unknown> {
  node: CanvasNode
  page: Page | null
  pageId: string
  onOpenPage: (pageId: string) => void
  onLabelBlur: (nodeId: string, label: string) => void
}

export const PageReferenceNode = memo(({ data, selected }: NodeProps<Node<PageReferenceNodeData>>) => {
  const title = data.page?.title ?? 'Missing page'
  const label = data.node.content || title

  return (
    <div className="relative flex h-full w-full flex-col justify-between rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] p-3 shadow-sm">
      <NodeResizer
        color="var(--accent-blue-bright)"
        isVisible={selected}
        minWidth={160}
        minHeight={96}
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
      <div className="space-y-1">
        <p className="text-[0.65rem] font-semibold uppercase tracking-normal text-[var(--text-muted)]">Page Reference</p>
        <input
          key={`${data.node.id}:${data.node.content}`}
          defaultValue={label}
          onBlur={(event) => data.onLabelBlur(data.node.id, event.currentTarget.value)}
          className="w-full border border-transparent bg-transparent text-sm font-semibold text-[var(--text-primary)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-blue-bright)]"
          aria-label="Page reference label"
        />
        <p className="line-clamp-1 text-xs text-[var(--text-secondary)]">{title}</p>
      </div>
      <button
        type="button"
        onClick={() => data.onOpenPage(data.pageId)}
        className="mt-2 self-start rounded-[var(--radius-pill)] border border-[var(--border-panel)] px-2 py-1 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)]"
      >
        Open
      </button>
    </div>
  )
})

PageReferenceNode.displayName = 'PageReferenceNode'
