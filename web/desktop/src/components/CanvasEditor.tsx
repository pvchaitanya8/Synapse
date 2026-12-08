import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
} from 'react'
import { useNavigate } from 'react-router-dom'
import {
  addEdge,
  Controls,
  Handle,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type Viewport,
} from '@xyflow/react'
import { saveWorkspaceImage } from '../platform/fileUploads'
import { getStroke } from 'perfect-freehand'
import { pointNearPolyline, resolveInkColor, screenToInk } from '../canvas/inkCoordinates'
import { InkPreviewInvalidation } from '../canvas/inkPreview'
import { exportElementToPng } from '../canvas/exportPng'
import {
  changedCanvasGeometry,
  hasCanvasGeometryChanges,
  type CanvasGeometryPatch,
} from '../canvas/nodePersistence'
import {
  applyCanvasSnapshot,
  canvasSnapshotsEqual,
  createCanvasSnapshot,
  type CanvasHistoryEntry,
  type CanvasHistorySnapshot,
} from '../canvas/history'
import { DrawingNode, type DrawingNodeData, type DrawingPath } from '../canvas/nodes/DrawingNode'
import { EREntityNode, type EREntityNodeData } from '../canvas/nodes/EREntityNode'
import {
  DEFAULT_ER_ENTITY,
  DEFAULT_ER_RELATIONSHIP,
  cardinalityLabel,
  parseERRelationship,
  type EREntity,
  type ERRelationship,
} from '../canvas/nodes/erTypes'
import { ImageNode, type ImageNodeData } from '../canvas/nodes/ImageNode'
import { parseImageNodePayload } from '../canvas/nodes/imageTypes'
import {
  PageReferenceNode,
  type PageReferenceNodeData,
} from '../canvas/nodes/PageReferenceNode'
import { parsePageReferencePayload } from '../canvas/nodes/pageReferenceTypes'
import { canvasReferencesPath, resolveCanvasDestination, useCanvasReferences } from '../canvas/useCanvasReferences'
import { ShapeNode, type ShapeNodeData } from '../canvas/nodes/ShapeNode'
import { getShapeKind, type ShapeKind } from '../canvas/nodes/shapeTypes'
import { SectionNode, type SectionNodeData } from '../canvas/nodes/SectionNode'
import { parseSectionNodeProperties } from '../canvas/nodes/sectionTypes'
import { generateHlc, useWorkspaceStore } from '../store/workspaceStore'
import { useAuthStore } from '../store/authStore'
import { isDesktop } from '../platform/runtime'
import { browserSessionGuard } from '../platform/browserSession'
import type { CanvasEdge, CanvasNode, Page } from '../types/workspace'
import { isTypingTarget } from '../utils/shortcuts'
import ConfirmDialog from './ConfirmDialog'
import { ActionMenu } from './ui/ContextMenu'
import { IconButton } from './ui/IconButton'
import { Database, PenLine, Highlighter, Eraser, Undo2, StickyNote, Type, ImagePlus, Group } from './ui/icons'

type CanvasFlowNodeData = Record<string, unknown> & {
  node: CanvasNode
  onContentBlur: (nodeId: string, nextContent: string) => void
}

function pageReferenceRevision(nodes: CanvasNode[]): string {
  return JSON.stringify(nodes.filter(node => node.node_type === 'page_reference')
    .map(node => [node.id, parsePageReferencePayload(node)?.pageId] as const)
    .sort(([left], [right]) => left.localeCompare(right)))
}

type CanvasFlowNode = Node<
  CanvasFlowNodeData | DrawingNodeData | EREntityNodeData | ShapeNodeData | ImageNodeData | PageReferenceNodeData | SectionNodeData
>
type CanvasFlowEdge = Edge
type TextNodeVariant = 'sticky' | 'text'
type CanvasToolbarMode = 'draw' | 'tools'
type CanvasCreatableNodeType = 'sticky' | 'text' | 'drawing' | 'er_entity'

type PendingCanvasSelectionDelete = {
  nodeIds: string[]
  edgeIds: string[]
  returnFocus: HTMLElement | null
}
type DrawingTool = 'pen' | 'highlighter' | 'eraser'
type StrokeData = { points: number[][], color: string, width: number, tool: Exclude<DrawingTool, 'eraser'> }
type DrawingCommitPayload = {
  targetNodeId?: string
  paths: DrawingPath[]
  bounds: { width: number; height: number }
  origin?: { x: number; y: number }
}
type ActiveDrawingEdit = {
  node: CanvasNode
  paths: DrawingPath[]
  bounds: { width: number; height: number }
}
type ImageUploadPayload = {
  src: string
  fileName: string
  alt: string
}
type NodeBounds = { minX: number; minY: number; maxX: number; maxY: number }

const SUPPORTED_IMAGE_TYPES = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp'])
const SUPPORTED_IMAGE_ACCEPT = 'image/avif,image/gif,image/jpeg,image/png,image/webp'
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeNodeType(nodeType: string): 'sticky' | 'text' | 'shape' | 'drawing' | 'image' | 'page_reference' | 'section' | 'er_entity' | 'unsupported' {
  if (
    nodeType === 'sticky' ||
    nodeType === 'text' ||
    nodeType === 'shape' ||
    nodeType === 'drawing' ||
    nodeType === 'image' ||
    nodeType === 'page_reference' ||
    nodeType === 'section' ||
    nodeType === 'er_entity'
  ) {
    return nodeType
  }
  return 'unsupported'
}

function toEdgeType(edgeStyle: string): string {
  if (edgeStyle === 'step') {
    return 'step'
  }
  return 'smoothstep'
}

