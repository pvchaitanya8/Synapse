import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import {
  forceCenter,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import ConfirmDialog from './ConfirmDialog'
import KnowledgeGraphFilters from './KnowledgeGraphFilters'
import {
  DEFAULT_GRAPH_FILTERS,
  GRAPH_EDGE_OPTIONS,
  GRAPH_ENTITY_OPTIONS,
  edgeLabel,
  entityLabel,
  type GraphEdgeType,
  type GraphEntityType,
  type GraphFilterState,
} from './KnowledgeGraphFiltersData'

type KnowledgeGraphPanelProps = {
  entityType: GraphEntityType
  entityId: string
  vaultId: string
}

type EntityOption = {
  id: string
  name: string
  type: GraphEntityType
}

interface GraphNode extends SimulationNodeDatum {
  id: string
  entityId: string
  name: string
  type: GraphEntityType
  degree: number
}

type GraphEdge = SimulationLinkDatum<GraphNode> & {
  id: string
  edgeType: GraphEdgeType
  sourceKey: string
  targetKey: string
}

type PendingEdgeDelete = {
  edgeId: string
  targetName: string
}

const SUPPORTED_ENTITY_TYPES = new Set<GraphEntityType>(GRAPH_ENTITY_OPTIONS.map((option) => option.value))
const SUPPORTED_EDGE_TYPES = new Set<GraphEdgeType>(GRAPH_EDGE_OPTIONS.map((option) => option.value))

function createDefaultFilters(): GraphFilterState {
  return {
    entityTypes: { ...DEFAULT_GRAPH_FILTERS.entityTypes },
    edgeTypes: { ...DEFAULT_GRAPH_FILTERS.edgeTypes },
  }
}

function isGraphEntityType(value: string): value is GraphEntityType {
  return SUPPORTED_ENTITY_TYPES.has(value as GraphEntityType)
}

function isGraphEdgeType(value: string): value is GraphEdgeType {
  return SUPPORTED_EDGE_TYPES.has(value as GraphEdgeType)
}

function nodeKey(type: GraphEntityType, id: string): string {
  return `${type}:${id}`
}

function nodeFill(type: GraphEntityType): string {
  if (type === 'quest') return 'var(--accent-purple)'
  if (type === 'calendar_event') return 'var(--accent-cyan)'
  if (type === 'q_card') return 'var(--accent-orange)'
  return 'var(--accent-blue-bright)'
}

function searchMatches(node: GraphNode, query: string): boolean {
  if (!query) return true
  const normalizedQuery = query.toLocaleLowerCase()
  return node.name.toLocaleLowerCase().includes(normalizedQuery) || entityLabel(node.type).toLocaleLowerCase().includes(normalizedQuery)
}

export default function KnowledgeGraphPanel({ entityType, entityId, vaultId }: KnowledgeGraphPanelProps) {
  const pages = useWorkspaceStore((state) => state.pages)
  const quests = useQuestStore((state) => state.quests)
  const events = useCalendarStore((state) => state.events)
  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const graphEdges = useTagStore((state) => state.graphEdges)
  const loadEdgesByEntity = useTagStore((state) => state.loadEdgesByEntity)
  const loadEdgesByVault = useTagStore((state) => state.loadEdgesByVault)
  const createEdge = useTagStore((state) => state.createEdge)
  const deleteEdge = useTagStore((state) => state.deleteEdge)

  const [selectedTargetType, setSelectedTargetType] = useState<GraphEntityType>('page')
  const [targetEntityId, setTargetEntityId] = useState('')
  const [selectedEdgeType, setSelectedEdgeType] = useState<GraphEdgeType>('related_to')
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [isCreatingConnection, setIsCreatingConnection] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const deferredSearchQuery = useDeferredValue(searchQuery.trim())
  const [isFilterOpen, setIsFilterOpen] = useState(false)
  const [filters, setFilters] = useState<GraphFilterState>(() => createDefaultFilters())
  const [isTimelineMode, setIsTimelineMode] = useState(false)
  const [timelineValue, setTimelineValue] = useState(100)
  const [simNodes, setSimNodes] = useState<GraphNode[]>([])
  const [simLinks, setSimLinks] = useState<GraphEdge[]>([])
  const containerRef = useRef<HTMLDivElement>(null)
  const simulationRef = useRef<Simulation<GraphNode, SimulationLinkDatum<GraphNode>> | null>(null)
  const animationFrameRef = useRef<number | null>(null)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [viewBox, setViewBox] = useState('0 0 800 600')
  const [hoveredNode, setHoveredNode] = useState<string | null>(null)
  const [tooltip, setTooltip] = useState<{ text: string; x: number; y: number } | null>(null)
  const [pendingEdgeDelete, setPendingEdgeDelete] = useState<PendingEdgeDelete | null>(null)
  const [isDeletingEdge, setIsDeletingEdge] = useState(false)

  useEffect(() => {
    if (!vaultId) return
    void loadEdgesByVault(vaultId)
  }, [loadEdgesByVault, vaultId])

  useEffect(() => {
    if (!entityId) return
    void loadEdgesByEntity(entityType, entityId)
  }, [loadEdgesByEntity, entityType, entityId])

  useEffect(() => {
    if (!vaultId || captures.some((capture) => capture.vault_id === vaultId)) return
    void loadCaptures().catch(() => undefined)
  }, [captures, loadCaptures, vaultId])

  const entityOptions = useMemo(() => {
    const pageOptions: EntityOption[] = pages
      .filter((page) => page.vault_id === vaultId && !page.is_deleted)
      .map((page) => ({ id: page.id, name: page.title, type: 'page' }))
    const questOptions: EntityOption[] = quests
      .filter((quest) => quest.vault_id === vaultId && !quest.is_deleted)
      .map((quest) => ({ id: quest.id, name: quest.title, type: 'quest' }))
    const eventOptions: EntityOption[] = events
      .filter((event) => event.vault_id === vaultId && !event.is_deleted)
      .map((event) => ({ id: event.id, name: event.title, type: 'calendar_event' }))
    const qCardOptions: EntityOption[] = captures
      .filter((capture) => capture.vault_id === vaultId && !capture.is_deleted)
      .map((capture) => ({ id: capture.id, name: capture.title || 'Untitled Q Card', type: 'q_card' }))

    return [...pageOptions, ...questOptions, ...eventOptions, ...qCardOptions]
  }, [captures, events, pages, quests, vaultId])

  const entityNameMap = useMemo(() => {
    const names = new Map<string, string>()
    entityOptions.forEach((option) => {
      names.set(nodeKey(option.type, option.id), option.name)
    })
    return names
  }, [entityOptions])

  const targetOptions = useMemo(
    () => entityOptions.filter((option) => option.type === selectedTargetType && !(option.type === entityType && option.id === entityId)),
    [entityId, entityOptions, entityType, selectedTargetType],
  )

  const resolvedTargetEntityId = targetOptions.some((option) => option.id === targetEntityId)
    ? targetEntityId
    : (targetOptions[0]?.id ?? '')

  const supportedGraphEdges = useMemo(
    () =>
      graphEdges.filter(
        (edge) =>
          edge.vault_id === vaultId &&
          !edge.is_deleted &&
          isGraphEntityType(edge.source_entity_type) &&
          isGraphEntityType(edge.target_entity_type) &&
          isGraphEdgeType(edge.edge_type),
      ),
    [graphEdges, vaultId],
  )

  const timelineBounds = useMemo(() => {
    const timestamps = supportedGraphEdges
      .map((edge) => new Date(edge.created_at).getTime())
      .filter((value) => Number.isFinite(value))
    if (timestamps.length === 0) return null
    return {
      min: Math.min(...timestamps),
      max: Math.max(...timestamps),
    }
  }, [supportedGraphEdges])

  const replayTimestamp = useMemo(() => {
    if (!timelineBounds) return null
    if (timelineBounds.min === timelineBounds.max) return timelineBounds.max
    return timelineBounds.min + ((timelineBounds.max - timelineBounds.min) * timelineValue) / 100
  }, [timelineBounds, timelineValue])

  const replayLabel = useMemo(() => {
    if (!replayTimestamp) return 'No graph history yet'
    return new Date(replayTimestamp).toLocaleString()
  }, [replayTimestamp])

  const relevantEdges = useMemo(
    () =>
      supportedGraphEdges.filter(
        (edge) =>
          (edge.source_entity_type === entityType && edge.source_entity_id === entityId) ||
          (edge.target_entity_type === entityType && edge.target_entity_id === entityId),
      ),
    [entityId, entityType, supportedGraphEdges],
  )

  const resolveEntityName = useCallback(
    (type: GraphEntityType, id: string): string => entityNameMap.get(nodeKey(type, id)) ?? `Unknown ${entityLabel(type)}`,
    [entityNameMap],
  )

  const visibleEdges = useMemo(
    () =>
      supportedGraphEdges.filter(
        (edge) =>
          filters.entityTypes[edge.source_entity_type as GraphEntityType] &&
          filters.entityTypes[edge.target_entity_type as GraphEntityType] &&
          filters.edgeTypes[edge.edge_type as GraphEdgeType] &&
          (!isTimelineMode || !replayTimestamp || new Date(edge.created_at).getTime() <= replayTimestamp),
      ),
    [filters, isTimelineMode, replayTimestamp, supportedGraphEdges],
  )

  const activeNodes = useMemo(() => {
    const nodesByKey = new Map<string, GraphNode>()
    const degreeByKey = new Map<string, number>()

    visibleEdges.forEach((edge) => {
      const sourceType = edge.source_entity_type as GraphEntityType
      const targetType = edge.target_entity_type as GraphEntityType
      const sourceKey = nodeKey(sourceType, edge.source_entity_id)
      const targetKey = nodeKey(targetType, edge.target_entity_id)
      degreeByKey.set(sourceKey, (degreeByKey.get(sourceKey) ?? 0) + 1)
      degreeByKey.set(targetKey, (degreeByKey.get(targetKey) ?? 0) + 1)
    })

    entityOptions.forEach((option) => {
      if (!filters.entityTypes[option.type]) return
      nodesByKey.set(nodeKey(option.type, option.id), {
        id: nodeKey(option.type, option.id),
        entityId: option.id,
        name: option.name,
        type: option.type,
        degree: degreeByKey.get(nodeKey(option.type, option.id)) ?? 0,
      })
    })

    visibleEdges.forEach((edge) => {
      const endpoints: { type: GraphEntityType; id: string }[] = [
        { type: edge.source_entity_type as GraphEntityType, id: edge.source_entity_id },
        { type: edge.target_entity_type as GraphEntityType, id: edge.target_entity_id },
      ]
      endpoints.forEach((endpoint) => {
        const key = nodeKey(endpoint.type, endpoint.id)
        if (nodesByKey.has(key)) return
        nodesByKey.set(key, {
          id: key,
          entityId: endpoint.id,
          name: resolveEntityName(endpoint.type, endpoint.id),
          type: endpoint.type,
          degree: degreeByKey.get(key) ?? 0,
        })
      })
    })

    return Array.from(nodesByKey.values())
  }, [entityOptions, filters.entityTypes, resolveEntityName, visibleEdges])

  const activeLinks = useMemo(() => {
    const nodeIds = new Set(activeNodes.map((node) => node.id))
    return visibleEdges
      .map((edge) => {
        const sourceKey = nodeKey(edge.source_entity_type as GraphEntityType, edge.source_entity_id)
        const targetKey = nodeKey(edge.target_entity_type as GraphEntityType, edge.target_entity_id)
        if (!nodeIds.has(sourceKey) || !nodeIds.has(targetKey)) return null
        const link: GraphEdge = {
          id: edge.id,
          source: sourceKey,
          target: targetKey,
          sourceKey,
          targetKey,
          edgeType: edge.edge_type as GraphEdgeType,
        }
        return link
      })
      .filter((link): link is GraphEdge => link !== null)
  }, [activeNodes, visibleEdges])

  const handleAddConnection = async () => {
    if (!entityId || !resolvedTargetEntityId) return
    setConnectionError(null)
    setIsCreatingConnection(true)
    try {
      await createEdge(vaultId, entityType, entityId, selectedTargetType, resolvedTargetEntityId, selectedEdgeType)
      setTargetEntityId('')
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'Could not create graph connection.')
    } finally {
      setIsCreatingConnection(false)
    }
  }

  const confirmEdgeDelete = async () => {
    if (!pendingEdgeDelete) return
    setIsDeletingEdge(true)
    try {
      await deleteEdge(pendingEdgeDelete.edgeId, entityType, entityId)
      setPendingEdgeDelete(null)
    } finally {
      setIsDeletingEdge(false)
    }
  }

  const toggleEntityType = (type: GraphEntityType) => {
    setFilters((current) => ({
      ...current,
      entityTypes: { ...current.entityTypes, [type]: !current.entityTypes[type] },
    }))
  }

  const toggleEdgeType = (type: GraphEdgeType) => {
    setFilters((current) => ({
      ...current,
      edgeTypes: { ...current.edgeTypes, [type]: !current.edgeTypes[type] },
    }))
  }

  useEffect(() => {
    if (!isFullscreen) return

    const updateDimensions = () => {
      if (!containerRef.current) return
      const { width, height } = containerRef.current.getBoundingClientRect()
      setDimensions({ width, height })
      setViewBox(`0 0 ${width} ${height}`)
    }

    const timer = window.setTimeout(updateDimensions, 0)
    window.addEventListener('resize', updateDimensions)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', updateDimensions)
    }
  }, [isFullscreen])

  useEffect(() => {
    if (!isFullscreen || dimensions.width === 0 || dimensions.height === 0) return

    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current)
      animationFrameRef.current = null
    }

    const nodes = activeNodes.map((node) => ({ ...node }))
    const links: GraphEdge[] = activeLinks.map((link) => ({
      id: link.id,
      source: link.sourceKey,
      target: link.targetKey,
      sourceKey: link.sourceKey,
      targetKey: link.targetKey,
      edgeType: link.edgeType,
    }))

    setSimNodes(nodes)
    setSimLinks(links)

    const sim = forceSimulation<GraphNode>(nodes)
      .force(
        'link',
        forceLink<GraphNode, SimulationLinkDatum<GraphNode>>(links)
          .id((node) => node.id)
          .distance(96),
      )
      .force('charge', forceManyBody().strength(-220))
      .force('center', forceCenter(dimensions.width / 2, dimensions.height / 2))
      .alphaDecay(0.06)
      .on('tick', () => {
        if (animationFrameRef.current !== null) return
        animationFrameRef.current = window.requestAnimationFrame(() => {
          animationFrameRef.current = null
          setSimNodes([...sim.nodes()])
          setSimLinks([...links])
        })
      })

    simulationRef.current = sim

    return () => {
      sim.stop()
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }
    }
  }, [activeLinks, activeNodes, dimensions.height, dimensions.width, isFullscreen])

  if (isFullscreen) {
    return (
      <div className="fixed inset-0 z-[100] bg-[var(--bg-base)]">
        <div className="absolute left-4 top-4 z-[101] flex flex-col gap-2">
          <div className="mb-2 text-sm font-mono text-[var(--text-muted)]">KG / Knowledge Graph</div>
          <div className="flex gap-2">
            <button
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] transition-colors hover:bg-[var(--bg-surface-3)]"
              onClick={() => document.getElementById('kg-search-input')?.focus()}
              aria-label="Focus graph search"
              title="Search"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
            <button
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] transition-colors hover:bg-[var(--bg-surface-3)]"
              onClick={() => {
                if (dimensions.width > 0 && dimensions.height > 0) {
                  setViewBox(`0 0 ${dimensions.width} ${dimensions.height}`)
                  simulationRef.current?.force('center', forceCenter(dimensions.width / 2, dimensions.height / 2))
                  simulationRef.current?.alpha(1).restart()
                }
              }}
              aria-label="Recenter graph"
              title="Recenter"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="5 9 5 5 9 5" />
                <polyline points="19 9 19 5 15 5" />
                <polyline points="19 15 19 19 15 19" />
                <polyline points="5 15 5 19 9 19" />
              </svg>
            </button>
            <button
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] transition-colors hover:bg-[var(--bg-surface-3)]"
              onClick={() => setIsFilterOpen((isOpen) => !isOpen)}
              aria-label="Toggle graph filters"
              title="Filters"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill={isFilterOpen ? 'var(--accent-blue-bright)' : 'none'} stroke={isFilterOpen ? 'var(--accent-blue-bright)' : 'var(--text-primary)'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              </svg>
            </button>
          </div>
        </div>

        <div className="absolute left-1/2 top-4 z-[101] -translate-x-1/2">
          <input
            id="kg-search-input"
            className="w-[280px] rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-4 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            placeholder="Search nodes..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </div>

        <div className="absolute bottom-4 left-1/2 z-[101] w-[min(760px,calc(100vw-2rem))] -translate-x-1/2 rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)]/95 px-4 py-3 shadow-[var(--glow-panel)] backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-mono text-xs uppercase tracking-[0.12em] text-[var(--text-muted)]">Graph Time Machine</div>
              <div className="mt-1 text-sm text-[var(--text-primary)]">{isTimelineMode ? replayLabel : 'Showing current graph'}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                setIsTimelineMode((enabled) => !enabled)
                if (!isTimelineMode) setTimelineValue(100)
              }}
              className={`rounded-[var(--radius-pill)] border px-3 py-1.5 text-sm font-semibold transition-colors ${
                isTimelineMode
                  ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--text-primary)]'
                  : 'border-[var(--border-input)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]'
              }`}
              disabled={!timelineBounds}
            >
              {isTimelineMode ? 'Timeline on' : 'Timeline off'}
            </button>
          </div>
          <input
            aria-label="Knowledge graph creation timeline"
            type="range"
            min={0}
            max={100}
            value={timelineValue}
            disabled={!isTimelineMode || !timelineBounds}
            onChange={(event) => setTimelineValue(Number(event.target.value))}
            className="mt-3 w-full accent-[var(--accent-blue-bright)] disabled:opacity-40"
          />
          <p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">
            Replay filters active graph links by creation time. Deleted historical links require tombstone history and are not shown here.
          </p>
        </div>

        <button
          className="absolute right-4 top-4 z-[101] flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] transition-colors hover:bg-[var(--bg-surface-3)]"
          onClick={() => setIsFullscreen(false)}
          aria-label="Close graph"
          title="Close"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>

        {isFilterOpen && (
          <KnowledgeGraphFilters
            filters={filters}
            onToggleEntityType={toggleEntityType}
            onToggleEdgeType={toggleEdgeType}
            onReset={() => setFilters(createDefaultFilters())}
            onClose={() => setIsFilterOpen(false)}
          />
        )}

        <div ref={containerRef} className="absolute inset-0">
          <svg width="100%" height="100%" viewBox={viewBox}>
            <g>
              {simLinks.map((link) => {
                const source = link.source as GraphNode
                const target = link.target as GraphNode
                if (source.x === undefined || source.y === undefined || target.x === undefined || target.y === undefined) return null
                return (
                  <line
                    key={link.id}
                    x1={source.x}
                    y1={source.y}
                    x2={target.x}
                    y2={target.y}
                    style={{ stroke: 'color-mix(in srgb, var(--text-primary) 30%, transparent)' }}
                    strokeWidth={1}
                    onMouseEnter={(event) => setTooltip({ text: edgeLabel(link.edgeType), x: event.clientX, y: event.clientY })}
                    onMouseLeave={() => setTooltip(null)}
                  />
                )
              })}
            </g>
            <g>
              {simNodes.map((node) => {
                if (node.x === undefined || node.y === undefined) return null
                const isHovered = hoveredNode === node.id
                const isMatch = searchMatches(node, deferredSearchQuery)
                return (
                  <circle
                    key={node.id}
                    cx={node.x}
                    cy={node.y}
                    r={Math.max(8, Math.min(32, 8 + node.degree * 4))}
                    fill={nodeFill(node.type)}
                    opacity={isMatch ? 1 : 0.12}
                    stroke={isHovered ? 'var(--text-primary)' : 'none'}
                    strokeWidth={isHovered ? 2 : 0}
                    onMouseEnter={(event) => {
                      setHoveredNode(node.id)
                      setTooltip({ text: `${node.name} / ${entityLabel(node.type)}`, x: event.clientX, y: event.clientY })
                    }}
                    onMouseLeave={() => {
                      setHoveredNode(null)
                      setTooltip(null)
                    }}
                    onClick={() => {
                      if (node.type === 'page') {
                        useWorkspaceStore.getState().setActivePage(node.entityId)
                        setIsFullscreen(false)
                      }
                    }}
                  />
                )
              })}
            </g>
          </svg>
        </div>

        {tooltip && (
          <div
            className="pointer-events-none absolute z-[200] rounded-[var(--radius-md)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs font-mono text-[var(--text-primary)] shadow-md"
            style={{ left: tooltip.x + 12, top: tooltip.y + 12 }}
          >
            {tooltip.text}
          </div>
        )}
      </div>
    )
  }

  return (
    <>
    <section className="mt-4 border-t border-[var(--border-subtle)] pt-4">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--text-secondary)]">Connections</h3>
        <button
          className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] px-2 py-1 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-surface-2)]"
          onClick={() => setIsFullscreen(true)}
        >
          Graph
        </button>
      </div>

      <div className="mt-2 flex flex-col gap-2">
        {relevantEdges.length === 0 && <div className="text-sm text-[var(--text-muted)]">No connections yet.</div>}
        {relevantEdges.map((edge) => {
          const currentIsSource = edge.source_entity_type === entityType && edge.source_entity_id === entityId
          const otherType = (currentIsSource ? edge.target_entity_type : edge.source_entity_type) as GraphEntityType
          const otherId = currentIsSource ? edge.target_entity_id : edge.source_entity_id
          const directionText = currentIsSource ? 'Outgoing' : 'Incoming'
          return (
            <div key={edge.id} className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-2 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-1.5 py-0.5 text-xs text-[var(--text-primary)]">{edgeLabel(edge.edge_type as GraphEdgeType)}</span>
                <span className="truncate text-sm text-[var(--text-primary)]">{resolveEntityName(otherType, otherId)}</span>
                <span className="shrink-0 text-xs text-[var(--text-muted)]">{entityLabel(otherType)}</span>
                <span className="shrink-0 text-xs text-[var(--text-muted)]">{directionText}</span>
              </div>
              <button
                className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--color-danger)]"
                onClick={() => setPendingEdgeDelete({ edgeId: edge.id, targetName: resolveEntityName(otherType, otherId) })}
              >
                Remove
              </button>
            </div>
          )
        })}
      </div>

      <div className="mt-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-3">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Add Connection</div>
        <div className="grid grid-cols-1 gap-2">
          <select
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            value={selectedTargetType}
            onChange={(event) => {
              setSelectedTargetType(event.target.value as GraphEntityType)
              setTargetEntityId('')
            }}
          >
            {GRAPH_ENTITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          <select
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            value={resolvedTargetEntityId}
            onChange={(event) => setTargetEntityId(event.target.value)}
          >
            {targetOptions.length === 0 ? (
              <option value="">No target available</option>
            ) : (
              targetOptions.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)
            )}
          </select>
          <select
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            value={selectedEdgeType}
            onChange={(event) => setSelectedEdgeType(event.target.value as GraphEdgeType)}
          >
            {GRAPH_EDGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
          {connectionError && (
            <div role="alert" className="rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-2 py-1 text-xs text-[var(--color-danger)]">
              {connectionError}
            </div>
          )}
          <button
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-blue-bright)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => void handleAddConnection()}
            disabled={!entityId || !resolvedTargetEntityId || isCreatingConnection}
          >
            {isCreatingConnection ? 'Adding...' : 'Add Connection'}
          </button>
        </div>
      </div>
    </section>
    {pendingEdgeDelete && (
      <ConfirmDialog
        title={`Remove connection to "${pendingEdgeDelete.targetName}"?`}
        body="This will remove the graph relationship from the current entity."
        confirmLabel="Remove"
        isDanger
        isBusy={isDeletingEdge}
        onCancel={() => setPendingEdgeDelete(null)}
        onConfirm={() => void confirmEdgeDelete()}
      />
    )}
    </>
  )
}
