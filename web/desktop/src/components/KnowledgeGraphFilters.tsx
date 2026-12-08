import * as Dialog from '@radix-ui/react-dialog'
import { Button } from './ui/Button'
import { X } from './ui/icons'
import { useOverlayIsolation } from './ui/overlayIsolation'
import {
  GRAPH_EDGE_OPTIONS,
  GRAPH_ENTITY_OPTIONS,
  type GraphEdgeType,
  type GraphEntityType,
  type GraphFilterState,
} from './KnowledgeGraphFiltersData'

type KnowledgeGraphFiltersProps = {
  filters: GraphFilterState
  onToggleEntityType: (entityType: GraphEntityType) => void
  onToggleEdgeType: (edgeType: GraphEdgeType) => void
  onReset: () => void
  onClose: () => void
  restoreFocus: () => void
  layer?: 'sheet' | 'command'
  includeCanvases?: boolean
}

export default function KnowledgeGraphFilters({
  filters,
  onToggleEntityType,
  onToggleEdgeType,
  onReset,
  onClose,
  restoreFocus,
  layer = 'sheet',
  includeCanvases = false,
}: KnowledgeGraphFiltersProps) {
  const { attach, attachBackdrop, release } = useOverlayIsolation()
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay ref={attachBackdrop} className="graph-filter-backdrop" data-layer={layer}
        onPointerDown={event => { if (event.target === event.currentTarget && event.button === 0 && !event.ctrlKey) onClose() }} />
      <Dialog.Content ref={attach} className="graph-filter-panel" data-layer={layer} aria-modal="true"
        onCloseAutoFocus={event => { event.preventDefault(); release(); restoreFocus() }}>
      <div className="graph-filter-heading">
        <div><span>Display</span><Dialog.Title asChild><h2>Graph filters</h2></Dialog.Title></div>
        <Button variant="ghost" className="graph-filter-close" aria-label="Close graph filters" onClick={onClose}
          style={{ width: 'var(--touch-control-size)', height: 'var(--touch-control-size)', padding: 0 }}><X size={18} aria-hidden="true" /></Button>
      </div>

      <div className="graph-filter-reset">
        <Dialog.Description asChild><p>Choose which entities and relationships are visible.</p></Dialog.Description>
        <Button
          variant="ghost"
          className="graph-filter-reset-action"
          style={{ height: 'var(--touch-control-size)' }}
          onClick={onReset}
        >
          Reset
        </Button>
      </div>

      <fieldset className="graph-filter-group">
        <legend>Entity types</legend>
        {GRAPH_ENTITY_OPTIONS.filter(option => includeCanvases || option.value !== 'canvas').map((option) => (
          <label key={option.value}>
            <input
              type="checkbox"
              checked={filters.entityTypes[option.value]}
              onChange={() => onToggleEntityType(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="graph-filter-group">
        <legend>Relationship types</legend>
        {GRAPH_EDGE_OPTIONS.map((option) => (
          <label key={option.value}>
            <input
              type="checkbox"
              checked={filters.edgeTypes[option.value]}
              onChange={() => onToggleEdgeType(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>

      <Button
        className="graph-filter-apply"
        onClick={onClose}
      >
        Apply
      </Button>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
