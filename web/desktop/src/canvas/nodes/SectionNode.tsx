import { memo, useCallback, useMemo, useState, type FocusEvent } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import type { CanvasNode } from '../../types/workspace'
import { parseSectionNodeProperties } from './sectionTypes'

export type SectionNodeData = {
  node: CanvasNode
  onContentBlur: (node: CanvasNode, content: string, properties?: Record<string, unknown>) => void
}

function readProperties(properties: string | null): Record<string, unknown> {
  if (!properties) return {}
  try {
    const parsed: unknown = JSON.parse(properties)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export const SectionNode = memo(({ data, selected }: NodeProps & { data: SectionNodeData }) => {
  const rawProperties = useMemo(() => readProperties(data.node.properties), [data.node.properties])
  const section = useMemo(() => parseSectionNodeProperties(rawProperties), [rawProperties])
  const initialTitle = section.title ?? data.node.content ?? 'Section'
  const [title, setTitle] = useState(initialTitle)

  const commitTitle = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      const nextTitle = event.currentTarget.value.trim() || 'Section'
      setTitle(nextTitle)
      data.onContentBlur(data.node, nextTitle, {
        ...rawProperties,
        title: nextTitle,
      })
    },
    [data, rawProperties],
  )

  return (
    <div
      className={`canvas-section-node${selected ? ' is-selected' : ''}`}
      style={{ width: data.node.width, height: data.node.height }}
    >
      <NodeResizer
        color="var(--color-primary)"
        isVisible={selected}
        minWidth={220}
        minHeight={160}
        handleClassName="canvas-node-resizer-handle"
        lineClassName="canvas-node-resizer-line"
      />
      <input
        className="canvas-section-title nodrag"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={commitTitle}
        aria-label="Section title"
      />
      <div className="canvas-section-count">
        {section.childIds?.length ?? 0} items
      </div>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
    </div>
  )
})

SectionNode.displayName = 'SectionNode'
