import * as Dialog from '@radix-ui/react-dialog'
import {
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button } from './ui/Button'
import { Tooltip } from './ui/Tooltip'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useAuthStore } from '../store/authStore'
import { openGraphEntity } from '../utils/graphNavigation'
import { useNavigationWork } from '../platform/navigationContext'
import { readConnectedGraph, readGraphTargets, resolveConnectedGraphNode, type ConnectedGraph, type SavedGraphView } from '../platform/connectedGraph'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { isDesktop } from '../platform/runtime'
import { workspaceNavigationGuard, workspaceSessionGuard } from '../store/workspaceMutation'
import {
  ChevronRight,
  Focus,
  List,
  Maximize2,
  Network,
  Search,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from './ui/icons'
import ConfirmDialog from './ConfirmDialog'
import GraphHistoryPanel from './GraphHistoryPanel'
import GraphPathPanel from './GraphPathPanel'
import GraphSavedViews from './GraphSavedViews'
import KnowledgeGraphFilters from './KnowledgeGraphFilters'
import ChoiceField from './ui/Select'
import { expandGraphViewport, fitGraphViewport, graphNeedsExpansion, zoomGraphViewport } from '../utils/graphViewport'
import type { GraphLayoutFrame } from '../utils/graphLayout.worker'
import { createGraphSearchIndex, searchGraphEntities } from '../utils/graphSearch'
import { graphCoordinate, invalidateGraphLabelMetrics, paintGraphGeometry, paintGraphLabels, paintGraphViewport } from '../utils/graphGeometry'
import { groupGraphLinks, hitGraphLink, paintGraphLinkBatches, snapshotGraphLinks, type GraphLinkBatch, type PaintedGraphLink } from '../utils/graphLinkBatches'
import { paintGraphCanvas, type GraphCanvasNode } from '../utils/graphCanvas'
import { resolveInkColor } from '../canvas/inkCoordinates'
import { createGraphSimulation, settleGraphSimulation } from '../utils/graphSimulation'
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion'
import {
  DEFAULT_GRAPH_FILTERS,
  AUTHORED_GRAPH_ENTITY_OPTIONS,
  GRAPH_EDGE_OPTIONS,
  GRAPH_ENTITY_OPTIONS,
  edgeLabel,
  entityLabel,
  type GraphEdgeType,
  type GraphEntityType,
  type AuthoredGraphEntityType,
  type GraphFilterState,
} from './KnowledgeGraphFiltersData'

type KnowledgeGraphPanelProps = {
  entityType: GraphEntityType
  entityId: string
  vaultId: string
}

type EntityOption = { id: string; name: string; type: GraphEntityType }
type VisibleRelationship = { id: string; source_entity_type: string; source_entity_id: string;
  target_entity_type: string; target_entity_id: string; edge_type: string; created_at: string; derived?: boolean; hlc_timestamp?: string }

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

type PendingEdgeDelete = { edgeId: string; targetName: string; revision?: string }
type ViewBox = { x: number; y: number; width: number; height: number }

const SUPPORTED_ENTITY_TYPES = new Set<GraphEntityType>(GRAPH_ENTITY_OPTIONS.map((option) => option.value))
const SUPPORTED_EDGE_TYPES = new Set<GraphEdgeType>(GRAPH_EDGE_OPTIONS.map((option) => option.value))

function createDefaultFilters(): GraphFilterState {
  return { entityTypes: { ...DEFAULT_GRAPH_FILTERS.entityTypes }, edgeTypes: { ...DEFAULT_GRAPH_FILTERS.edgeTypes } }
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

async function refreshGraphEntity(vault: string, kind: GraphEntityType, id: string, signal: AbortSignal, loadBlocks: boolean) {
  const current = await resolveConnectedGraphNode(vault, kind, id, signal)
  const workspace = useWorkspaceStore.getState()
  if (kind === 'page') {
    await workspace.loadPages(vault)
    if (loadBlocks) await workspace.loadBlocks()
  } else if (kind === 'canvas') await workspace.loadCanvases(vault)
  else if (kind === 'quest') await useQuestStore.getState().loadQuests(vault)
  else if (kind === 'calendar_event') {
    const instant = Date.parse(current.starts_at ?? '')
    if (!Number.isFinite(instant)) throw new Error('This event has an unavailable date.')
    await useCalendarStore.getState().loadEventsForRange(vault,
      new Date(instant - 86_400_000).toISOString(), new Date(instant + 86_400_000).toISOString(), { refresh: true })
  } else await useCaptureStore.getState().loadCaptures()
  signal.throwIfAborted()
  await resolveConnectedGraphNode(vault, kind, id, signal)
}

function nodeFill(type: GraphEntityType): string {
  if (type === 'quest') return 'var(--accent-purple)'
  if (type === 'calendar_event') return 'var(--accent-cyan)'
  if (type === 'q_card') return 'var(--accent-orange)'
  if (type === 'canvas') return 'var(--accent-pink)'
  return 'var(--accent-blue-bright)'
}

type GraphTooltip = { text: string; x: number; y: number } | null

const GraphConnector = memo(function GraphConnector({ link, focused, muted, register, onTooltip }: {
  link: GraphEdge; focused: boolean; muted: boolean
  register: (id: string, element: SVGLineElement | null) => void
  onTooltip: (tooltip: GraphTooltip) => void
}) {
  const attach = useCallback((element: SVGLineElement | null) => register(link.id, element), [link.id, register])
  return <line ref={attach} data-focused={focused || undefined} data-muted={muted || undefined} data-suggested={link.edgeType === 'semantic_similarity' || undefined} onMouseEnter={(event) => onTooltip({ text: edgeLabel(link.edgeType), x: event.clientX, y: event.clientY })} onMouseLeave={() => onTooltip(null)} />
})

const GraphEntity = memo(function GraphEntity({ node, selected, muted, showLabel, register, registerLabel, onHover, onTooltip, onSelect, onOpen }: {
  node: GraphNode; selected: boolean; muted: boolean; showLabel: boolean
  register: (id: string, element: SVGGElement | null) => void
  registerLabel: (id: string, element: SVGTextElement | null) => void
  onHover: (id: string | null) => void; onTooltip: (tooltip: GraphTooltip) => void
  onSelect: (id: string) => void; onOpen: (node: GraphNode) => void
}) {
  const attach = useCallback((element: SVGGElement | null) => register(node.id, element), [node.id, register])
  const attachLabel = useCallback((element: SVGTextElement | null) => registerLabel(node.id, element), [node.id, registerLabel])
  return <g ref={attach} className="graph-node" data-selected={selected || undefined} data-muted={muted || undefined} role="button" tabIndex={0} aria-label={`${node.name}, ${entityLabel(node.type)}, ${node.degree} connections`} onFocus={() => onHover(node.id)} onBlur={() => onHover(null)} onMouseEnter={(event) => { onHover(node.id); onTooltip({ text: `${node.name} / ${entityLabel(node.type)}`, x: event.clientX, y: event.clientY }) }} onMouseLeave={() => { onHover(null); onTooltip(null) }} onClick={() => onSelect(node.id)} onDoubleClick={() => onOpen(node)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(node.id) } }}>
    <circle r={Math.max(9, Math.min(25, 9 + node.degree * 3))} fill={nodeFill(node.type)} />{showLabel && <text ref={attachLabel} x={Math.max(14, Math.min(30, 14 + node.degree * 3))} y="0" dy=".33em">{node.name.length > 28 ? `${node.name.slice(0, 27)}...` : node.name}</text>}
  </g>
})

