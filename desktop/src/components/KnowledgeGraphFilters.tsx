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
}

export default function KnowledgeGraphFilters({
  filters,
  onToggleEntityType,
  onToggleEdgeType,
  onReset,
  onClose,
}: KnowledgeGraphFiltersProps) {
  return (
    <div
      className="absolute bottom-0 right-0 top-0 z-[102] w-[280px] border-l border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-4 shadow-xl"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Graph Filters</h3>
        <button
          className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
          onClick={onReset}
        >
          Reset
        </button>
      </div>

      <div className="mb-6 flex flex-col gap-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Entity Types</div>
        {GRAPH_ENTITY_OPTIONS.map((option) => (
          <label key={option.value} className="flex items-center gap-2 text-sm text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={filters.entityTypes[option.value]}
              onChange={() => onToggleEntityType(option.value)}
              className="rounded border-[var(--border-input)] bg-[var(--bg-surface-2)] focus:ring-[var(--accent-blue-bright)]"
            />
            {option.label}
          </label>
        ))}
      </div>

      <div className="mb-6 flex flex-col gap-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Relationship Types</div>
        {GRAPH_EDGE_OPTIONS.map((option) => (
          <label key={option.value} className="flex items-center gap-2 text-sm text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={filters.edgeTypes[option.value]}
              onChange={() => onToggleEdgeType(option.value)}
              className="rounded border-[var(--border-input)] bg-[var(--bg-surface-2)] focus:ring-[var(--accent-blue-bright)]"
            />
            {option.label}
          </label>
        ))}
      </div>

      <button
        className="w-full rounded-[var(--radius-sm)] bg-[var(--accent-blue-bright)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90"
        onClick={onClose}
      >
        Apply
      </button>
    </div>
  )
}