function createNewCanvasNode(
  canvasId: string,
  type: CanvasCreatableNodeType | 'shape' | 'image' | 'page_reference' | 'section' = 'sticky',
  shapeKind: ShapeKind = 'rectangle',
  properties: string | null = type === 'shape' ? JSON.stringify({ kind: shapeKind }) : null,
): CanvasNode {
  const timestamp = nowIso()
  const isLinearShape = type === 'shape' && (shapeKind === 'arrow' || shapeKind === 'line')
  const isImage = type === 'image'
  const isReference = type === 'page_reference'
  const isSection = type === 'section'
  const isEREntity = type === 'er_entity'
  const normalizedProperties = isEREntity
    ? JSON.stringify({ schemaVersion: 1, entity: DEFAULT_ER_ENTITY })
    : properties
  return {
    id: crypto.randomUUID(),
    canvas_id: canvasId,
    node_type: type,
    content: type === 'drawing'
      ? JSON.stringify({ schemaVersion: 1, paths: [], bounds: { width: 240, height: 140 } })
      : isSection ? 'Section' : isEREntity ? DEFAULT_ER_ENTITY.name : '',
    content_hash: '',
    position_x: 120,
    position_y: 120,
    width: isEREntity ? 360 : isSection ? 360 : isImage ? 320 : isReference ? 240 : type === 'shape' ? (isLinearShape ? 260 : 220) : 240,
    height: isEREntity ? 200 : isSection ? 240 : isImage ? 220 : isReference ? 132 : type === 'shape' ? (isLinearShape ? 80 : 140) : 140,
    color: null,
    properties: normalizedProperties,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

function placeNewCanvasNode(node: CanvasNode, existingNodeCount: number): CanvasNode {
  const column = existingNodeCount % 3
  const row = Math.floor(existingNodeCount / 3)
  return {
    ...node,
    position_x: 120 + column * 400,
    position_y: 120 + row * 260,
  }
}

function validateImageFile(file: File): string | null {
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
    return 'Use a PNG, JPG, GIF, WebP, or AVIF image.'
  }
  if (file.size === 0) {
    return 'The selected image is empty.'
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return 'The selected image exceeds the 25 MB limit.'
  }
  return null
}

function parseDrawingContent(content: string, width: number, height: number): Pick<ActiveDrawingEdit, 'paths' | 'bounds'> {
  try {
    const parsed = JSON.parse(content) as { paths?: DrawingPath[]; bounds?: { width: number; height: number } }
    return {
      paths: Array.isArray(parsed.paths) ? parsed.paths : [],
      bounds: parsed.bounds ?? { width, height },
    }
  } catch {
    return { paths: [], bounds: { width, height } }
  }
}

const nodeShellVariantClasses: Record<TextNodeVariant, string> = {
  sticky: 'bg-[var(--bg-surface-2)] border-[var(--border-panel)]',
  text: 'bg-transparent border-[var(--border-subtle)]',
}

const nodeTextareaClasses =
  'h-full min-h-[5rem] w-full resize-none rounded-[calc(var(--radius-md)-2px)] border border-transparent bg-transparent p-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-blue-bright)]'

const toolbarButtonBaseClasses =
  'flex h-8 items-center justify-center rounded-[var(--radius-pill)] px-3 text-sm font-medium transition-colors'

function getToolbarButtonClasses(isActive = false): string {
  return `${toolbarButtonBaseClasses} ${
    isActive
      ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)] shadow-[var(--glow-blue)]'
      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]'
  }`
}

const BaseTextNode = memo(
  ({ data, variant }: NodeProps<Node<CanvasFlowNodeData>> & { variant: TextNodeVariant }) => (
    <div
      className={`h-full w-full rounded-[var(--radius-md)] border p-2 shadow-sm transition-colors ${nodeShellVariantClasses[variant]}`}
    >
      <NodeResizer
        minWidth={120}
        minHeight={80}
        lineClassName="!border-[var(--border-panel)]"
        handleClassName="!h-2 !w-2 !rounded-full !border-2 !border-[var(--bg-surface-1)] !bg-[var(--accent-blue-bright)] !transition-colors"
      />
      <Handle
        type="target"
        position={Position.Top}
        className="!h-2 !w-2 !border-2 !border-[var(--bg-surface-1)] !bg-[var(--accent-blue-bright)]"
      />
      <textarea
        key={`${data.node.id}:${data.node.content}`}
        defaultValue={data.node.content}
        onBlur={(event) => data.onContentBlur(data.node.id, event.currentTarget.value)}
        className={nodeTextareaClasses}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        className="!h-2 !w-2 !border-2 !border-[var(--bg-surface-1)] !bg-[var(--accent-blue-bright)]"
      />
    </div>
  ),
)
BaseTextNode.displayName = 'BaseTextNode'

const StickyNode = memo((props: NodeProps<Node<CanvasFlowNodeData>>) => <BaseTextNode {...props} variant="sticky" />)
const TextNode = memo((props: NodeProps<Node<CanvasFlowNodeData>>) => <BaseTextNode {...props} variant="text" />)
StickyNode.displayName = 'StickyNode'
TextNode.displayName = 'TextNode'

const nodeTypes: NodeTypes = {
  unsupported: ({ data }: NodeProps<Node<CanvasFlowNodeData>>) => <div className="canvas-unsupported-node"><strong>Unsupported object</strong><p>{data.node.node_type}</p><span>Update Synapse to edit this object.</span></div>,
  sticky: StickyNode,
  text: TextNode,
  shape: ShapeNode,
  drawing: DrawingNode,
  er_entity: EREntityNode,
  image: ImageNode,
  page_reference: PageReferenceNode,
  section: SectionNode,
}

function readNodeProperties(node: CanvasNode): Record<string, unknown> {
  if (!node.properties) {
    return {}
  }

  try {
    const parsed: unknown = JSON.parse(node.properties)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function withNodeProperties(node: CanvasNode, properties: Record<string, unknown>): CanvasNode {
  return {
    ...node,
    properties: JSON.stringify(properties),
    hlc_timestamp: generateHlc(),
    updated_at: nowIso(),
  }
}

function relationshipLabel(edge: CanvasEdge): string | undefined {
  if (!edge.properties) return edge.label ?? undefined
  const { raw, relationship } = parseERRelationship(edge.properties)
  if (!('relationship' in raw)) return edge.label ?? undefined
  const relation = edge.label?.trim() || 'relates to'
  return `${cardinalityLabel(relationship.sourceCardinality)}  ${relation}  ${cardinalityLabel(relationship.targetCardinality)}`
}

function getSectionChildIds(sectionNode: CanvasNode): string[] {
  return parseSectionNodeProperties(readNodeProperties(sectionNode)).childIds ?? []
}

function getNodesBounds(nodesToMeasure: CanvasNode[]): NodeBounds | null {
  if (!nodesToMeasure.length) {
    return null
  }

  return nodesToMeasure.reduce<NodeBounds>(
    (bounds, node) => ({
      minX: Math.min(bounds.minX, node.position_x),
      minY: Math.min(bounds.minY, node.position_y),
      maxX: Math.max(bounds.maxX, node.position_x + node.width),
      maxY: Math.max(bounds.maxY, node.position_y + node.height),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  )
}

function getSvgPathFromStroke(stroke: number[][]): string {
  if (!stroke.length) return ''
  const d = stroke.reduce(
    (acc, [x0, y0], index, points) => {
      const [x1, y1] = points[(index + 1) % points.length]
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2)
      return acc
    },
    ['M', ...stroke[0], 'Q'],
  )
  d.push('Z')
  return d.join(' ')
}

function getDrawingPathFromStroke(stroke: StrokeData, originX: number, originY: number): DrawingPath {
  const localPoints = stroke.points.map(([x, y, pressure]) => [x - originX, y - originY, pressure])
  return {
    d: getSvgPathFromStroke(
      getStroke(localPoints, { size: stroke.width, thinning: 0.5, smoothing: 0.5, streamline: 0.5, simulatePressure: false }),
    ),
    stroke: stroke.color,
    strokeWidth: stroke.width,
    opacity: stroke.tool === 'highlighter' ? 0.38 : 1,
    tool: stroke.tool,
    points: localPoints,
  }
}

function hasPointNearPath(points: number[][] | undefined, localPoint: number[], radius: number): boolean {
  if (!points) return false
  return pointNearPolyline(points, localPoint, radius)
}

function getStrokeBounds(strokes: StrokeData[]) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const stroke of strokes) {
    for (const [x, y] of stroke.points) {
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  return { minX, minY, maxX, maxY }
}

function CanvasDrawLayer({
  onCommit,
  isDrawMode,
  editingDrawing,
}: {
  onCommit: (payload: DrawingCommitPayload) => void
  isDrawMode: boolean
  editingDrawing: ActiveDrawingEdit | null
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const baseCanvasRef = useRef<HTMLCanvasElement>(null)
  const currentStroke = useRef<number[][]>([])
  const pointerId = useRef<number | null>(null)
  const frame = useRef<number | null>(null)
  const [previewInvalidation] = useState(() => new InkPreviewInvalidation())
  const viewport = useViewport()
  const editOrigin = useMemo(
    () =>
      editingDrawing
        ? {
            x: editingDrawing.node.position_x,
            y: editingDrawing.node.position_y,
          }
        : null,
    [editingDrawing],
  )
  const [tool, setTool] = useState<DrawingTool>('pen')
  const [strokeColor, setStrokeColor] = useState('var(--accent-blue-bright)')
  const [strokeWidth, setStrokeWidth] = useState(4)
  const [strokes, setStrokes] = useState<StrokeData[]>([])
  const [committedPaths, setCommittedPaths] = useState<DrawingPath[]>(() => editingDrawing?.paths ?? [])
  const [history, setHistory] = useState<Array<{ paths: DrawingPath[]; strokes: StrokeData[] }>>([])

  const prepareContext = useCallback((canvas: HTMLCanvasElement, preview = false) => {
    const rect = canvas.getBoundingClientRect()
    const ratio = window.devicePixelRatio || 1
    const width = Math.max(1, Math.round(rect.width * ratio))
    const height = Math.max(1, Math.round(rect.height * ratio))
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height }
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    if (preview) previewInvalidation.clear(ctx, viewport, ratio)
    else {
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
    }
    ctx.setTransform(ratio * viewport.zoom, 0, 0, ratio * viewport.zoom, ratio * viewport.x, ratio * viewport.y)
    return ctx
  }, [previewInvalidation, viewport])

  const paintPreview = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = prepareContext(canvas, true)
    if (!ctx || !currentStroke.current.length) return
    if (tool === 'eraser') {
      const [x, y] = currentStroke.current[currentStroke.current.length - 1]
      ctx.globalAlpha = 1
      ctx.strokeStyle = resolveInkColor('var(--text-primary)', canvas)
      ctx.lineWidth = 1 / viewport.zoom
      ctx.beginPath()
      ctx.arc(x, y, 16 / viewport.zoom, 0, Math.PI * 2)
      ctx.stroke()
      previewInvalidation.remember([[x, y]], 16.5 / viewport.zoom)
      return
    }
    const width = tool === 'highlighter' ? Math.max(strokeWidth, 12) : strokeWidth
    const outline = getStroke(currentStroke.current, { size: width, thinning: .5, smoothing: .5, streamline: .5, simulatePressure: false })
    const path = getSvgPathFromStroke(outline)
    ctx.globalAlpha = tool === 'highlighter' ? .38 : 1
    ctx.fillStyle = resolveInkColor(strokeColor, canvas)
    ctx.fill(new Path2D(path))
    previewInvalidation.remember(outline)
  }, [prepareContext, previewInvalidation, strokeColor, strokeWidth, tool, viewport.zoom])

  const schedulePreview = useCallback(() => {
    if (frame.current !== null) return
    frame.current = requestAnimationFrame(() => { frame.current = null; paintPreview() })
  }, [paintPreview])

  useEffect(() => {
    const canvas = baseCanvasRef.current
    if (!canvas) return
    const paint = () => {
      previewInvalidation.invalidate()
      const ctx = prepareContext(canvas)
      if (!ctx) return
      if (editOrigin) {
        ctx.save()
        ctx.translate(editOrigin.x, editOrigin.y)
        for (const path of committedPaths) {
          ctx.globalAlpha = path.opacity ?? 1
          ctx.fillStyle = resolveInkColor(path.stroke, canvas)
          ctx.fill(new Path2D(path.d))
        }
        ctx.restore()
      }
      for (const stroke of strokes) {
        const path = getDrawingPathFromStroke(stroke, 0, 0)
        ctx.globalAlpha = path.opacity ?? 1
        ctx.fillStyle = resolveInkColor(stroke.color, canvas)
        ctx.fill(new Path2D(path.d))
      }
      schedulePreview()
    }
    paint()
    const resize = new ResizeObserver(paint)
    resize.observe(canvas)
    const theme = new MutationObserver(paint)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-appearance', 'data-design'] })
    return () => { resize.disconnect(); theme.disconnect() }
  }, [committedPaths, editOrigin, prepareContext, previewInvalidation, schedulePreview, strokes])

  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current) }, [])

  const pushHistory = useCallback(() => {
    setHistory((items) => [...items, { paths: committedPaths, strokes }])
  }, [committedPaths, strokes])

  const handleUndo = useCallback(() => {
    setHistory((items) => {
      const previous = items[items.length - 1]
      if (!previous) return items
      setCommittedPaths(previous.paths)
      setStrokes(previous.strokes)
      return items.slice(0, -1)
    })
  }, [])

  const readPointer = (event: PointerEvent<HTMLCanvasElement> | globalThis.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect()
    const [x, y] = screenToInk(event.clientX - rect.left, event.clientY - rect.top, viewport)
    return [x, y, event.pointerType === 'pen' ? Math.max(.05, event.pressure) : .5]
  }

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawMode || pointerId.current !== null || event.button !== 0) return
    event.preventDefault()
    pointerId.current = event.pointerId
    event.currentTarget.setPointerCapture(event.pointerId)
    currentStroke.current = [readPointer(event)]
    schedulePreview()
  }

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerId !== pointerId.current) return
    const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? []
    for (const sample of coalesced.length ? coalesced : [event.nativeEvent]) currentStroke.current.push(readPointer(sample))
    schedulePreview()
  }

  const eraseAtPoints = useCallback((points: number[][]) => {
    pushHistory()
    const radius = 16 / viewport.zoom
    if (editOrigin) {
      const localPoints = points.map(([x, y, pressure]) => [x - editOrigin.x, y - editOrigin.y, pressure])
      setCommittedPaths((paths) =>
        paths.filter((path) => !localPoints.some((point) => hasPointNearPath(path.points, point, radius))),
      )
    }
    setStrokes((items) =>
      items.filter((stroke) =>
        !points.some(point => pointNearPolyline(stroke.points, point, radius)),
      ),
    )
  }, [editOrigin, pushHistory, viewport.zoom])

  const handlePointerUp = (event: PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerId !== pointerId.current) return
    const points = currentStroke.current
    currentStroke.current = []
    pointerId.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    if (tool === 'eraser') eraseAtPoints(points)
    else {
      pushHistory()
      setStrokes(items => [...items, { points, color: strokeColor, width: tool === 'highlighter' ? Math.max(strokeWidth, 12) : strokeWidth, tool }])
    }
    schedulePreview()
  }

  const cancelPointer = () => { currentStroke.current = []; pointerId.current = null; schedulePreview() }

  const handleDone = () => {
    if (editingDrawing && editOrigin) {
      const newPaths = strokes.map((stroke) => getDrawingPathFromStroke(stroke, editOrigin.x, editOrigin.y))
      const localBounds = strokes.length > 0
        ? getStrokeBounds(strokes.map((stroke) => ({
            ...stroke,
            points: stroke.points.map(([x, y, pressure]) => [x - editOrigin.x, y - editOrigin.y, pressure]),
          })))
        : null
      onCommit({
        targetNodeId: editingDrawing.node.id,
        paths: [...committedPaths, ...newPaths],
        bounds: {
          width: Math.max(editingDrawing.bounds.width, localBounds ? localBounds.maxX + 20 : editingDrawing.bounds.width),
          height: Math.max(editingDrawing.bounds.height, localBounds ? localBounds.maxY + 20 : editingDrawing.bounds.height),
        },
      })
      return
    }

    if (strokes.length === 0) {
      onCommit({ paths: [], bounds: { width: 0, height: 0 } })
      return
    }

    const bounds = getStrokeBounds(strokes)
    const origin = { x: bounds.minX - 10, y: bounds.minY - 10 }
    const drawingBounds = {
      width: Math.max(100, bounds.maxX - bounds.minX + 20),
      height: Math.max(100, bounds.maxY - bounds.minY + 20),
    }
    onCommit({
      paths: strokes.map((stroke) => getDrawingPathFromStroke(stroke, origin.x, origin.y)),
      bounds: drawingBounds,
      origin,
    })
  }

  if (!isDrawMode) return null

  const colors = [
    'var(--accent-blue-bright)',
    'var(--color-success)',
    'var(--color-warning)',
    'var(--color-danger)',
    'var(--text-primary)',
    'var(--text-secondary)',
  ]

  return (
    <>
      <canvas ref={baseCanvasRef} aria-hidden="true" className="absolute inset-0" style={{ width: '100%', height: '100%', pointerEvents: 'none', zIndex: 9 }} />
      <canvas
        ref={canvasRef}
        style={{ pointerEvents: 'all', touchAction: 'none', width: '100%', height: '100%', zIndex: 10 }}
        className="absolute inset-0"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelPointer}
        aria-label="Drawing surface"
      />
      <div className="canvas-ink-toolbar" role="toolbar" aria-label="Ink tools" data-canvas-export-exclude="true">
        <IconButton icon={PenLine} label="Pen" onClick={() => setTool('pen')} selected={tool === 'pen'} />
        <IconButton icon={Highlighter} label="Highlighter" onClick={() => setTool('highlighter')} selected={tool === 'highlighter'} />
        <IconButton icon={Eraser} label="Eraser" onClick={() => setTool('eraser')} selected={tool === 'eraser'} />
        <div className="text-[var(--text-muted)]">|</div>
        <div className="flex gap-2">
          {colors.map((color) => (
            <button
              key={color}
              type="button"
              onClick={() => setStrokeColor(color)}
              className={`h-5 w-5 rounded-full border-2 ${
                strokeColor === color
                  ? 'border-[var(--bg-surface-1)] shadow-[0_0_0_1px_var(--text-primary)]'
                  : 'border-transparent'
              }`}
              style={{ backgroundColor: color }}
              aria-label={`Set stroke color ${color}`}
            />
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-[var(--text-primary)]">
          Width
          <input
            type="range"
            min={1}
            max={18}
            value={strokeWidth}
            onChange={(event) => setStrokeWidth(Number(event.target.value))}
            className="w-20"
          />
        </label>
        <IconButton icon={Undo2} label="Undo stroke" onClick={handleUndo} disabled={history.length === 0} />
        <button
          type="button"
          onClick={handleDone}
          className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1 text-sm font-semibold text-[var(--text-primary)]"
        >
          Done
        </button>
      </div>
    </>
  )
}

function CanvasEditorInner() {
  const navigate = useNavigate()
  const browser = !isDesktop()
  const userId = useAuthStore(state => state.user?.id)
  const activeVaultId = useWorkspaceStore(state => state.activeVaultId)
  const vaults = useWorkspaceStore(state => state.vaults)
  const activeCanvasId = useWorkspaceStore((state) => state.activeCanvasId)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvasNodes = useWorkspaceStore((state) => state.canvasNodes)
  const canvasEdges = useWorkspaceStore((state) => state.canvasEdges)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const upsertCanvasNode = useWorkspaceStore((state) => state.upsertCanvasNode)
  const upsertCanvasEdge = useWorkspaceStore((state) => state.upsertCanvasEdge)
  const deleteCanvasNode = useWorkspaceStore((state) => state.deleteCanvasNode)
  const deleteCanvasEdge = useWorkspaceStore((state) => state.deleteCanvasEdge)
  const applyCanvasOperation = useWorkspaceStore((state) => state.applyCanvasOperation)
  const updateCanvasViewport = useWorkspaceStore((state) => state.updateCanvasViewport)

  const [toolbarMode, setToolbarMode] = useState<CanvasToolbarMode>('draw')
  const [isDrawMode, setIsDrawMode] = useState(false)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [showNodePicker, setShowNodePicker] = useState(false)
  const [showShapePicker, setShowShapePicker] = useState(false)
  const [showPagePicker, setShowPagePicker] = useState(false)
  const [imageUploadError, setImageUploadError] = useState<string | null>(null)
  const [isImageUploading, setIsImageUploading] = useState(false)
  const [nodesLocked, setNodesLocked] = useState(false)
  const [editingDrawingId, setEditingDrawingId] = useState<string | null>(null)
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([])
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([])
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null)
  const [edgeLabelDraft, setEdgeLabelDraft] = useState('')
  const [edgeRelationshipDraft, setEdgeRelationshipDraft] = useState<ERRelationship>(DEFAULT_ER_RELATIONSHIP)
  const [historyRevision, setHistoryRevision] = useState(0)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [referenceError, setReferenceError] = useState<string | null>(null)
  const referenceOpen = useRef<AbortController | null>(null)
  const [pendingSelectionDelete, setPendingSelectionDelete] = useState<PendingCanvasSelectionDelete | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const canvasAreaRef = useRef<HTMLDivElement>(null)
  const undoStackRef = useRef<CanvasHistoryEntry[]>([])
  const redoStackRef = useRef<CanvasHistoryEntry[]>([])
  const isApplyingHistoryRef = useRef(false)
  const placementCanvasIdRef = useRef<string | null>(null)
  const placementCounterRef = useRef(0)

  const { fitView, zoomIn, zoomOut } = useReactFlow()

  const activeCanvas = useMemo(
    () => canvases.find((canvas) => canvas.id === activeCanvasId) ?? null,
    [canvases, activeCanvasId],
  )
  const activeNodes = useMemo(
    () => canvasNodes.filter((node) => node.canvas_id === activeCanvasId && !node.is_deleted),
    [canvasNodes, activeCanvasId],
  )
  const activeEdges = useMemo(
    () => canvasEdges.filter((edge) => edge.canvas_id === activeCanvasId && !edge.is_deleted),
    [canvasEdges, activeCanvasId],
  )
  const activeNodeMap = useMemo(
    () => new Map(activeNodes.map((node) => [node.id, node])),
    [activeNodes],
  )
  const activeEdgeMap = useMemo(
    () => new Map(activeEdges.map((edge) => [edge.id, edge])),
    [activeEdges],
  )
  const pagesById = useMemo(
    () => new Map(pages.map((page) => [page.id, page])),
    [pages],
  )
  const pagesForActiveCanvas = useMemo(
    () => pages.filter((page) => page.vault_id === activeCanvas?.vault_id && !page.is_deleted),
    [activeCanvas?.vault_id, pages],
  )
  const eligibleVault = browser && userId && activeCanvas?.vault_id === activeVaultId
    && vaults.some(vault => vault.id === activeVaultId && vault.vault_type === 'cloud' && vault.user_id === userId)
    ? activeVaultId : null
  const referenceRevision = useMemo(() => pageReferenceRevision(activeNodes), [activeNodes])
  const localPageRevisions = useMemo(() => new Map(pagesForActiveCanvas.map(page => [page.id, page.hlc_timestamp])),
    [pagesForActiveCanvas])
  const targetRevision = useMemo(() => JSON.stringify([...localPageRevisions.entries()].sort()),
    [localPageRevisions])
  const referencePath = eligibleVault && activeCanvasId && referenceRevision !== '[]'
    ? canvasReferencesPath(eligibleVault, activeCanvasId) : null
  const { data: referenceData, loading: referencesLoading, refresh: refreshReferences } =
    useCanvasReferences(referencePath, `${referenceRevision}:${targetRevision}`)
  const referencesByNode = useMemo(() => new Map(referenceData?.items.map(item => [item.node_id, item])), [referenceData])
  const afterReferenceSave = useCallback(() => {
    if (!eligibleVault || !activeCanvasId) return undefined
    const guard = browserSessionGuard()
    const route = window.location.pathname
    return () => {
      try { guard() } catch { return }
      const current = useWorkspaceStore.getState()
      if (current.activeVaultId === eligibleVault && current.activeCanvasId === activeCanvasId
        && window.location.pathname === route) refreshReferences()
    }
  }, [activeCanvasId, eligibleVault, refreshReferences])
  useEffect(() => {
    setReferenceError(null)
    return () => referenceOpen.current?.abort()
  }, [eligibleVault, activeCanvasId])
  useEffect(() => () => referenceOpen.current?.abort(), [referenceRevision])
  const editingDrawing = useMemo<ActiveDrawingEdit | null>(() => {
    const node = editingDrawingId ? activeNodeMap.get(editingDrawingId) : null
    if (!node || node.node_type !== 'drawing') return null
    const parsed = parseDrawingContent(node.content, node.width, node.height)
    return { node, paths: parsed.paths, bounds: parsed.bounds }
  }, [activeNodeMap, editingDrawingId])

  const viewportState = activeCanvas?.viewport_state ?? null
  const canUndo = historyRevision >= 0 && undoStackRef.current.length > 0
  const canRedo = historyRevision >= 0 && redoStackRef.current.length > 0

  const getCurrentSnapshot = useCallback(
    () => createCanvasSnapshot(activeNodes, activeEdges),
    [activeEdges, activeNodes],
  )

  const reservePlacementIndex = useCallback(() => {
    if (placementCanvasIdRef.current !== activeCanvasId) {
      placementCanvasIdRef.current = activeCanvasId
      placementCounterRef.current = activeNodes.length
    }
    const index = Math.max(placementCounterRef.current, activeNodes.length)
    placementCounterRef.current = index + 1
    return index
  }, [activeCanvasId, activeNodes.length])

  const revealCanvasContents = useCallback(() => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void fitView({
          padding: 0.2,
          maxZoom: 1.2,
          duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180,
        })
      })
    })
  }, [fitView])

  const recordHistoryEntry = useCallback((label: string, before: CanvasHistorySnapshot, after: CanvasHistorySnapshot) => {
    if (isApplyingHistoryRef.current || canvasSnapshotsEqual(before, after)) return
    undoStackRef.current = [
      ...undoStackRef.current,
      { id: crypto.randomUUID(), label, before, after },
    ].slice(-80)
    redoStackRef.current = []
    setHistoryRevision((revision) => revision + 1)
  }, [])

  const applyHistorySnapshot = useCallback(
    async (target: CanvasHistorySnapshot) => {
      const current = getCurrentSnapshot()
      const refresh = pageReferenceRevision(target.nodes) !== referenceRevision ? afterReferenceSave() : undefined
      isApplyingHistoryRef.current = true
      try {
        await applyCanvasSnapshot(current, target, {
          upsertNode: upsertCanvasNode,
          upsertEdge: upsertCanvasEdge,
          deleteNode: deleteCanvasNode,
          deleteEdge: deleteCanvasEdge,
          applyOperation: applyCanvasOperation,
        })
        refresh?.()
      } finally {
        isApplyingHistoryRef.current = false
      }
    },
    [afterReferenceSave, applyCanvasOperation, deleteCanvasEdge, deleteCanvasNode, getCurrentSnapshot,
      referenceRevision, upsertCanvasEdge, upsertCanvasNode],
  )

  const handleNodeContentBlur = useCallback(
    (nodeId: string, nextContent: string) => {
      const currentNode = activeNodeMap.get(nodeId)
      if (!currentNode || currentNode.content === nextContent) return
      const before = getCurrentSnapshot()
      const nextNode = { ...currentNode, content: nextContent }
      recordHistoryEntry('Edit node content', before, createCanvasSnapshot(
        activeNodes.map((node) => (node.id === nodeId ? nextNode : node)),
        activeEdges,
      ))
      void upsertCanvasNode(nextNode)
    },
    [activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode],
  )

  const handleSectionContentBlur = useCallback(
    (node: CanvasNode, nextContent: string, properties?: Record<string, unknown>) => {
      const currentNode = activeNodeMap.get(node.id)
      if (!currentNode) return
      const nextProperties = properties ? JSON.stringify(properties) : currentNode.properties
      if (currentNode.content === nextContent && currentNode.properties === nextProperties) return
      const before = getCurrentSnapshot()
      const nextNode = {
        ...currentNode,
        content: nextContent,
        properties: nextProperties,
      }
      recordHistoryEntry('Edit section title', before, createCanvasSnapshot(
        activeNodes.map((item) => (item.id === node.id ? nextNode : item)),
        activeEdges,
      ))
      void upsertCanvasNode(nextNode)
    },
    [activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode],
  )

  const handleEREntityChange = useCallback((nodeId: string, entity: EREntity) => {
    const currentNode = activeNodeMap.get(nodeId)
    if (!currentNode) return
    const properties = readNodeProperties(currentNode)
    const nextNode = withNodeProperties(
      { ...currentNode, content: entity.name },
      { ...properties, schemaVersion: 1, entity },
    )
    const before = getCurrentSnapshot()
    recordHistoryEntry('Edit entity', before, createCanvasSnapshot(
      activeNodes.map((node) => node.id === nodeId ? nextNode : node),
      activeEdges,
    ))
    void upsertCanvasNode(nextNode)
  }, [activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode])

  const handleOpenPageReference = useCallback(
    (nodeId: string, pageId: string) => {
      if (!browser) {
        if (pagesById.has(pageId)) setActivePage(pageId)
        return
      }
      if (!eligibleVault || !activeCanvasId) return
      referenceOpen.current?.abort()
      const request = new AbortController()
      referenceOpen.current = request
      setReferenceError(null)
      void resolveCanvasDestination(eligibleVault, activeCanvasId, nodeId, pageId, 'page', request.signal)
        .then(path => {
          if (request.signal.aborted) return
          const current = useWorkspaceStore.getState()
          const node = current.canvasNodes.find(item => item.id === nodeId && item.canvas_id === activeCanvasId && !item.is_deleted)
          if (current.activeCanvasId === activeCanvasId && node && node.node_type === 'page_reference'
            && parsePageReferencePayload(node)?.pageId.toLowerCase() === pageId) navigate(path)
        })
        .catch(() => {
          if (request.signal.aborted) return
          refreshReferences()
          setReferenceError('The linked Page could not be opened.')
        })
    },
    [activeCanvasId, browser, eligibleVault, navigate, pagesById, refreshReferences, setActivePage],
  )

  const handleEditDrawing = useCallback((nodeId: string) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setToolbarMode('draw')
    setEditingDrawingId(nodeId)
    setIsDrawMode(true)
  }, [])

  const reactFlowNodes = useMemo<CanvasFlowNode[]>(
    () => activeNodes.map((node) => {
      const nodeType = normalizeNodeType(node.node_type)
      if (nodeType === 'drawing') {
        const parsed = parseDrawingContent(node.content, node.width, node.height)
        return {
          id: node.id,
          type: 'drawing',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height, opacity: editingDrawingId === node.id ? 0 : 1 },
          data: { type: 'drawing', paths: parsed.paths, bounds: parsed.bounds, onEditDrawing: handleEditDrawing },
        } as Node<DrawingNodeData>
      }
      if (nodeType === 'shape') {
        return {
          id: node.id,
          type: 'shape',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height },
          data: { node, shapeKind: getShapeKind(node), onContentBlur: handleNodeContentBlur },
        } as Node<ShapeNodeData>
      }
      if (nodeType === 'image') {
        const image = parseImageNodePayload(node)
        return {
          id: node.id,
          type: 'image',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height },
          data: {
            node,
            image: image ?? { src: '', fileName: 'image', alt: 'Canvas image' },
            onCaptionBlur: handleNodeContentBlur,
          },
        } as Node<ImageNodeData>
      }
      if (nodeType === 'page_reference') {
        const payload = parsePageReferencePayload(node)
        const pageId = payload?.pageId ?? ''
        const reference = referencesByNode.get(node.id)
        const webPageId = pageId.toLowerCase()
        const currentReference = reference?.page_id === webPageId ? reference : null
        const currentTitle = currentReference && localPageRevisions.has(webPageId) ? currentReference.page_title : null
        return {
          id: node.id,
          type: 'page_reference',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height },
          data: {
            node,
            pageId: browser ? webPageId : pageId,
            page: !browser && pageId ? pagesById.get(pageId) ?? null : null,
            webTitle: browser ? currentTitle : undefined,
            canResolve: Boolean(currentReference || (referenceData?.partial && webPageId)),
            checking: Boolean(referencePath && referencesLoading),
            onOpenPage: handleOpenPageReference,
            onLabelBlur: handleNodeContentBlur,
          },
        } as Node<PageReferenceNodeData>
      }
      if (nodeType === 'section') {
        return {
          id: node.id,
          type: 'section',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height },
          data: { node, onContentBlur: handleSectionContentBlur },
        } as Node<SectionNodeData>
      }
      if (nodeType === 'er_entity') {
        return {
          id: node.id,
          type: 'er_entity',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height },
          data: { node, onEntityChange: handleEREntityChange },
        } as Node<EREntityNodeData>
      }
      return {
        id: node.id,
        type: nodeType,
        position: { x: node.position_x, y: node.position_y },
        style: { width: node.width, height: node.height },
        data: { node, onContentBlur: handleNodeContentBlur },
      } as Node<CanvasFlowNodeData>
    }),
    [activeNodes, browser, editingDrawingId, handleEREntityChange, handleEditDrawing, handleNodeContentBlur,
      handleOpenPageReference, handleSectionContentBlur, localPageRevisions, pagesById, referenceData?.partial,
      referencePath, referencesByNode, referencesLoading],
  )

  const reactFlowEdges = useMemo<CanvasFlowEdge[]>(
    () => activeEdges.map((edge) => ({
      id: edge.id,
      source: edge.source_node_id,
      target: edge.target_node_id,
      label: relationshipLabel(edge),
      type: toEdgeType(edge.edge_style),
      labelShowBg: true,
      labelBgPadding: [8, 4],
      labelBgBorderRadius: 6,
      className: selectedEdgeIds.includes(edge.id) ? 'canvas-edge is-selected' : 'canvas-edge',
    })),
    [activeEdges, selectedEdgeIds],
  )

  const [nodes, setNodes, onNodesChangeInternal] = useNodesState<CanvasFlowNode>(reactFlowNodes)
  const [edges, setEdges, onEdgesChangeInternal] = useEdgesState(reactFlowEdges)

  useEffect(() => {
    setNodes(reactFlowNodes)
  }, [reactFlowNodes, setNodes])

  useEffect(() => {
    setEdges(reactFlowEdges)
  }, [reactFlowEdges, setEdges])

  useEffect(() => {
    undoStackRef.current = []
    redoStackRef.current = []
    setHistoryRevision((revision) => revision + 1)
    setExportStatus(null)
  }, [activeCanvasId])

  const collectSectionCascadeIds = useCallback(
    (nodeIds: Iterable<string>): Set<string> => {
      const idsToDelete = new Set(nodeIds)
      for (const nodeId of Array.from(idsToDelete)) {
        const node = activeNodeMap.get(nodeId)
        if (node?.node_type !== 'section') continue
        for (const childId of getSectionChildIds(node)) {
          idsToDelete.add(childId)
        }
      }
      return idsToDelete
    },
    [activeNodeMap],
  )

  const deleteNodesAndConnectedEdges = useCallback(
    (nodeIds: Set<string>, edgeIds: Iterable<string> = [], label = 'Delete selection') => {
      const edgeIdsToDelete = new Set(edgeIds)
      for (const edge of activeEdges) {
        if (nodeIds.has(edge.source_node_id) || nodeIds.has(edge.target_node_id)) {
          edgeIdsToDelete.add(edge.id)
        }
      }
      const before = getCurrentSnapshot()
      recordHistoryEntry(label, before, createCanvasSnapshot(
        activeNodes.filter((node) => !nodeIds.has(node.id)),
        activeEdges.filter((edge) => !edgeIdsToDelete.has(edge.id)),
      ))
      const refresh = before.nodes.some(node => nodeIds.has(node.id) && node.node_type === 'page_reference')
        ? afterReferenceSave() : undefined
      void applyCanvasOperation({
        deleteNodeIds: Array.from(nodeIds),
        deleteEdgeIds: Array.from(edgeIdsToDelete),
      }).then(refresh)
      setSelectedNodeIds((current) => current.filter((nodeId) => !nodeIds.has(nodeId)))
      setSelectedEdgeIds((current) => current.filter((edgeId) => !edgeIdsToDelete.has(edgeId)))
      setEditingEdgeId((current) => current && edgeIdsToDelete.has(current) ? null : current)
    },
    [activeEdges, activeNodes, afterReferenceSave, applyCanvasOperation, getCurrentSnapshot, recordHistoryEntry],
  )

  const handleNodesChange = useCallback(
    (changes: NodeChange<Node>[]) => {
      onNodesChangeInternal(changes as NodeChange<CanvasFlowNode>[])
      const updatesByNodeId = new Map<string, CanvasGeometryPatch>()
      const removedNodeIds = new Set<string>()

      for (const change of changes) {
        if (change.type === 'remove') {
          removedNodeIds.add(change.id)
          continue
        }
        if (change.type === 'position' && change.dragging === false && change.position) {
          updatesByNodeId.set(change.id, {
            ...(updatesByNodeId.get(change.id) ?? {}),
            position_x: change.position.x,
            position_y: change.position.y,
          })
        }
        if (change.type === 'dimensions' && change.dimensions) {
          const next: CanvasGeometryPatch = {
            ...(updatesByNodeId.get(change.id) ?? {}),
          }
          if (typeof change.dimensions.width === 'number') next.width = change.dimensions.width
          if (typeof change.dimensions.height === 'number') next.height = change.dimensions.height
          updatesByNodeId.set(change.id, next)
        }
      }

      for (const [nodeId, patch] of updatesByNodeId) {
        const currentNode = activeNodeMap.get(nodeId)
        if (!currentNode) {
          updatesByNodeId.delete(nodeId)
          continue
        }
        const changedPatch = changedCanvasGeometry(currentNode, patch)
        if (hasCanvasGeometryChanges(changedPatch)) {
          updatesByNodeId.set(nodeId, changedPatch)
        } else {
          updatesByNodeId.delete(nodeId)
        }
      }

      for (const [nodeId, patch] of Array.from(updatesByNodeId.entries())) {
        const currentNode = activeNodeMap.get(nodeId)
        if (!currentNode) continue
        if (currentNode.node_type === 'section' && patch.position_x !== undefined && patch.position_y !== undefined) {
          const deltaX = patch.position_x - currentNode.position_x
          const deltaY = patch.position_y - currentNode.position_y
          if (deltaX !== 0 || deltaY !== 0) {
            for (const childId of getSectionChildIds(currentNode)) {
              const childNode = activeNodeMap.get(childId)
              if (!childNode || updatesByNodeId.has(childId)) continue
              updatesByNodeId.set(childId, {
                position_x: childNode.position_x + deltaX,
                position_y: childNode.position_y + deltaY,
              })
            }
          }
        }
      }
      if (updatesByNodeId.size > 0) {
        const before = getCurrentSnapshot()
        const updatedNodeIds = new Set(updatesByNodeId.keys())
        const nextNodes = activeNodes.map((node) => {
          const patch = updatesByNodeId.get(node.id)
          return patch ? { ...node, ...patch } : node
        })
        recordHistoryEntry('Move or resize nodes', before, createCanvasSnapshot(nextNodes, activeEdges))
        void applyCanvasOperation({
          upsertNodes: Array.from(updatedNodeIds).flatMap((nodeId) => {
            const currentNode = activeNodeMap.get(nodeId)
            const patch = updatesByNodeId.get(nodeId)
            return currentNode && patch ? [{ ...currentNode, ...patch }] : []
          }),
        })
      }
      if (removedNodeIds.size > 0) {
        deleteNodesAndConnectedEdges(collectSectionCascadeIds(removedNodeIds), [], 'Delete nodes')
      }
    },
    [
      activeEdges,
      activeNodeMap,
      activeNodes,
      collectSectionCascadeIds,
      deleteNodesAndConnectedEdges,
      getCurrentSnapshot,
      onNodesChangeInternal,
      recordHistoryEntry,
      applyCanvasOperation,
    ],
  )

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      onEdgesChangeInternal(changes)
      const removedEdgeIds = new Set<string>()
      for (const change of changes) {
        if (change.type === 'remove') {
          removedEdgeIds.add(change.id)
        }
      }
      if (removedEdgeIds.size > 0) {
        const before = getCurrentSnapshot()
        recordHistoryEntry('Delete connectors', before, createCanvasSnapshot(
          activeNodes,
          activeEdges.filter((edge) => !removedEdgeIds.has(edge.id)),
        ))
        void applyCanvasOperation({ deleteEdgeIds: Array.from(removedEdgeIds) })
        setSelectedEdgeIds((current) => current.filter((edgeId) => !removedEdgeIds.has(edgeId)))
        setEditingEdgeId((current) => current && removedEdgeIds.has(current) ? null : current)
      }
    },
    [activeEdges, activeNodes, applyCanvasOperation, getCurrentSnapshot, onEdgesChangeInternal, recordHistoryEntry],
  )

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!activeCanvasId || !connection.source || !connection.target) return
      const timestamp = nowIso()
      const edge: CanvasEdge = {
        id: crypto.randomUUID(),
        canvas_id: activeCanvasId,
        source_node_id: connection.source,
        target_node_id: connection.target,
        label: null,
        edge_style: 'smoothstep',
        color: null,
        properties: activeNodeMap.get(connection.source)?.node_type === 'er_entity'
          || activeNodeMap.get(connection.target)?.node_type === 'er_entity'
          ? JSON.stringify({ schemaVersion: 1, relationship: DEFAULT_ER_RELATIONSHIP })
          : null,
        hlc_timestamp: generateHlc(),
        is_deleted: false,
        created_at: timestamp,
        updated_at: timestamp,
      }
      const before = getCurrentSnapshot()
      recordHistoryEntry('Create connector', before, createCanvasSnapshot(activeNodes, [...activeEdges, edge]))
      setEdges((currentEdges) =>
        addEdge(
          {
            id: edge.id,
            source: edge.source_node_id,
            target: edge.target_node_id,
            label: edge.label ?? undefined,
            type: 'smoothstep',
          },
          currentEdges,
        ),
      )
      void upsertCanvasEdge(edge)
    },
    [activeCanvasId, activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, setEdges, upsertCanvasEdge],
  )

  const handleSelectionChange = useCallback(
    ({ nodes: selectedNodes, edges: selectedEdges }: { nodes: CanvasFlowNode[]; edges: CanvasFlowEdge[] }) => {
      setSelectedNodeIds(selectedNodes.map((node) => node.id))
      setSelectedEdgeIds(selectedEdges.map((edge) => edge.id))
    },
    [],
  )

  const handleEdgeClick = useCallback(
    (event: ReactMouseEvent, edge: CanvasFlowEdge) => {
      event.stopPropagation()
      const currentEdge = activeEdgeMap.get(edge.id)
      if (!currentEdge) return
      setEditingEdgeId(edge.id)
      setEdgeLabelDraft(currentEdge.label ?? '')
      setEdgeRelationshipDraft(parseERRelationship(currentEdge.properties).relationship)
    },
    [activeEdgeMap],
  )

  const handleSaveEdgeLabel = useCallback(() => {
    if (!editingEdgeId) return
    const currentEdge = activeEdgeMap.get(editingEdgeId)
    if (!currentEdge) return
    const label = edgeLabelDraft.trim() || null
    const nextEdge = {
      ...currentEdge,
      label,
      properties: currentEdge.properties
        ? JSON.stringify({
            ...parseERRelationship(currentEdge.properties).raw,
            schemaVersion: 1,
            relationship: edgeRelationshipDraft,
          })
        : currentEdge.properties,
      edge_style: toEdgeType(currentEdge.edge_style),
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }
    const before = getCurrentSnapshot()
    recordHistoryEntry('Edit connector label', before, createCanvasSnapshot(
      activeNodes,
      activeEdges.map((edge) => (edge.id === nextEdge.id ? nextEdge : edge)),
    ))
    void upsertCanvasEdge(nextEdge)
    setEditingEdgeId(null)
  }, [activeEdgeMap, activeEdges, activeNodes, edgeLabelDraft, edgeRelationshipDraft, editingEdgeId, getCurrentSnapshot, recordHistoryEntry, upsertCanvasEdge])

  const handleCreateSection = useCallback(() => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return

    const childNodes = selectedNodeIds
      .map((nodeId) => activeNodeMap.get(nodeId))
      .filter((node): node is CanvasNode => node !== undefined && node.node_type !== 'section')
    const childIds = childNodes.map((node) => node.id)
    let section = createNewCanvasNode(
      activeCanvasId,
      'section',
      'rectangle',
      JSON.stringify({ title: 'Section', childIds }),
    )
    const bounds = getNodesBounds(childNodes)
    if (bounds) {
      section.position_x = bounds.minX - 28
      section.position_y = bounds.minY - 48
      section.width = Math.max(260, bounds.maxX - bounds.minX + 56)
      section.height = Math.max(180, bounds.maxY - bounds.minY + 76)
    } else {
      section = placeNewCanvasNode(section, reservePlacementIndex())
    }
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create section', before, createCanvasSnapshot([...activeNodes, section], activeEdges))
    void upsertCanvasNode(section).then(revealCanvasContents)
  }, [activeCanvasId, activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, reservePlacementIndex, revealCanvasContents, selectedNodeIds, upsertCanvasNode])

  const handleDeleteSelection = useCallback((origin?: HTMLElement) => {
    if (selectedNodeIds.length === 0 && selectedEdgeIds.length === 0) return
    setPendingSelectionDelete({
      nodeIds: [...selectedNodeIds],
      edgeIds: [...selectedEdgeIds],
      returnFocus: origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null),
    })
  }, [selectedEdgeIds, selectedNodeIds])

  const confirmDeleteSelection = useCallback(() => {
    if (!pendingSelectionDelete) return
    deleteNodesAndConnectedEdges(
      collectSectionCascadeIds(pendingSelectionDelete.nodeIds),
      pendingSelectionDelete.edgeIds,
      'Delete selection',
    )
    setPendingSelectionDelete(null)
  }, [collectSectionCascadeIds, deleteNodesAndConnectedEdges, pendingSelectionDelete])

  const handleDuplicateSelection = useCallback(() => {
    if (!activeCanvasId || selectedNodeIds.length === 0) return
    const sourceIds = collectSectionCascadeIds(selectedNodeIds)
    const sourceNodes = Array.from(sourceIds)
      .map((nodeId) => activeNodeMap.get(nodeId))
      .filter((node): node is CanvasNode => Boolean(node))
    if (sourceNodes.length === 0) return

    const idMap = new Map(sourceNodes.map((node) => [node.id, crypto.randomUUID()]))
    const timestamp = nowIso()
    const nextNodes: CanvasNode[] = []
    const nextEdges: CanvasEdge[] = []
    for (const node of sourceNodes) {
      let nextNode: CanvasNode = {
        ...node,
        id: idMap.get(node.id) ?? crypto.randomUUID(),
        position_x: node.position_x + 36,
        position_y: node.position_y + 36,
        hlc_timestamp: generateHlc(),
        created_at: timestamp,
        updated_at: timestamp,
      }
      if (node.node_type === 'section') {
        const properties = readNodeProperties(node)
        const childIds = getSectionChildIds(node).reduce<string[]>((ids, childId) => {
          const nextChildId = idMap.get(childId)
          if (nextChildId) ids.push(nextChildId)
          return ids
        }, [])
        nextNode = withNodeProperties(nextNode, { ...properties, childIds })
      }
      nextNodes.push(nextNode)
    }

    for (const edge of activeEdges) {
      const sourceNodeId = idMap.get(edge.source_node_id)
      const targetNodeId = idMap.get(edge.target_node_id)
      if (!sourceNodeId || !targetNodeId) continue
      const nextEdge: CanvasEdge = {
        ...edge,
        id: crypto.randomUUID(),
        source_node_id: sourceNodeId,
        target_node_id: targetNodeId,
        edge_style: toEdgeType(edge.edge_style),
        hlc_timestamp: generateHlc(),
        created_at: timestamp,
        updated_at: timestamp,
      }
      nextEdges.push(nextEdge)
    }
    const refresh = nextNodes.some(node => node.node_type === 'page_reference') ? afterReferenceSave() : undefined
    void applyCanvasOperation({ upsertNodes: nextNodes, upsertEdges: nextEdges }).then(refresh)
    const before = getCurrentSnapshot()
    recordHistoryEntry('Duplicate selection', before, createCanvasSnapshot(
      [...activeNodes, ...nextNodes],
      [...activeEdges, ...nextEdges],
    ))
    setSelectedNodeIds(Array.from(idMap.values()))
  }, [
    activeCanvasId,
    activeEdges,
    activeNodeMap,
    activeNodes,
    afterReferenceSave,
    collectSectionCascadeIds,
    getCurrentSnapshot,
    recordHistoryEntry,
    selectedNodeIds,
    applyCanvasOperation,
  ])

  const defaultViewport = useMemo<Viewport | undefined>(() => {
    if (!viewportState) return undefined
    try {
      const parsed = JSON.parse(viewportState) as Partial<Viewport>
      if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && typeof parsed.zoom === 'number') {
        return { x: parsed.x, y: parsed.y, zoom: parsed.zoom }
      }
    } catch {
      return undefined
    }
    return undefined
  }, [viewportState])

  const moveEndTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => () => {
    if (moveEndTimerRef.current !== undefined) clearTimeout(moveEndTimerRef.current)
  }, [])

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
      if (!activeCanvasId) return
      if (moveEndTimerRef.current !== undefined) clearTimeout(moveEndTimerRef.current)
      moveEndTimerRef.current = setTimeout(() => {
        void updateCanvasViewport(activeCanvasId, JSON.stringify({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }))
        moveEndTimerRef.current = undefined
      }, 300)
    },
    [activeCanvasId, updateCanvasViewport],
  )

  const handleUndoHistory = useCallback(async () => {
    const entry = undoStackRef.current.at(-1)
    if (!entry) return
    undoStackRef.current = undoStackRef.current.slice(0, -1)
    redoStackRef.current = [...redoStackRef.current, entry]
    setHistoryRevision((revision) => revision + 1)
    await applyHistorySnapshot(entry.before)
  }, [applyHistorySnapshot])

  const handleRedoHistory = useCallback(async () => {
    const entry = redoStackRef.current.at(-1)
    if (!entry) return
    redoStackRef.current = redoStackRef.current.slice(0, -1)
    undoStackRef.current = [...undoStackRef.current, entry]
    setHistoryRevision((revision) => revision + 1)
    await applyHistorySnapshot(entry.after)
  }, [applyHistorySnapshot])

  const handleNudgeSelection = useCallback(
    (deltaX: number, deltaY: number) => {
      if (selectedNodeIds.length === 0 || nodesLocked || isDrawMode) return
      const nodeIds = collectSectionCascadeIds(selectedNodeIds)
      const before = getCurrentSnapshot()
      const nextNodes = activeNodes.map((node) =>
        nodeIds.has(node.id)
          ? { ...node, position_x: node.position_x + deltaX, position_y: node.position_y + deltaY }
          : node,
      )
      recordHistoryEntry('Nudge selection', before, createCanvasSnapshot(nextNodes, activeEdges))
      void applyCanvasOperation({
        upsertNodes: Array.from(nodeIds).flatMap((nodeId) => {
          const node = activeNodeMap.get(nodeId)
          if (!node) return []
          return [{
          ...node,
          position_x: node.position_x + deltaX,
          position_y: node.position_y + deltaY,
          }]
        }),
      })
    },
    [
      activeEdges,
      activeNodeMap,
      activeNodes,
      collectSectionCascadeIds,
      getCurrentSnapshot,
      isDrawMode,
      nodesLocked,
      recordHistoryEntry,
      selectedNodeIds,
      applyCanvasOperation,
    ],
  )

  const handleExportPng = useCallback(async () => {
    if (!canvasAreaRef.current) return
    setExportStatus('Exporting PNG...')
    try {
      const fileName = await exportElementToPng(canvasAreaRef.current, activeCanvas?.title ?? 'Canvas')
      setExportStatus(`Exported ${fileName}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setExportStatus(message || 'Canvas export failed.')
    }
  }, [activeCanvas?.title])

  const commitDrawing = useCallback((payload: DrawingCommitPayload) => {
    setIsDrawMode(false)
    setEditingDrawingId(null)
    if (!activeCanvasId || (payload.paths.length === 0 && !payload.targetNodeId)) return

    if (payload.targetNodeId) {
      const currentNode = activeNodeMap.get(payload.targetNodeId)
      if (!currentNode) return
      const nextNode = {
        ...currentNode,
        content: JSON.stringify({ schemaVersion: 1, paths: payload.paths, bounds: payload.bounds }),
        width: payload.bounds.width,
        height: payload.bounds.height,
      }
      const before = getCurrentSnapshot()
      recordHistoryEntry('Edit drawing', before, createCanvasSnapshot(
        activeNodes.map((node) => (node.id === nextNode.id ? nextNode : node)),
        activeEdges,
      ))
      void upsertCanvasNode(nextNode)
      return
    }

    if (!payload.origin) return
    const node = createNewCanvasNode(activeCanvasId, 'drawing')
    node.position_x = payload.origin.x
    node.position_y = payload.origin.y
    node.content = JSON.stringify({ schemaVersion: 1, paths: payload.paths, bounds: payload.bounds })
    node.width = payload.bounds.width
    node.height = payload.bounds.height
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create drawing', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node)
  }, [activeCanvasId, activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode])

  const handleCreateNode = useCallback((type: CanvasCreatableNodeType) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    if (type === 'drawing') {
      setIsDrawMode(true)
      return
    }
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = placeNewCanvasNode(createNewCanvasNode(activeCanvasId, type), reservePlacementIndex())
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create node', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node).then(revealCanvasContents)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, reservePlacementIndex, revealCanvasContents, upsertCanvasNode])

  const handleCreateShape = useCallback((shapeKind: ShapeKind) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = placeNewCanvasNode(createNewCanvasNode(activeCanvasId, 'shape', shapeKind), reservePlacementIndex())
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create shape', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node).then(revealCanvasContents)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, reservePlacementIndex, revealCanvasContents, upsertCanvasNode])

  const handleCreateImageNode = useCallback((image: ImageUploadPayload) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = placeNewCanvasNode(
      createNewCanvasNode(
        activeCanvasId,
        'image',
        'rectangle',
        JSON.stringify(image),
      ),
      reservePlacementIndex(),
    )
    node.content = image.alt
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create image', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node).then(revealCanvasContents)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, reservePlacementIndex, revealCanvasContents, upsertCanvasNode])

  const handleImageFile = useCallback(async (file: File) => {
    const validationError = validateImageFile(file)
    if (validationError) {
      setImageUploadError(validationError)
      return
    }
    if (!activeCanvas?.vault_id) {
      setImageUploadError('Select a canvas before uploading an image.')
      return
    }

    setIsImageUploading(true)
    setImageUploadError(null)
    try {
      const src = await saveWorkspaceImage({ kind: 'canvases', id: activeCanvas.id, vaultId: activeCanvas.vault_id }, file)
      if (useWorkspaceStore.getState().activeCanvasId !== activeCanvas.id) return
      handleCreateImageNode({ src, fileName: file.name, alt: file.name })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setImageUploadError(message || 'Failed to upload image.')
    } finally {
      setIsImageUploading(false)
      if (imageInputRef.current) imageInputRef.current.value = ''
    }
  }, [activeCanvas, handleCreateImageNode])

  const handleCreatePageReference = useCallback((page: Page) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = placeNewCanvasNode(
      createNewCanvasNode(
        activeCanvasId,
        'page_reference',
        'rectangle',
        JSON.stringify({ pageId: page.id }),
      ),
      reservePlacementIndex(),
    )
    node.content = browser ? '' : page.title
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create page reference', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    const refresh = afterReferenceSave()
    void upsertCanvasNode(node).then(() => {
      revealCanvasContents()
      refresh?.()
    }, () => {
      if (browser && useWorkspaceStore.getState().activeCanvasId === activeCanvasId) {
        setReferenceError('The Page reference could not be saved.')
      }
    })
  }, [activeCanvasId, activeEdges, activeNodes, afterReferenceSave, browser, getCurrentSnapshot, recordHistoryEntry,
    reservePlacementIndex, revealCanvasContents, upsertCanvasNode])

  const handleToggleDrawMode = useCallback(() => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode((current) => !current)
  }, [])

  useEffect(() => {
    const handleCanvasKeyDown = (event: KeyboardEvent) => {
      if (pendingSelectionDelete) return
      if (isTypingTarget(event.target)) return

      const hasPrimaryModifier = event.ctrlKey || event.metaKey
      if (event.key === 'Escape') {
        setIsDrawMode(false)
        setEditingDrawingId(null)
        setEditingEdgeId(null)
        setShowNodePicker(false)
        setShowShapePicker(false)
        setShowPagePicker(false)
        setIsMenuOpen(false)
        return
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && (selectedNodeIds.length > 0 || selectedEdgeIds.length > 0)) {
        event.preventDefault()
        handleDeleteSelection()
        return
      }
      if (hasPrimaryModifier && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) {
          void handleRedoHistory()
        } else {
          void handleUndoHistory()
        }
        return
      }
      if (hasPrimaryModifier && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        void handleRedoHistory()
        return
      }
      if (hasPrimaryModifier && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        handleDuplicateSelection()
        return
      }
      if (hasPrimaryModifier && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        void handleExportPng()
        return
      }

      const nudgeAmount = event.shiftKey ? 48 : 12
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        handleNudgeSelection(0, -nudgeAmount)
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        handleNudgeSelection(0, nudgeAmount)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        handleNudgeSelection(-nudgeAmount, 0)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        handleNudgeSelection(nudgeAmount, 0)
      }
    }

    window.addEventListener('keydown', handleCanvasKeyDown)
    return () => window.removeEventListener('keydown', handleCanvasKeyDown)
  }, [
    handleDeleteSelection,
    handleDuplicateSelection,
    handleExportPng,
    handleNudgeSelection,
    handleRedoHistory,
    handleUndoHistory,
    pendingSelectionDelete,
    selectedEdgeIds.length,
    selectedNodeIds.length,
  ])

  const pendingSelectionDeleteCount = pendingSelectionDelete
    ? pendingSelectionDelete.nodeIds.length + pendingSelectionDelete.edgeIds.length
    : 0

  if (!activeCanvasId) {
    return (
      <section className="rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4">
        <p className="text-sm text-[var(--text-secondary)]">Select a canvas to start editing.</p>
      </section>
    )
  }

  return (
    <section className="canvas-editor relative flex h-full flex-col rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">{activeCanvas?.title ?? 'Canvas Editor'}</h2>
        <div className="relative">
          <input
            ref={imageInputRef}
            type="file"
            accept={SUPPORTED_IMAGE_ACCEPT}
            aria-label="Choose canvas image"
            className="hidden"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              if (file) void handleImageFile(file)
            }}
          />
          <ActionMenu label="Add object" open={showNodePicker} onOpenChange={setShowNodePicker}
            trigger={<button type="button" className="research-primary">Add object</button>}
            items={[
              { label: 'Sticky note', onClick: () => handleCreateNode('sticky') },
              { label: 'Text', onClick: () => handleCreateNode('text') },
              { label: 'Drawing', onClick: () => handleCreateNode('drawing') },
              { label: 'ER entity', onClick: () => handleCreateNode('er_entity') },
              { label: 'Section', onClick: handleCreateSection },
              { label: 'Image', onClick: () => imageInputRef.current?.click() },
              ...(['rectangle', 'ellipse', 'diamond', 'arrow', 'line'] as ShapeKind[]).map(kind => ({ label: kind[0].toUpperCase() + kind.slice(1), onClick: () => handleCreateShape(kind) })),
              ...pagesForActiveCanvas.slice(0, 8).map(page => ({ label: `Page: ${page.title}`, onClick: () => handleCreatePageReference(page) })),
            ]}
          />
        </div>
      </div>
      {referencePath && (referenceData === null || referenceData?.partial) && (
        <div className="px-3 py-1 text-sm text-[var(--text-secondary)]">
          {referenceData?.partial ? 'Showing the first 200 Page references.' : 'Page references could not be loaded.'}
          <button className="ml-2 underline" type="button" onClick={refreshReferences}>Refresh references</button>
        </div>
      )}
      {referenceError && <p className="px-3 py-1 text-sm text-[var(--color-danger)]" role="alert">{referenceError}</p>}
      {(imageUploadError || isImageUploading || exportStatus) && (
        <div
          role={imageUploadError ? 'alert' : 'status'}
          className="mb-3 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-secondary)]"
        >
          {imageUploadError ?? (isImageUploading ? 'Uploading image...' : exportStatus)}
        </div>
      )}

      <div
        ref={canvasAreaRef}
        className="canvas-area relative h-full w-full overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-panel)] shadow-[var(--glow-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-blue-bright)]"
        tabIndex={0}
        role="application"
        aria-label="Canvas editor. Use arrow keys to move selected nodes, Delete to remove selection, Control Z to undo, Control Shift Z to redo, and Control E to export."
      >
        <div className="absolute left-4 top-4 z-50" data-canvas-export-exclude="true">
          <ActionMenu label="Canvas mode" open={isMenuOpen} onOpenChange={setIsMenuOpen}
            trigger={<button type="button" className={getToolbarButtonClasses()}>Menu</button>}
            items={[{ label: 'Draw', onClick: () => setToolbarMode('draw') }, { label: 'Tools', onClick: () => setToolbarMode('tools') }]}
          />
        </div>

        <div
          className="canvas-main-toolbar"
          aria-label={`${toolbarMode === 'draw' ? 'Draw' : 'Canvas tools'} toolbar`}
          data-canvas-export-exclude="true"
        >
          {toolbarMode === 'draw' ? (
            <>
              <button
                type="button"
                onClick={handleToggleDrawMode}
                className={getToolbarButtonClasses(isDrawMode && !editingDrawing)}
                title={isDrawMode ? 'Exit draw mode' : 'Draw'}
                aria-pressed={isDrawMode && !editingDrawing}
              >
                Draw
              </button>
              <div className="text-[var(--text-muted)]">|</div>
              <IconButton icon={StickyNote} label="Add sticky note" onClick={() => handleCreateNode('sticky')} />
              <IconButton icon={Type} label="Add text" onClick={() => handleCreateNode('text')} />
              <IconButton icon={Database} label="Add ER entity" onClick={() => handleCreateNode('er_entity')} />
              <IconButton icon={Group} label="Create section" onClick={handleCreateSection} />
              <IconButton icon={ImagePlus} label="Add image" onClick={() => imageInputRef.current?.click()} />
              <ActionMenu label="Shapes" open={showShapePicker} onOpenChange={setShowShapePicker} side="top"
                trigger={<button type="button" className={getToolbarButtonClasses(showShapePicker)}>Shapes</button>}
                items={(['rectangle', 'ellipse', 'diamond', 'arrow', 'line'] as ShapeKind[]).map(kind => ({ label: kind[0].toUpperCase() + kind.slice(1), onClick: () => handleCreateShape(kind) }))}
              />
              <ActionMenu label="Linked pages" open={showPagePicker} onOpenChange={setShowPagePicker} side="top"
                trigger={<button type="button" className={getToolbarButtonClasses(showPagePicker)}>Link page</button>}
                items={pagesForActiveCanvas.length ? pagesForActiveCanvas.map(page => ({ label: page.title, onClick: () => handleCreatePageReference(page) })) : [{ label: 'No pages in this vault', onClick: () => undefined, disabled: true }]}
              />
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setNodesLocked((locked) => !locked)}
                className={getToolbarButtonClasses(nodesLocked)}
                title={nodesLocked ? 'Unlock nodes' : 'Lock nodes'}
                aria-pressed={nodesLocked}
              >
                {nodesLocked ? 'Unlock' : 'Lock'}
              </button>
              <div className="text-[var(--text-muted)]">|</div>
              <button
                type="button"
                onClick={() => { void handleUndoHistory() }}
                disabled={!canUndo}
                className={`${getToolbarButtonClasses()} disabled:cursor-not-allowed disabled:opacity-40`}
                title="Undo"
                aria-keyshortcuts="Control+Z Meta+Z"
              >
                Undo
              </button>
              <button
                type="button"
                onClick={() => { void handleRedoHistory() }}
                disabled={!canRedo}
                className={`${getToolbarButtonClasses()} disabled:cursor-not-allowed disabled:opacity-40`}
                title="Redo"
                aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y"
              >
                Redo
              </button>
              <div className="text-[var(--text-muted)]">|</div>
              <button type="button" onClick={() => zoomIn()} className={getToolbarButtonClasses()} title="Zoom in">Zoom +</button>
              <button type="button" onClick={() => zoomOut()} className={getToolbarButtonClasses()} title="Zoom out">Zoom -</button>
              <button
                type="button"
                onClick={handleCreateSection}
                className={getToolbarButtonClasses(selectedNodeIds.length > 0)}
                title="Group selected nodes into a section"
              >
                Section
              </button>
              <button
                type="button"
                onClick={handleDuplicateSelection}
                disabled={selectedNodeIds.length === 0}
                className={`${getToolbarButtonClasses()} disabled:cursor-not-allowed disabled:opacity-40`}
                title="Duplicate selected nodes"
                aria-keyshortcuts="Control+D Meta+D"
              >
                Duplicate
              </button>
              <button
                type="button"
                onClick={event => handleDeleteSelection(event.currentTarget)}
                disabled={selectedNodeIds.length === 0 && selectedEdgeIds.length === 0}
                className={`${getToolbarButtonClasses()} disabled:cursor-not-allowed disabled:opacity-40`}
                title="Delete selected nodes or edges"
                aria-keyshortcuts="Delete Backspace"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => { void handleExportPng() }}
                className={getToolbarButtonClasses()}
                title="Export visible canvas to PNG"
                aria-keyshortcuts="Control+E Meta+E"
              >
                Export PNG
              </button>
            </>
          )}
        </div>

        {editingEdgeId ? (
          <div className="absolute right-4 top-4 z-[60] flex w-72 flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] p-3 shadow-[var(--glow-panel)]" data-canvas-export-exclude="true">
            <label className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--text-muted)]" htmlFor="canvas-edge-label">
              Connector label
            </label>
            <input
              id="canvas-edge-label"
              value={edgeLabelDraft}
              onChange={(event) => setEdgeLabelDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleSaveEdgeLabel()
                if (event.key === 'Escape') setEditingEdgeId(null)
              }}
              className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue-bright)]"
              placeholder="Describe the connection"
            />
            {activeEdgeMap.get(editingEdgeId)?.properties ? (
              <div className="canvas-er-relation-controls">
                <span>Source</span>
                <div className="canvas-er-segments" role="group" aria-label="Source cardinality">
                  {(['one', 'zero-one', 'many'] as const).map((cardinality) => (
                    <button
                      key={cardinality}
                      type="button"
                      aria-pressed={edgeRelationshipDraft.sourceCardinality === cardinality}
                      onClick={() => setEdgeRelationshipDraft((current) => ({ ...current, sourceCardinality: cardinality }))}
                    >
                      {cardinalityLabel(cardinality)}
                    </button>
                  ))}
                </div>
                <span>Target</span>
                <div className="canvas-er-segments" role="group" aria-label="Target cardinality">
                  {(['one', 'zero-one', 'many'] as const).map((cardinality) => (
                    <button
                      key={cardinality}
                      type="button"
                      aria-pressed={edgeRelationshipDraft.targetCardinality === cardinality}
                      onClick={() => setEdgeRelationshipDraft((current) => ({ ...current, targetCardinality: cardinality }))}
                    >
                      {cardinalityLabel(cardinality)}
                    </button>
                  ))}
                </div>
                <label className="canvas-er-identifying">
                  <input
                    type="checkbox"
                    checked={edgeRelationshipDraft.identifying}
                    onChange={(event) => setEdgeRelationshipDraft((current) => ({ ...current, identifying: event.target.checked }))}
                  />
                  Identifying relationship
                </label>
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingEdgeId(null)} className={getToolbarButtonClasses()}>
                Cancel
              </button>
              <button type="button" onClick={handleSaveEdgeLabel} className={getToolbarButtonClasses(true)}>
                Save
              </button>
            </div>
          </div>
        ) : null}

        <ReactFlow
          key={activeCanvasId}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={handleNodesChange}
          onEdgesChange={handleEdgesChange}
          onConnect={handleConnect}
          onSelectionChange={handleSelectionChange}
          onEdgeClick={handleEdgeClick}
          onMoveEnd={handleMoveEnd}
          defaultViewport={defaultViewport}
          fitView={!defaultViewport}
          fitViewOptions={{ padding: 0.2, maxZoom: 1.2 }}
          snapToGrid={!isDrawMode}
          snapGrid={[12, 12]}
          nodesDraggable={!nodesLocked && !isDrawMode}
          nodesConnectable={!nodesLocked && !isDrawMode}
          elementsSelectable={!isDrawMode}
          selectionOnDrag={!isDrawMode}
          multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
          defaultEdgeOptions={{ animated: false, type: 'smoothstep' }}
          onlyRenderVisibleElements
          minZoom={0.05}
          maxZoom={4}
        >
          <Controls showZoom={false} showInteractive={false} showFitView={false} />
          <MiniMap
            className="canvas-minimap"
            pannable
            zoomable
            nodeStrokeWidth={2}
            nodeColor="var(--bg-surface-3)"
            maskColor="color-mix(in srgb, var(--bg-surface-1) 72%, transparent)"
          />
        </ReactFlow>

        {isDrawMode && (
          <CanvasDrawLayer
            key={editingDrawing?.node.id ?? 'new-drawing'}
            onCommit={commitDrawing}
            isDrawMode={isDrawMode}
            editingDrawing={editingDrawing}
          />
        )}
      </div>


      {pendingSelectionDelete && (
        <ConfirmDialog
          title={`Delete ${pendingSelectionDeleteCount} selected canvas item${pendingSelectionDeleteCount === 1 ? '' : 's'}?`}
          body="This selection will be removed from the canvas. Type DELETE to confirm the multi-item delete."
          confirmLabel="Delete selection"
          confirmationText="DELETE"
          confirmationLabel="Type DELETE to confirm this canvas selection delete."
          isDanger
          returnFocus={pendingSelectionDelete.returnFocus}
          onCancel={() => setPendingSelectionDelete(null)}
          onConfirm={confirmDeleteSelection}
        />
      )}
    </section>
  )
}

export function CanvasEditor() {
  return (
    <ReactFlowProvider>
      <CanvasEditorInner />
    </ReactFlowProvider>
  )
}