export default function KnowledgeGraphPanel({ entityType, entityId, vaultId }: KnowledgeGraphPanelProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const navigation = useNavigationWork()
  const openRequest = useRef(0)
  const loadRequest = useRef(0)
  useEffect(() => () => { openRequest.current++ }, [vaultId])
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore(state => state.canvases)
  const activeVaultId = useWorkspaceStore(state => state.activeVaultId)
  const isLocalVault = useWorkspaceStore((state) => state.vaults.some(vault => vault.id === vaultId && vault.vault_type === 'local'))
  const userId = useAuthStore((state) => state.user?.id)
  const quests = useQuestStore((state) => state.quests)
  const events = useCalendarStore((state) => state.events)
  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const graphEdges = useTagStore((state) => state.graphEdges)
  const browser = !isDesktop()
  const [isFullscreen, setIsFullscreen] = useState(false)
  const anchorId = browser && isFullscreen ? '' : entityId
  const [connected, setConnected] = useState<{ scope: string; graph: ConnectedGraph } | null>(null)
  const graphRequest = useRef<AbortController | null>(null)
  const nodeRequest = useRef<AbortController | null>(null)
  useEffect(() => () => nodeRequest.current?.abort(), [entityId, userId, vaultId])
  const observed = useMemo(() => browser ? JSON.stringify([pages, canvases, quests, events, captures].map(items => items
    .filter(item => item.vault_id === vaultId)
    .map(item => [item.id, item.hlc_timestamp, item.is_deleted]).sort())) : '', [browser, pages, canvases, quests, events, captures, vaultId])
  const connectedScope = browser ? JSON.stringify([userId, vaultId, entityType, anchorId, observed]) : ''
  const currentGraph = activeVaultId === vaultId && connected?.scope === connectedScope ? connected.graph : null
  const [historyVault, setHistoryVault] = useState<string | null>(null)
  const [pathVault, setPathVault] = useState<string | null>(null)
  const [savedViewsVault, setSavedViewsVault] = useState<string | null>(null)
  const loadEdgesByEntity = useTagStore((state) => state.loadEdgesByEntity)
  const loadEdgesByVault = useTagStore((state) => state.loadEdgesByVault)
  const createEdge = useTagStore((state) => state.createEdge)
  const deleteEdge = useTagStore((state) => state.deleteEdge)

  const [selectedTargetType, setSelectedTargetType] = useState<AuthoredGraphEntityType>('page')
  const [targetEntityId, setTargetEntityId] = useState('')
  const [targetQuery, setTargetQuery] = useState('')
  const [targetResult, setTargetResult] = useState<{ projection: ConnectedGraph; scope: string; options: EntityOption[]; partial: boolean } | null>(null)
  const [targetError, setTargetError] = useState<string | null>(null)
  const [targetRefresh, setTargetRefresh] = useState(0)
  const [selectedEdgeType, setSelectedEdgeType] = useState<GraphEdgeType>('related_to')
  const [connectionError, setConnectionError] = useState<string | null>(null)
  const [isCreatingConnection, setIsCreatingConnection] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [committedSearchQuery, setCommittedSearchQuery] = useState('')
  const composingSearch = useRef(false)
  const normalizedSearchQuery = committedSearchQuery.trim()
  const [isFilterOpen, setIsFilterOpen] = useState(false)
  const [filters, setFilters] = useState<GraphFilterState>(() => createDefaultFilters())
  const [isTimelineMode, setIsTimelineMode] = useState(false)
  const [timelineValue, setTimelineValue] = useState(100)
  const [viewMode, setViewMode] = useState<'graph' | 'list'>('graph')
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(entityId ? nodeKey(entityType, entityId) : null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [graphRefresh, setGraphRefresh] = useState(0)
  const [simNodes, setSimNodes] = useState<GraphNode[]>([])
  const [simLinks, setSimLinks] = useState<GraphEdge[]>([])
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [canvasAvailable, setCanvasAvailable] = useState(false)
  const [hoveredNode, setHoveredNode] = useState<string | null>(null)
  const [tooltip, setTooltip] = useState<GraphTooltip>(null)
  const [pendingEdgeDelete, setPendingEdgeDelete] = useState<PendingEdgeDelete | null>(null)
  const [isDeletingEdge, setIsDeletingEdge] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const canvasModeRef = useRef(false)
  const canvasFailedRef = useRef(false)
  const failedCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const dimensionsRef = useRef(dimensions)
  const connectorColorRef = useRef('')
  const paletteElementRef = useRef<Element | null>(null)
  const backgroundColorRef = useRef('')
  const nodeColorsRef = useRef(new Map<GraphEntityType, string>())
  const paintedNodesRef = useRef<(GraphCanvasNode & { type: GraphEntityType; id: string })[]>([])
  const graphFocusRef = useRef({ hasFocus: false, highlighted: new Set<string>(), hovered: null as string | null })
  const nodeElementsRef = useRef(new Map<string, SVGGElement>())
  const labelElementsRef = useRef(new Map<string, SVGTextElement>())
  const linkElementsRef = useRef(new Map<string, SVGLineElement>())
  const batchElementsRef = useRef(new Map<string, SVGPathElement>())
  const batchesRef = useRef<GraphLinkBatch<GraphEdge>[]>([])
  const paintedLinksRef = useRef<PaintedGraphLink<GraphEdge>[]>([])
  const batchedLinksRef = useRef(false)
  const viewBoxRef = useRef<ViewBox>({ x: 0, y: 0, width: 900, height: 620 })
  const layoutNodesRef = useRef<GraphNode[]>([])
  const animationFrameRef = useRef<number | null>(null)
  const layoutPausedRef = useRef(false)
  const layoutControlRef = useRef<((paused: boolean) => void) | null>(null)
  const autoFitRef = useRef(true)
  const panRef = useRef<{ pointerId: number; x: number; y: number; viewBox: ViewBox } | null>(null)
  const filterTriggerRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const graphTriggerRef = useRef<HTMLButtonElement>(null)
  const graphVisible = isFullscreen || !entityId
  const reducedMotion = usePrefersReducedMotion()

  const setSearchFocused = useCallback((focused: boolean) => {
    layoutPausedRef.current = focused
    layoutControlRef.current?.(focused)
  }, [])

  useEffect(() => {
    if (graphVisible) return
    setSearchFocused(false)
    if (composingSearch.current) {
      composingSearch.current = false
      setSearchQuery(committedSearchQuery)
    }
  }, [graphVisible, committedSearchQuery, setSearchFocused])

  const registerNode = useCallback((id: string, element: SVGGElement | null) => {
    if (element) nodeElementsRef.current.set(id, element)
    else nodeElementsRef.current.delete(id)
  }, [])
  const registerLink = useCallback((id: string, element: SVGLineElement | null) => {
    if (element) linkElementsRef.current.set(id, element)
    else linkElementsRef.current.delete(id)
  }, [])

  const paintLabels = useCallback(() => {
    const size = dimensionsRef.current, viewport = viewBoxRef.current
    const scale = Math.min(size.width / viewport.width, size.height / viewport.height)
    if (!Number.isFinite(scale) || scale <= 0) return
    const width = size.width / scale, height = size.height / scale
    paintGraphLabels(labelElementsRef.current, scale, paintedNodesRef.current, {
      x: viewport.x - (width - viewport.width) / 2, y: viewport.y - (height - viewport.height) / 2, width, height,
    })
  }, [])
  const registerLabel = useCallback((id: string, element: SVGTextElement | null) => {
    if (element) labelElementsRef.current.set(id, element); else labelElementsRef.current.delete(id)
  }, [])

  const refreshPalette = useCallback(() => {
    const element = containerRef.current
    if (!element) return
    paletteElementRef.current = element
    connectorColorRef.current = resolveInkColor('var(--text-muted)', element)
    backgroundColorRef.current = resolveInkColor('var(--bg-base)', element)
    GRAPH_ENTITY_OPTIONS.forEach(option => nodeColorsRef.current.set(option.value, resolveInkColor(nodeFill(option.value), element)))
    paintedNodesRef.current.forEach(node => { node.fill = nodeColorsRef.current.get(node.type)! })
  }, [])

  const paintCanvasLayer = useCallback(() => {
    if (canvasModeRef.current && canvasRef.current) paintGraphCanvas(canvasRef.current, paintedLinksRef.current, viewBoxRef.current, dimensionsRef.current, connectorColorRef.current, window.devicePixelRatio || 1, paintedNodesRef.current, backgroundColorRef.current)
  }, [])

  const applyViewBox = useCallback((next: ViewBox, paint = true) => {
    const previous = viewBoxRef.current
    viewBoxRef.current = next
    paintGraphViewport(svgRef.current, next)
    if (paint) paintLabels()
    if (paint && batchedLinksRef.current && (canvasModeRef.current || canvasFailedRef.current) && (previous.width !== next.width || previous.height !== next.height)) {
      const size = dimensionsRef.current
      paintGraphGeometry(paintedNodesRef.current, [], nodeElementsRef.current, linkElementsRef.current, Math.min(size.width / next.width, size.height / next.height))
    }
    if (paint) paintCanvasLayer()
  }, [paintCanvasLayer, paintLabels])

  const paintLayout = useCallback((nodes: GraphNode[], links: GraphEdge[]) => {
    const size = dimensionsRef.current, viewport = viewBoxRef.current
    const hitScale = batchedLinksRef.current && (canvasModeRef.current || canvasFailedRef.current) ? Math.min(size.width / viewport.width, size.height / viewport.height) : undefined
    const focus = graphFocusRef.current
    paintedNodesRef.current = nodes.filter(node => Number.isFinite(node.x) && Number.isFinite(node.y)).map(node => ({
      id: node.id, type: node.type, x: graphCoordinate(node.x!), y: graphCoordinate(node.y!), radius: Math.max(9, Math.min(25, 9 + node.degree * 3)),
      fill: nodeColorsRef.current.get(node.type)!, muted: focus.hasFocus && !focus.highlighted.has(node.id) && focus.hovered !== node.id,
    }))
    paintGraphGeometry(paintedNodesRef.current, batchedLinksRef.current ? [] : links, nodeElementsRef.current, linkElementsRef.current, hitScale)
    paintedLinksRef.current = batchedLinksRef.current ? (canvasModeRef.current ? snapshotGraphLinks(batchesRef.current) : paintGraphLinkBatches(batchesRef.current, batchElementsRef.current)) : []
    paintLabels()
    paintCanvasLayer()
  }, [paintCanvasLayer, paintLabels])

  const loadGraph = useCallback(async () => {
    if (!vaultId) return
    const request = ++loadRequest.current
    const guard = workspaceSessionGuard()
    const current = () => {
      try { guard() } catch { return false }
      return request === loadRequest.current
    }
    setLoadState('loading')
    setLoadError(null)
    if (browser) {
      graphRequest.current?.abort()
      if (document.visibilityState !== 'visible') return
      const controller = new AbortController()
      graphRequest.current = controller
      setConnected(null)
      setSimNodes([])
      setSimLinks([])
      setTooltip(null)
      setPendingEdgeDelete(null)
      try {
        const graph = await readConnectedGraph(vaultId, anchorId ? { kind: entityType, id: anchorId } : null, controller.signal)
        if (current() && !controller.signal.aborted && useWorkspaceStore.getState().activeVaultId === vaultId) {
          setConnected({ scope: connectedScope, graph })
          setLoadState('ready')
        }
      } catch {
        if (current() && !controller.signal.aborted) {
          setLoadState('error')
          setLoadError('Current graph relationships could not be loaded.')
        }
      }
      return
    }
    try {
      await Promise.all([
        loadEdgesByVault(vaultId),
        entityId ? loadEdgesByEntity(entityType, entityId) : Promise.resolve(),
        isLocalVault ? Promise.resolve() : loadCaptures(),
      ])
      if (current()) setLoadState('ready')
    } catch (error) {
      if (!current()) return
      setLoadState('error')
      setLoadError(error instanceof Error ? error.message : 'Could not load the knowledge graph.')
    }
  }, [anchorId, browser, connectedScope, entityId, entityType, isLocalVault, loadCaptures, loadEdgesByEntity, loadEdgesByVault, vaultId])

  useEffect(() => {
    const requests = loadRequest
    void loadGraph()
    const restore = () => {
      if (document.visibilityState === 'visible') void loadGraph()
      else {
        graphRequest.current?.abort()
        nodeRequest.current?.abort()
        setConnected(null)
        setTooltip(null)
        setPendingEdgeDelete(null)
      }
    }
    if (browser) document.addEventListener('visibilitychange', restore)
    return () => {
      requests.current++
      graphRequest.current?.abort()
      document.removeEventListener('visibilitychange', restore)
    }
  }, [browser, graphRefresh, loadGraph])

  useEffect(() => {
    if (!isFullscreen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || composingSearch.current || isFilterOpen) return
      setIsFullscreen(false)
      window.setTimeout(() => graphTriggerRef.current?.focus(), 0)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isFilterOpen, isFullscreen])

  const entityOptions = useMemo(() => {
    if (browser) return currentGraph?.nodes.map(node => ({ id: node.id, type: node.kind, name: node.title })) ?? []
    const pageOptions: EntityOption[] = pages.filter((page) => page.vault_id === vaultId && !page.is_deleted).map((page) => ({ id: page.id, name: page.title, type: 'page' }))
    const questOptions: EntityOption[] = quests.filter((quest) => quest.vault_id === vaultId && !quest.is_deleted).map((quest) => ({ id: quest.id, name: quest.title, type: 'quest' }))
    const eventOptions: EntityOption[] = events.filter((event) => event.vault_id === vaultId && !event.is_deleted).map((event) => ({ id: event.id, name: event.title, type: 'calendar_event' }))
    const qCardOptions: EntityOption[] = isLocalVault ? [] : captures.filter((capture) => capture.user_id === userId && capture.vault_id === vaultId && !capture.is_deleted).map((capture) => ({ id: capture.id, name: capture.title || 'Untitled Q Card', type: 'q_card' }))
    return [...pageOptions, ...questOptions, ...eventOptions, ...qCardOptions]
  }, [browser, captures, currentGraph, events, isLocalVault, pages, quests, userId, vaultId])

  const entityNameMap = useMemo(() => {
    const names = new Map<string, string>()
    entityOptions.forEach((option) => names.set(nodeKey(option.type, option.id), option.name))
    return names
  }, [entityOptions])

  const resolveEntityName = useCallback(
    (type: GraphEntityType, id: string): string => entityNameMap.get(nodeKey(type, id)) ?? `Unavailable ${entityLabel(type)}`,
    [entityNameMap],
  )

  const supportedGraphEdges = useMemo<VisibleRelationship[]>(
    () => browser ? currentGraph?.links.map(link => ({
      id: link.id, source_entity_type: link.source.kind, source_entity_id: link.source.id,
      target_entity_type: link.target.kind, target_entity_id: link.target.id, edge_type: link.kind,
      created_at: link.created_at ?? '', derived: link.origin === 'canvas_reference', hlc_timestamp: link.revision ?? undefined,
    })) ?? [] : graphEdges.filter((edge) => edge.vault_id === vaultId && !edge.is_deleted && isGraphEntityType(edge.source_entity_type) && isGraphEntityType(edge.target_entity_type) && isGraphEdgeType(edge.edge_type)),
    [browser, currentGraph, graphEdges, vaultId],
  )

  const timelineBounds = useMemo(() => {
    const timestamps = supportedGraphEdges.map((edge) => new Date(edge.created_at).getTime()).filter(Number.isFinite)
    if (timestamps.length === 0) return null
    return { min: Math.min(...timestamps), max: Math.max(...timestamps) }
  }, [supportedGraphEdges])

  const replayTimestamp = useMemo(() => {
    if (!timelineBounds) return null
    if (timelineBounds.min === timelineBounds.max) return timelineBounds.max
    return timelineBounds.min + ((timelineBounds.max - timelineBounds.min) * timelineValue) / 100
  }, [timelineBounds, timelineValue])

  const visibleEdges = useMemo(
    () => supportedGraphEdges.filter((edge) => filters.entityTypes[edge.source_entity_type as GraphEntityType] && filters.entityTypes[edge.target_entity_type as GraphEntityType] && filters.edgeTypes[edge.edge_type as GraphEdgeType] && (!isTimelineMode || !replayTimestamp || new Date(edge.created_at).getTime() <= replayTimestamp)),
    [filters, isTimelineMode, replayTimestamp, supportedGraphEdges],
  )

  const activeNodes = useMemo(() => {
    const nodesByKey = new Map<string, GraphNode>()
    const degreeByKey = new Map<string, number>()
    visibleEdges.forEach((edge) => {
      const sourceKey = nodeKey(edge.source_entity_type as GraphEntityType, edge.source_entity_id)
      const targetKey = nodeKey(edge.target_entity_type as GraphEntityType, edge.target_entity_id)
      degreeByKey.set(sourceKey, (degreeByKey.get(sourceKey) ?? 0) + 1)
      degreeByKey.set(targetKey, (degreeByKey.get(targetKey) ?? 0) + 1)
    })
    entityOptions.forEach((option) => {
      if (!filters.entityTypes[option.type]) return
      const key = nodeKey(option.type, option.id)
      nodesByKey.set(key, { id: key, entityId: option.id, name: option.name, type: option.type, degree: degreeByKey.get(key) ?? 0 })
    })
    visibleEdges.forEach((edge) => {
      const endpoints = [
        { type: edge.source_entity_type as GraphEntityType, id: edge.source_entity_id },
        { type: edge.target_entity_type as GraphEntityType, id: edge.target_entity_id },
      ]
      endpoints.forEach((endpoint) => {
        const key = nodeKey(endpoint.type, endpoint.id)
        if (!nodesByKey.has(key)) nodesByKey.set(key, { id: key, entityId: endpoint.id, name: resolveEntityName(endpoint.type, endpoint.id), type: endpoint.type, degree: degreeByKey.get(key) ?? 0 })
      })
    })
    return Array.from(nodesByKey.values())
  }, [entityOptions, filters.entityTypes, resolveEntityName, visibleEdges])

  const activeLinks = useMemo(() => {
    const nodeIds = new Set(activeNodes.map((node) => node.id))
    return visibleEdges.map<GraphEdge | null>((edge) => {
      const sourceKey = nodeKey(edge.source_entity_type as GraphEntityType, edge.source_entity_id)
      const targetKey = nodeKey(edge.target_entity_type as GraphEntityType, edge.target_entity_id)
      if (!nodeIds.has(sourceKey) || !nodeIds.has(targetKey)) return null
      return { id: edge.id, source: sourceKey, target: targetKey, sourceKey, targetKey, edgeType: edge.edge_type as GraphEdgeType }
    }).filter((edge): edge is GraphEdge => edge !== null)
  }, [activeNodes, visibleEdges])

  const activeNodesById = useMemo(() => new Map(activeNodes.map(node => [node.id, node])), [activeNodes])
  const selectedNode = selectedNodeId ? activeNodesById.get(selectedNodeId) ?? null : null
  const searchIndex = useMemo(() => createGraphSearchIndex(activeNodes, node => entityLabel(node.type)), [activeNodes])
  const searchNodeIds = useMemo(() => searchGraphEntities(searchIndex, normalizedSearchQuery), [normalizedSearchQuery, searchIndex])
  const sortedListNodes = useMemo(() => [...activeNodes].sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name)), [activeNodes])
  const filteredListNodes = useMemo(() => sortedListNodes.filter(node => searchNodeIds.has(node.id)), [searchNodeIds, sortedListNodes])
  const focusedNodeIds = useMemo(() => {
    const ids = normalizedSearchQuery ? new Set(searchNodeIds) : new Set<string>()
    if (selectedNode) ids.add(selectedNode.id)
    return ids
  }, [normalizedSearchQuery, searchNodeIds, selectedNode])
  const highlightedNodeIds = useMemo(() => {
    const ids = new Set(focusedNodeIds)
    activeLinks.forEach((link) => {
      if (focusedNodeIds.has(link.sourceKey) || focusedNodeIds.has(link.targetKey)) {
        ids.add(link.sourceKey)
        ids.add(link.targetKey)
      }
    })
    return ids
  }, [activeLinks, focusedNodeIds])
  const hasGraphFocus = Boolean(selectedNode || normalizedSearchQuery)
  const useBatchedLinks = activeNodes.length >= 200 || activeLinks.length >= 400
  const paintedLinkCandidates = useMemo(() => {
    if (!browser) return simLinks
    const currentIds = new Set(activeLinks.map(link => link.id))
    return simLinks.filter(link => currentIds.has(link.id))
  }, [activeLinks, browser, simLinks])
  const linkBatches = useMemo(() => useBatchedLinks ? groupGraphLinks(paintedLinkCandidates, focusedNodeIds, hasGraphFocus) : [], [focusedNodeIds, hasGraphFocus, paintedLinkCandidates, useBatchedLinks])

  useLayoutEffect(() => {
    batchesRef.current = linkBatches
    batchedLinksRef.current = useBatchedLinks
    dimensionsRef.current = dimensions
    if (canvasRef.current && canvasRef.current !== failedCanvasRef.current) canvasFailedRef.current = false
    canvasModeRef.current = Boolean(!canvasFailedRef.current && useBatchedLinks && canvasRef.current?.getContext('2d'))
    setCanvasAvailable(canvasModeRef.current)
    graphFocusRef.current = { hasFocus: hasGraphFocus, highlighted: highlightedNodeIds, hovered: hoveredNode }
    if (containerRef.current !== paletteElementRef.current) refreshPalette()
    applyViewBox(viewBoxRef.current, false)
    paintLayout(simNodes, simLinks)
  }, [applyViewBox, canvasAvailable, dimensions, graphVisible, hasGraphFocus, highlightedNodeIds, hoveredNode, linkBatches, paintLayout, refreshPalette, simLinks, simNodes, useBatchedLinks, viewMode])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const lost = () => { failedCanvasRef.current = canvas; canvasFailedRef.current = true; canvasModeRef.current = false; setCanvasAvailable(false) }
    const restored = () => { failedCanvasRef.current = null; canvasFailedRef.current = false; setCanvasAvailable(Boolean(canvas.getContext('2d'))) }
    canvas.addEventListener('contextlost', lost)
    canvas.addEventListener('contextrestored', restored)
    return () => { canvas.removeEventListener('contextlost', lost); canvas.removeEventListener('contextrestored', restored) }
  }, [graphVisible, loadState, useBatchedLinks, viewMode])

  useEffect(() => {
    if (!graphVisible || viewMode !== 'graph') return
    let disposed = false
    const refreshFonts = () => {
      if (disposed) return
      invalidateGraphLabelMetrics(labelElementsRef.current)
      paintLabels()
    }
    const refresh = () => {
      invalidateGraphLabelMetrics(labelElementsRef.current)
      paintLabels()
      refreshPalette()
      paintCanvasLayer()
    }
    const observer = new MutationObserver(refresh)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-appearance', 'data-design'] })
    document.fonts?.addEventListener('loadingdone', refreshFonts)
    void document.fonts?.ready.then(refreshFonts)
    return () => { disposed = true; observer.disconnect(); document.fonts?.removeEventListener('loadingdone', refreshFonts) }
  }, [graphVisible, paintCanvasLayer, paintLabels, refreshPalette, viewMode])
  const selectedConnections = useMemo(() => {
    if (!selectedNode) return []
    return visibleEdges.filter((edge) => (edge.source_entity_type === selectedNode.type && edge.source_entity_id === selectedNode.entityId) || (edge.target_entity_type === selectedNode.type && edge.target_entity_id === selectedNode.entityId))
  }, [selectedNode, visibleEdges])
  const relevantEdges = useMemo(() => supportedGraphEdges.filter((edge) => (edge.source_entity_type === entityType && edge.source_entity_id === entityId) || (edge.target_entity_type === entityType && edge.target_entity_id === entityId)), [entityId, entityType, supportedGraphEdges])

  const connectionSource = useMemo(() => {
    const source = entityId ? { type: entityType, id: entityId } : selectedNode ? { type: selectedNode.type, id: selectedNode.entityId } : null
    return !source || source.type === 'canvas' ? null : { type: source.type, id: source.id }
  }, [entityId, entityType, selectedNode])
  const targetScope = JSON.stringify([connectedScope, connectionSource?.type, connectionSource?.id, selectedTargetType, targetQuery, targetRefresh])
  const currentTargets = currentGraph && targetResult?.projection === currentGraph && targetResult.scope === targetScope ? targetResult : null
  const targetChoices = useMemo(() => {
    const options = browser ? currentTargets?.options ?? [] : entityOptions.filter(option =>
      option.type === selectedTargetType && !(connectionSource && option.type === connectionSource.type && option.id === connectionSource.id))
    return options.map(option => ({ value: option.id, label: option.name }))
  }, [browser, connectionSource, currentTargets, entityOptions, selectedTargetType])
  const resolvedTargetEntityId = targetChoices.some(option => option.value === targetEntityId)
    ? targetEntityId : browser ? '' : targetChoices[0]?.value ?? ''

  useEffect(() => {
    if (!browser || !currentGraph || !connectionSource) return
    const controller = new AbortController()
    const guard = workspaceSessionGuard()
    setTargetError(null)
    const timer = window.setTimeout(() => {
      void readGraphTargets(vaultId, connectionSource, selectedTargetType, targetQuery, controller.signal)
        .then(result => {
          guard()
          controller.signal.throwIfAborted()
          setTargetResult({ projection: currentGraph, scope: targetScope, options: result.items.map(item => ({
            id: item.id, type: item.kind, name: item.title,
          })), partial: result.partial })
        }).catch(() => {
          if (!controller.signal.aborted) {
            try { guard(); setTargetError(targetScope) } catch { /* The old workspace retired. */ }
          }
        })
    }, targetQuery ? 200 : 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [browser, connectionSource, currentGraph, selectedTargetType, targetQuery, targetScope, vaultId])

  useEffect(() => {
    if (browser && !currentGraph) return
    if (selectedNodeId && !activeNodesById.has(selectedNodeId)) setSelectedNodeId(null)
  }, [activeNodesById, browser, currentGraph, selectedNodeId])

  useEffect(() => {
    if (!graphVisible || viewMode !== 'graph' || loadState === 'loading' || !containerRef.current) return
    const container = containerRef.current
    const update = () => {
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      setDimensions({ width: rect.width, height: rect.height })
      const current = viewBoxRef.current
      if (current.width === 900 && current.height === 620) applyViewBox({ x: 0, y: 0, width: rect.width, height: rect.height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(container)
    return () => observer.disconnect()
  }, [applyViewBox, graphVisible, loadState, viewMode])

  useEffect(() => {
    if (!graphVisible || viewMode !== 'graph' || dimensions.width === 0 || dimensions.height === 0) return
    if (animationFrameRef.current !== null) {
      window.cancelAnimationFrame(animationFrameRef.current)
      animationFrameRef.current = null
    }
    const previousNodes = new Map(layoutNodesRef.current.map((node) => [node.id, node]))
    const nodes: GraphNode[] = activeNodes.map((node) => {
      const previous = previousNodes.get(node.id)
      return { ...node, x: previous?.x, y: previous?.y, vx: previous?.vx, vy: previous?.vy }
    })
    const links = activeLinks.map((link) => ({ ...link, source: link.sourceKey, target: link.targetKey }))
    layoutNodesRef.current = nodes
    const nodesById = new Map(nodes.map(node => [node.id, node]))
    const renderedLinks: GraphEdge[] = links.map(link => ({ ...link, source: nodesById.get(link.sourceKey)!, target: nodesById.get(link.targetKey)! }))
    setSimNodes(nodes)
    setSimLinks(renderedLinks)
    let disposed = false
    let cameraInitialized = false
    let layoutSettled = false
    let localSimulation: ReturnType<typeof createGraphSimulation<GraphNode>> | null = null
    const schedulePaint = (settled = false) => {
      layoutSettled ||= settled
      if (disposed || animationFrameRef.current !== null || (layoutPausedRef.current && cameraInitialized)) return
      animationFrameRef.current = window.requestAnimationFrame(() => {
        animationFrameRef.current = null
        if (disposed) return
        if (autoFitRef.current && (!cameraInitialized || layoutSettled || graphNeedsExpansion(nodes, viewBoxRef.current))) {
          const fit = fitGraphViewport(nodes, dimensions.width, dimensions.height)
          if (fit) {
            applyViewBox(cameraInitialized && !layoutSettled ? expandGraphViewport(viewBoxRef.current, fit) : fit, false)
            cameraInitialized = true
          }
        }
        paintLayout(nodes, renderedLinks)
      })
    }
    const startLocal = () => {
      const simulation = createGraphSimulation(nodes, links, dimensions.width, dimensions.height)
      localSimulation = simulation
      if (reducedMotion) settleGraphSimulation(simulation)
      else simulation.on('tick', () => schedulePaint()).on('end', () => schedulePaint(true))
      schedulePaint(reducedMotion)
      if (layoutPausedRef.current) simulation.stop()
    }
    let worker: Worker | null = null
    if (nodes.length >= 200 && typeof Worker !== 'undefined') {
      try {
        worker = new Worker(new URL('../utils/graphLayout.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = ({ data }: MessageEvent<GraphLayoutFrame>) => {
          if (disposed || data.positions.length !== nodes.length * 4 || (layoutPausedRef.current && cameraInitialized)) return
          nodes.forEach((node, index) => {
            node.x = data.positions[index * 4]; node.y = data.positions[index * 4 + 1]
            node.vx = data.positions[index * 4 + 2]; node.vy = data.positions[index * 4 + 3]
          })
          schedulePaint(data.settled)
        }
        worker.onerror = (event) => {
          event.preventDefault()
          if (!disposed) { worker?.terminate(); worker = null; startLocal() }
        }
        worker.postMessage({ nodes, links, width: dimensions.width, height: dimensions.height, reducedMotion })
      } catch {
        worker?.terminate()
        worker = null
        startLocal()
      }
    } else startLocal()
    const control = (paused: boolean) => {
      if (disposed) return
      if (paused && cameraInitialized && animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }
      if (worker) worker.postMessage({ type: paused ? 'pause' : 'resume' })
      else if (paused) localSimulation?.stop()
      else if (!reducedMotion && localSimulation && localSimulation.alpha() > localSimulation.alphaMin()) localSimulation.restart()
    }
    layoutControlRef.current = control
    if (layoutPausedRef.current) control(true)
    return () => {
      disposed = true
      if (layoutControlRef.current === control) layoutControlRef.current = null
      worker?.terminate()
      localSimulation?.stop()
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current)
        animationFrameRef.current = null
      }
    }
  }, [activeLinks, activeNodes, applyViewBox, dimensions.height, dimensions.width, graphVisible, paintLayout, reducedMotion, viewMode])

  const recenter = () => {
    if (!dimensions.width || !dimensions.height) return
    autoFitRef.current = true
    const fit = fitGraphViewport(layoutNodesRef.current, dimensions.width, dimensions.height)
    if (fit) applyViewBox(fit)
  }

  const zoom = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    autoFitRef.current = false
    const current = viewBoxRef.current
    const xRatio = clientX === undefined ? 0.5 : (clientX - rect.left) / rect.width
    const yRatio = clientY === undefined ? 0.5 : (clientY - rect.top) / rect.height
    const fit = fitGraphViewport(layoutNodesRef.current, rect.width, rect.height)
    applyViewBox(zoomGraphViewport(current, rect, factor, { x: xRatio, y: yRatio }, fit?.width ?? rect.width))
  }, [applyViewBox])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg || !graphVisible || viewMode !== 'graph') return
    const handleWheel = (event: WheelEvent) => {
      if (!event.deltaY) return
      event.preventDefault()
      zoom(event.deltaY > 0 ? 1.12 : .88, event.clientX, event.clientY)
    }
    // React delegates wheel events passively; this surface owns wheel zoom.
    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => svg.removeEventListener('wheel', handleWheel)
  }, [activeNodes.length, graphVisible, loadState, viewMode, zoom])

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest('.graph-node'))) return
    autoFitRef.current = false
    setTooltip(null)
    event.currentTarget.setPointerCapture(event.pointerId)
    panRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, viewBox: viewBoxRef.current }
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const pan = panRef.current
    const rect = containerRef.current?.getBoundingClientRect()
    if (!pan) {
      if (!useBatchedLinks || event.pointerType === 'touch' || (event.target instanceof Element && event.target.closest('.graph-node'))) return
      const matrix = event.currentTarget.getScreenCTM()
      if (!matrix) return
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
      const link = hitGraphLink(paintedLinksRef.current, point.x, point.y, 4 / Math.hypot(matrix.a, matrix.b))
      setTooltip(link ? { text: edgeLabel(link.edgeType), x: event.clientX, y: event.clientY } : null)
      return
    }
    if (pan.pointerId !== event.pointerId || !rect) return
    applyViewBox({ ...pan.viewBox, x: pan.viewBox.x - (event.clientX - pan.x) * (pan.viewBox.width / rect.width), y: pan.viewBox.y - (event.clientY - pan.y) * (pan.viewBox.height / rect.height) })
  }

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (panRef.current?.pointerId !== event.pointerId) return
    panRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const openEntity = useCallback((node: Pick<GraphNode, 'type' | 'entityId'>, onFailure: (message: string) => void = setConnectionError) => {
    if (navigation?.blocked) return
    const request = ++openRequest.current
    const guard = workspaceSessionGuard(), selection = workspaceNavigationGuard()
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    nodeRequest.current?.abort()
    const controller = new AbortController()
    nodeRequest.current = controller
    void (async () => {
      if (navigation && !await navigation.requestLeave(origin)) return
      guard()
      if (request !== openRequest.current || !selection()) return
      if (browser) {
        invalidateBrowserEntities()
        await refreshGraphEntity(vaultId, node.type, node.entityId, controller.signal, true)
        guard()
        if (controller.signal.aborted || request !== openRequest.current || !selection()) return
      }
      const route = openGraphEntity(node.type, node.entityId, vaultId, location)
      setConnectionError(null)
      setIsFullscreen(false)
      navigate(route)
    })().catch(error => {
      if (request !== openRequest.current || controller.signal.aborted) return
      try { guard() } catch { return }
      onFailure(error instanceof Error ? error.message : 'Could not open this item.')
    })
  }, [browser, location, navigate, navigation, vaultId])

  const applyView = (view: SavedGraphView) => {
    const next = createDefaultFilters()
    for (const { value } of GRAPH_ENTITY_OPTIONS) next.entityTypes[value] = view.settings.kinds.includes(value)
    for (const { value } of GRAPH_EDGE_OPTIONS) next.edgeTypes[value] = view.settings.relations.includes(value)
    setSavedViewsVault(null)
    setSelectedNodeId(null)
    setSearchQuery('')
    setCommittedSearchQuery('')
    setIsTimelineMode(false)
    setFilters(next)
    setViewMode(view.settings.mode)
    void loadGraph()
  }

  const handleAddConnection = async () => {
    if (!connectionSource || !resolvedTargetEntityId) return
    setConnectionError(null)
    setIsCreatingConnection(true)
    try {
      if (browser) {
        const controller = new AbortController(), guard = workspaceSessionGuard(), selection = workspaceNavigationGuard()
        nodeRequest.current?.abort()
        nodeRequest.current = controller
        invalidateBrowserEntities()
        await loadEdgesByVault(vaultId)
        await refreshGraphEntity(vaultId, connectionSource.type, connectionSource.id, controller.signal, false)
        await refreshGraphEntity(vaultId, selectedTargetType, resolvedTargetEntityId, controller.signal, false)
        guard()
        if (!selection() || controller.signal.aborted || useWorkspaceStore.getState().activeVaultId !== vaultId) return
      }
      await createEdge(vaultId, connectionSource.type, connectionSource.id, selectedTargetType, resolvedTargetEntityId, selectedEdgeType)
      setTargetEntityId('')
      if (browser) setGraphRefresh(value => value + 1)
      else await loadGraph()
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
      if (browser) {
        const guard = workspaceSessionGuard(), selection = workspaceNavigationGuard()
        invalidateBrowserEntities()
        await loadEdgesByVault(vaultId)
        guard()
        if (!selection() || useWorkspaceStore.getState().activeVaultId !== vaultId) return
      }
      await deleteEdge(pendingEdgeDelete.edgeId, connectionSource?.type, connectionSource?.id, pendingEdgeDelete.revision)
      setPendingEdgeDelete(null)
      if (browser) setGraphRefresh(value => value + 1)
      else await loadGraph()
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : 'Could not remove the connection.')
      if (browser) {
        setPendingEdgeDelete(null)
        setGraphRefresh(value => value + 1)
      }
    } finally {
      setIsDeletingEdge(false)
    }
  }

  const connectionEditor = (
    <div className="graph-connection-editor">
      <h3>Add connection</h3>
      {!connectionSource && <p>Select a node to choose the source.</p>}
      <div className="graph-select-field"><span>Target type</span><ChoiceField ariaLabel="Connection target type" value={selectedTargetType} options={AUTHORED_GRAPH_ENTITY_OPTIONS} onValueChange={(value) => { setSelectedTargetType(value); setTargetEntityId(''); setTargetQuery('') }} /></div>
      {browser && connectionSource && <label className="graph-select-field">
        <span>Find target</span><input type="search" value={targetQuery} maxLength={120}
          onChange={event => { setTargetQuery(event.target.value); setTargetEntityId('') }} />
      </label>}
      {currentTargets?.partial && <p>Showing the first 50 targets. Search to narrow the list.</p>}
      {targetError === targetScope && <div role="alert">Targets could not be loaded. <button type="button"
        onClick={() => setTargetRefresh(value => value + 1)}>Retry targets</button></div>}
      <div className="graph-select-field"><span>Target</span><ChoiceField ariaLabel="Connection target" value={resolvedTargetEntityId} options={targetChoices} placeholder="Choose a target" onValueChange={setTargetEntityId} /></div>
      <div className="graph-select-field"><span>Relationship</span><ChoiceField ariaLabel="Connection type" value={selectedEdgeType} options={GRAPH_EDGE_OPTIONS} onValueChange={setSelectedEdgeType} /></div>
      {connectionError && <div className="research-error" role="alert">{connectionError}</div>}
      <button type="button" className="research-primary" onClick={() => void handleAddConnection()} disabled={!connectionSource || !resolvedTargetEntityId || isCreatingConnection}>{isCreatingConnection ? 'Adding...' : 'Add connection'}</button>
    </div>
  )

  const graphWorkspace = (
    <section className={`knowledge-graph-workspace ${isFullscreen ? 'is-fullscreen' : ''}`} data-density={activeNodes.length >= 200 ? 'large' : 'normal'} aria-label="Knowledge graph workspace">
      <header className="graph-workspace-header">
        <div><span className="research-eyebrow">Knowledge graph</span><h1>Connections</h1><p>{browser && !currentGraph ? (loadState === 'error' ? 'Relationship counts unavailable' : 'Checking relationships…') : `${activeNodes.length} entities, ${visibleEdges.length} visible relationships${currentGraph?.partial ? ' · Partial view' : ''}`}</p></div>
        <div className="graph-workspace-actions">
          <div className="graph-view-switch" role="group" aria-label="Graph view">
            <button type="button" aria-pressed={viewMode === 'graph'} onClick={() => setViewMode('graph')}><Network size={16} /> Graph</button>
            <button type="button" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}><List size={16} /> List</button>
          </div>
          <button ref={filterTriggerRef} type="button" className="research-icon-button" aria-label="Graph filters" aria-haspopup="dialog" aria-expanded={isFilterOpen} onClick={() => setIsFilterOpen((open) => !open)}><SlidersHorizontal size={17} /></button>
          {entityId && !isFullscreen && <button ref={graphTriggerRef} type="button" className="research-icon-button" aria-label="Open full graph" onClick={() => setIsFullscreen(true)}><Maximize2 size={17} /></button>}
          {isFullscreen && <button type="button" className="research-icon-button" aria-label="Close graph" onClick={() => { setIsFullscreen(false); window.setTimeout(() => graphTriggerRef.current?.focus(), 0) }}><X size={18} /></button>}
        </div>
      </header>

      <div className="graph-search-row"><Search size={16} aria-hidden="true" /><input ref={searchInputRef} aria-label="Search graph entities" placeholder="Search graph entities" value={searchQuery}
        onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
        onChange={event => {
          setSearchQuery(event.currentTarget.value)
          if (!composingSearch.current) setCommittedSearchQuery(event.currentTarget.value)
        }}
        onCompositionStart={() => { composingSearch.current = true }}
        onCompositionEnd={event => {
          composingSearch.current = false
          setSearchQuery(event.currentTarget.value)
          setCommittedSearchQuery(event.currentTarget.value)
        }}
      />{searchQuery && <button type="button" aria-label="Clear graph search" onClick={() => {
        composingSearch.current = false; setSearchQuery(''); setCommittedSearchQuery(''); searchInputRef.current?.focus()
      }}><X size={15} /></button>}</div>
      {loadState === 'error' && <div className="research-error graph-load-error" role="alert"><span>{loadError}</span><button type="button" onClick={() => void loadGraph()}>Retry</button></div>}
      {browser && !entityId && <div className="graph-tool-toolbar">
        {currentGraph && !isTimelineMode && <Dialog.Root open={pathVault === vaultId} onOpenChange={open => setPathVault(open ? vaultId : null)}>
          <Dialog.Trigger asChild><Button size="sm" variant="ghost">Relationship path</Button></Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="research-overlay graph-tool-overlay" />
            <Dialog.Content className="research-dialog graph-tool-dialog graph-path-dialog">
              <Dialog.Title>Relationship path</Dialog.Title>
              <Dialog.Description>Follow current links in either direction. Graph filters apply to every step.</Dialog.Description>
              <GraphPathPanel key={JSON.stringify([vaultId, filters])} vaultId={vaultId} projection={currentGraph}
                filters={filters} onOpen={(node, onFailure) => openEntity({ type: node.kind, entityId: node.id }, onFailure)} />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>}
        <Dialog.Root open={savedViewsVault === vaultId && !!currentGraph} onOpenChange={open => setSavedViewsVault(open && currentGraph ? vaultId : null)}>
          <Dialog.Trigger asChild><Button size="sm" variant="ghost" aria-disabled={!currentGraph}>Saved views</Button></Dialog.Trigger>
          {currentGraph && <Dialog.Portal>
            <Dialog.Overlay className="research-overlay graph-tool-overlay" />
            <Dialog.Content className="research-dialog graph-tool-dialog graph-saved-view-dialog">
              <Dialog.Title>Saved Graph views</Dialog.Title>
              <Dialog.Description>Save the map or list mode and your entity and relationship filters for this Vault.</Dialog.Description>
              <GraphSavedViews key={vaultId} vaultId={vaultId} onApply={applyView} settings={{ mode: viewMode,
                kinds: GRAPH_ENTITY_OPTIONS.map(item => item.value).filter(kind => filters.entityTypes[kind]),
                relations: GRAPH_EDGE_OPTIONS.map(item => item.value).filter(kind => filters.edgeTypes[kind]),
              }} />
            </Dialog.Content>
          </Dialog.Portal>}
        </Dialog.Root>
      </div>}

      <div className="graph-workspace-body" data-inspector={selectedNode ? 'open' : 'closed'}>
        <div className="graph-primary-view">
          {loadState === 'loading' && activeNodes.length === 0 ? <div className="research-center" role="status">Loading connections...</div> : null}
          {viewMode === 'graph' && loadState !== 'loading' ? <><div className="graph-stage" ref={containerRef} data-renderer={canvasAvailable && useBatchedLinks ? 'canvas' : 'svg'}>
            {useBatchedLinks && <canvas ref={canvasRef} className="graph-render-layer" aria-hidden="true" />}
            {activeNodes.length === 0 ? <div className="graph-empty"><Network size={26} /><strong>No entities to map</strong><span>Create content or adjust the filters.</span></div> : <svg ref={svgRef} aria-label="Interactive relationship map" role="group" onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerUp} onPointerLeave={() => setTooltip(null)}>
              <g className="graph-links">{useBatchedLinks ? !canvasAvailable && linkBatches.map(batch => <path key={batch.key} ref={element => { if (element) batchElementsRef.current.set(batch.key, element); else batchElementsRef.current.delete(batch.key) }} fill="none" pointerEvents="none" data-focused={batch.focused || undefined} data-muted={batch.muted || undefined} data-suggested={batch.suggested || undefined} />) : paintedLinkCandidates.map((link) => {
                const focused = focusedNodeIds.has(link.sourceKey) || focusedNodeIds.has(link.targetKey)
                return <GraphConnector key={link.id} link={link} focused={hasGraphFocus && focused} muted={hasGraphFocus && !focused} register={registerLink} onTooltip={setTooltip} />
              })}</g>
              <g className="graph-nodes">{simNodes.filter(node => !browser || activeNodesById.get(node.id)?.name === node.name).map((node) => {
                const selected = selectedNodeId === node.id
                const hovered = hoveredNode === node.id
                const showLabel = activeNodes.length <= 40 || selected || hovered || Boolean(normalizedSearchQuery && focusedNodeIds.size <= 20 && focusedNodeIds.has(node.id))
                return <GraphEntity key={node.id} node={node} selected={selected} muted={hasGraphFocus && !highlightedNodeIds.has(node.id) && !hovered} showLabel={showLabel} register={registerNode} registerLabel={registerLabel} onHover={setHoveredNode} onTooltip={setTooltip} onSelect={setSelectedNodeId} onOpen={openEntity} />
              })}</g>
            </svg>}
          </div><div className="graph-map-footer">
            <div className="graph-stage-tools" role="group" aria-label="Graph viewport controls"><Tooltip content="Zoom in"><button type="button" onClick={() => zoom(0.82)} aria-label="Zoom in"><ZoomIn size={16} /></button></Tooltip><Tooltip content="Zoom out"><button type="button" onClick={() => zoom(1.2)} aria-label="Zoom out"><ZoomOut size={16} /></button></Tooltip><Tooltip content="Recenter graph"><button type="button" onClick={recenter} aria-label="Recenter graph"><Focus size={16} /></button></Tooltip></div>
            <div className="graph-legend" role="group" aria-label="Graph legend">{(browser ? GRAPH_ENTITY_OPTIONS : AUTHORED_GRAPH_ENTITY_OPTIONS).map((option) => <span key={option.value}><i style={{ background: nodeFill(option.value) }} />{option.label}</span>)}<span><b /> Explicit</span><span><b className="is-suggested" /> Suggested</span></div>
          </div></> : null}

          {viewMode === 'list' && loadState !== 'loading' ? <div className="graph-list-view" aria-label="Knowledge graph entities">
            {filteredListNodes.length === 0 ? <div className="graph-empty"><Search size={24} /><strong>No matching entities</strong><span>Try another search or adjust the filters.</span></div> : filteredListNodes.map((node) => <button key={node.id} type="button" className="graph-list-row" data-selected={node.id === selectedNodeId || undefined} onClick={() => setSelectedNodeId(node.id)}><i style={{ background: nodeFill(node.type) }} /><span><strong>{node.name}</strong><small>{entityLabel(node.type)}</small></span><em>{node.degree} {node.degree === 1 ? 'connection' : 'connections'}</em><ChevronRight size={16} /></button>)}
          </div> : null}
        </div>

        {selectedNode && <aside className="graph-inspector" aria-label="Selected entity details">
          <div className="graph-inspector-heading"><span>Selected entity</span><button type="button" aria-label="Close entity details" onClick={() => setSelectedNodeId(null)}><X size={16} /></button></div>
          <div className="graph-entity-summary"><i style={{ background: nodeFill(selectedNode.type) }} /><div><h2>{selectedNode.name}</h2><p>{entityLabel(selectedNode.type)}</p></div></div>
          <button type="button" className="research-secondary graph-open-entity" onClick={() => openEntity(selectedNode)}>Open {selectedNode.type === 'canvas' ? 'Canvas' : entityLabel(selectedNode.type).replace(/s$/, '')}<ChevronRight size={16} /></button>
          <section className="graph-inspector-section"><h3>Connections <span>{selectedConnections.length}</span></h3>{selectedConnections.length === 0 ? <p>No visible relationships.</p> : selectedConnections.map((edge) => {
            const source = edge.source_entity_type === selectedNode.type && edge.source_entity_id === selectedNode.entityId; const otherType = (source ? edge.target_entity_type : edge.source_entity_type) as GraphEntityType; const otherId = source ? edge.target_entity_id : edge.source_entity_id; const otherName = resolveEntityName(otherType, otherId)
            return <div className="graph-inspector-connection" key={edge.id}><div><strong>{otherName}</strong><span>{edge.derived ? 'Canvas reference' : edgeLabel(edge.edge_type as GraphEdgeType)} / {source ? 'outgoing' : 'incoming'}</span></div>{!edge.derived && (!browser || edge.hlc_timestamp) && <button type="button" aria-label={`Remove connection to ${otherName}`} onClick={() => setPendingEdgeDelete({ edgeId: edge.id, targetName: otherName, revision: edge.hlc_timestamp })}><X size={14} /></button>}</div>
          })}</section>
          {connectionEditor}
        </aside>}
      </div>

      {browser && !entityId && currentGraph && <div className="graph-history-toolbar">
        <Button size="sm" variant="ghost" aria-expanded={historyVault === vaultId}
          onClick={() => setHistoryVault(current => current === vaultId ? null : vaultId)}>Graph checkpoints</Button>
        {historyVault === vaultId && vaultId && <GraphHistoryPanel key={vaultId} projection={currentGraph} vaultId={vaultId} />}
      </div>}
      <footer className="graph-timeline"><div><strong>{isTimelineMode && replayTimestamp ? new Date(replayTimestamp).toLocaleString() : 'Current graph'}</strong><span>{browser ? 'Canvas references appear in the current view.' : 'Filter current links by creation date.'}</span></div><label><span>Historical filter</span><input type="checkbox" checked={isTimelineMode} disabled={!timelineBounds} onChange={(event) => { setIsTimelineMode(event.target.checked); if (event.target.checked) setTimelineValue(100) }} /></label><input aria-label="Knowledge graph creation timeline" type="range" min={0} max={100} value={timelineValue} disabled={!isTimelineMode || !timelineBounds} onChange={(event) => setTimelineValue(Number(event.target.value))} /></footer>
      {isFilterOpen && <KnowledgeGraphFilters filters={filters} includeCanvases={browser} layer={isFullscreen ? 'command' : 'sheet'} onToggleEntityType={(type) => setFilters((current) => ({ ...current, entityTypes: { ...current.entityTypes, [type]: !current.entityTypes[type] } }))} onToggleEdgeType={(type) => setFilters((current) => ({ ...current, edgeTypes: { ...current.edgeTypes, [type]: !current.edgeTypes[type] } }))} onReset={() => setFilters(createDefaultFilters())} onClose={() => setIsFilterOpen(false)} restoreFocus={() => filterTriggerRef.current?.focus()} />}
      {tooltip && (!browser || currentGraph) && <div className="graph-tooltip" style={{ left: tooltip.x + 12, top: tooltip.y + 12 }}>{tooltip.text}</div>}
    </section>
  )

  const confirmDialog = pendingEdgeDelete && (!browser || currentGraph?.links.some(link => link.id === pendingEdgeDelete.edgeId && link.origin === 'authored')) ? <ConfirmDialog title={`Remove connection to "${pendingEdgeDelete.targetName}"?`} body="This removes the relationship. The connected items remain unchanged." confirmLabel="Remove" isDanger isBusy={isDeletingEdge} onCancel={() => setPendingEdgeDelete(null)} onConfirm={() => void confirmEdgeDelete()} /> : null
  if (!entityId) return <>{graphWorkspace}{confirmDialog}</>

  return <>
    <section className="entity-connections">
      <div className="entity-connections-heading">
        <div><h3>Connections</h3><span>{relevantEdges.length}</span></div>
        <Button ref={graphTriggerRef} variant="ghost" size="sm" className="entity-graph-open" onClick={() => setIsFullscreen(true)}>
          <Network size={15} aria-hidden="true" /><span>Open graph</span>
        </Button>
      </div>
      {loadState === 'error' && <div className="research-error" role="alert"><span>{loadError}</span><button type="button" onClick={() => void loadGraph()}>Retry connections</button></div>}
      {loadState === 'loading' && <p role="status">Loading connections...</p>}
      <div className="entity-connection-list">{relevantEdges.length === 0 ? loadState === 'ready' && <p>No connections yet.</p> : relevantEdges.map((edge) => {
        const source = edge.source_entity_type === entityType && edge.source_entity_id === entityId; const otherType = (source ? edge.target_entity_type : edge.source_entity_type) as GraphEntityType; const otherId = source ? edge.target_entity_id : edge.source_entity_id; const otherName = resolveEntityName(otherType, otherId)
        return <div key={edge.id}><i style={{ background: nodeFill(otherType) }} /><span><strong>{otherName}</strong><small>{edge.derived ? 'Canvas reference' : edgeLabel(edge.edge_type as GraphEdgeType)} / {source ? 'outgoing' : 'incoming'}</small></span>{!edge.derived && (!browser || edge.hlc_timestamp) && <button type="button" aria-label={`Remove connection to ${otherName}`} onClick={() => setPendingEdgeDelete({ edgeId: edge.id, targetName: otherName, revision: edge.hlc_timestamp })}><X size={14} /></button>}</div>
      })}</div>
      {connectionEditor}
    </section>
    {isFullscreen && graphWorkspace}
    {confirmDialog}
  </>
}
