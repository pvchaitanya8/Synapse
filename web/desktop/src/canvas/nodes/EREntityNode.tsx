import { memo, useMemo, useState } from 'react'
import { Handle, NodeResizer, Position, type NodeProps } from '@xyflow/react'
import type { CanvasNode } from '../../types/workspace'
import { Database, KeyRound, Link2, Plus, Trash2 } from '../../components/ui/icons'
import { DEFAULT_ER_ENTITY, parseEREntity, type ERAttribute, type EREntity, type ERKeyKind } from './erTypes'

export type EREntityNodeData = {
  node: CanvasNode
  onEntityChange: (nodeId: string, entity: EREntity) => void
}

function readProperties(value: string | null): Record<string, unknown> {
  if (!value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

const keyOrder: ERKeyKind[] = ['none', 'primary', 'foreign']

type EREntityEditorProps = NodeProps & {
  data: EREntityNodeData
  initialEntity: EREntity
}

function EREntityEditor({ data, selected, initialEntity }: EREntityEditorProps) {
  const [entity, setEntity] = useState(initialEntity)

  const commit = (next: EREntity) => {
    setEntity(next)
    data.onEntityChange(data.node.id, next)
  }

  const patchAttribute = (id: string, patch: Partial<ERAttribute>, persist = true) => {
    const next = { ...entity, attributes: entity.attributes.map((attribute) => attribute.id === id ? { ...attribute, ...patch } : attribute) }
    if (persist) commit(next)
    else setEntity(next)
  }

  return (
    <section className={`canvas-er-node${selected ? ' is-selected' : ''}`} aria-label={`${entity.name} entity`}>
      <NodeResizer
        isVisible={selected}
        minWidth={300}
        minHeight={150}
        handleClassName="canvas-node-resizer-handle"
        lineClassName="canvas-node-resizer-line"
      />
      <header className="canvas-er-header">
        <Database aria-hidden="true" size={15} />
        <input
          className="canvas-er-name nodrag"
          aria-label="Entity name"
          value={entity.name}
          onChange={(event) => setEntity({ ...entity, name: event.target.value })}
          onBlur={() => commit({ ...entity, name: entity.name.trim() || DEFAULT_ER_ENTITY.name })}
        />
      </header>
      <div className="canvas-er-attributes">
        {entity.attributes.map((attribute) => (
          <div className="canvas-er-attribute" key={attribute.id}>
            <button
              className={`canvas-er-key nodrag ${attribute.key}`}
              type="button"
              title={`Key: ${attribute.key}`}
              aria-label={`Change ${attribute.name || 'attribute'} key type`}
              onClick={() => patchAttribute(attribute.id, { key: keyOrder[(keyOrder.indexOf(attribute.key) + 1) % keyOrder.length] })}
            >
              {attribute.key === 'primary' ? <KeyRound size={13} /> : attribute.key === 'foreign' ? <Link2 size={13} /> : <span aria-hidden="true">-</span>}
            </button>
            <input
              className="canvas-er-field nodrag"
              aria-label="Attribute name"
              value={attribute.name}
              placeholder="field"
              onChange={(event) => patchAttribute(attribute.id, { name: event.target.value }, false)}
              onBlur={() => commit(entity)}
            />
            <input
              className="canvas-er-type nodrag"
              aria-label={`${attribute.name || 'Attribute'} type`}
              value={attribute.dataType}
              placeholder="type"
              onChange={(event) => patchAttribute(attribute.id, { dataType: event.target.value }, false)}
              onBlur={() => commit(entity)}
            />
            <label className="canvas-er-nullable nodrag" title="Nullable">
              <input
                type="checkbox"
                checked={attribute.nullable}
                onChange={(event) => patchAttribute(attribute.id, { nullable: event.target.checked })}
              />
              <span>Null</span>
            </label>
            <button
              className="canvas-er-remove nodrag"
              type="button"
              aria-label={`Remove ${attribute.name || 'attribute'}`}
              disabled={entity.attributes.length === 1}
              onClick={() => commit({ ...entity, attributes: entity.attributes.filter((candidate) => candidate.id !== attribute.id) })}
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="canvas-er-add nodrag"
        type="button"
        onClick={() => commit({
          ...entity,
          attributes: [...entity.attributes, { id: crypto.randomUUID(), name: '', dataType: 'text', key: 'none', nullable: true }],
        })}
      >
        <Plus size={13} />
        Add attribute
      </button>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" position={Position.Right} />
    </section>
  )
}

export const EREntityNode = memo((props: NodeProps & { data: EREntityNodeData }) => {
  const { data } = props
  const parsed = useMemo(() => parseEREntity(readProperties(data.node.properties)), [data.node.properties])
  return <EREntityEditor key={data.node.properties ?? 'empty'} {...props} initialEntity={parsed} />
})

EREntityNode.displayName = 'EREntityNode'
