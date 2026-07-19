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
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type Viewport,
} from '@xyflow/react'
import { invoke } from '@tauri-apps/api/core'
import { getStroke } from 'perfect-freehand'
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
import { ImageNode, type ImageNodeData } from '../canvas/nodes/ImageNode'
import { parseImageNodePayload } from '../canvas/nodes/imageTypes'
import {
  PageReferenceNode,
  type PageReferenceNodeData,
} from '../canvas/nodes/PageReferenceNode'
import { parsePageReferencePayload } from '../canvas/nodes/pageReferenceTypes'
import { ShapeNode, type ShapeNodeData } from '../canvas/nodes/ShapeNode'
import { getShapeKind, type ShapeKind } from '../canvas/nodes/shapeTypes'
import { SectionNode, type SectionNodeData } from '../canvas/nodes/SectionNode'
import { parseSectionNodeProperties } from '../canvas/nodes/sectionTypes'
import { generateHlc, useWorkspaceStore } from '../store/workspaceStore'
import type { CanvasEdge, CanvasNode, Page } from '../types/workspace'
import { isTypingTarget } from '../utils/shortcuts'
import ConfirmDialog from './ConfirmDialog'
import FreezeDialog from './FreezeDialog'

type CanvasFlowNodeData = Record<string, unknown> & {
  node: CanvasNode
  onContentBlur: (nodeId: string, nextContent: string) => void
}

type CanvasFlowNode = Node<
  CanvasFlowNodeData | DrawingNodeData | ShapeNodeData | ImageNodeData | PageReferenceNodeData | SectionNodeData
>
type CanvasFlowEdge = Edge
type TextNodeVariant = 'sticky' | 'text'
type CanvasToolbarMode = 'draw' | 'tools'
type CanvasCreatableNodeType = 'sticky' | 'text' | 'drawing'

type PendingCanvasSelectionDelete = {
  nodeIds: string[]
  edgeIds: string[]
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

function normalizeNodeType(nodeType: string): 'sticky' | 'text' | 'shape' | 'drawing' | 'image' | 'page_reference' | 'section' {
  if (
    nodeType === 'sticky' ||
    nodeType === 'text' ||
    nodeType === 'shape' ||
    nodeType === 'drawing' ||
    nodeType === 'image' ||
    nodeType === 'page_reference' ||
    nodeType === 'section'
  ) {
    return nodeType
  }
  return 'sticky'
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
  return {
    id: crypto.randomUUID(),
    canvas_id: canvasId,
    node_type: type,
    content: type === 'drawing' ? JSON.stringify({ paths: [], bounds: { width: 240, height: 140 } }) : isSection ? 'Section' : '',
    content_hash: '',
    position_x: 120,
    position_y: 120,
    width: isSection ? 360 : isImage ? 320 : isReference ? 240 : type === 'shape' ? (isLinearShape ? 260 : 220) : 240,
    height: isSection ? 240 : isImage ? 220 : isReference ? 132 : type === 'shape' ? (isLinearShape ? 80 : 140) : 140,
    color: null,
    properties,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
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

const menuButtonClasses =
  'px-3 py-1.5 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)]'

const pickerButtonClasses =
  'px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)]'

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
  sticky: StickyNode,
  text: TextNode,
  shape: ShapeNode,
  drawing: DrawingNode,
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
      getStroke(localPoints, { size: stroke.width, thinning: 0.5, smoothing: 0.5, streamline: 0.5 }),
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
  return points.some(([x, y]) => Math.hypot(x - localPoint[0], y - localPoint[1]) <= radius)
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
  viewport,
}: {
  onCommit: (payload: DrawingCommitPayload) => void
  isDrawMode: boolean
  editingDrawing: ActiveDrawingEdit | null
  viewport: Viewport
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const editOrigin = useMemo(
    () =>
      editingDrawing
        ? {
            x: editingDrawing.node.position_x * viewport.zoom + viewport.x,
            y: editingDrawing.node.position_y * viewport.zoom + viewport.y,
          }
        : null,
    [editingDrawing, viewport.x, viewport.y, viewport.zoom],
  )
  const [tool, setTool] = useState<DrawingTool>('pen')
  const [strokeColor, setStrokeColor] = useState('var(--accent-blue-bright)')
  const [strokeWidth, setStrokeWidth] = useState(4)
  const [currentStroke, setCurrentStroke] = useState<number[][]>([])
  const [strokes, setStrokes] = useState<StrokeData[]>([])
  const [committedPaths, setCommittedPaths] = useState<DrawingPath[]>(() => editingDrawing?.paths ?? [])
  const [history, setHistory] = useState<Array<{ paths: DrawingPath[]; strokes: StrokeData[] }>>([])

  useEffect(() => {
    if (!canvasRef.current) return
    const ctx = canvasRef.current.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height)

    if (editOrigin) {
      ctx.save()
      ctx.translate(editOrigin.x, editOrigin.y)
      for (const path of committedPaths) {
        const path2d = new Path2D(path.d)
        ctx.globalAlpha = path.opacity ?? 1
        ctx.fillStyle = path.stroke
        ctx.strokeStyle = path.stroke
        ctx.lineWidth = Math.max(1, path.strokeWidth / 4)
        ctx.fill(path2d)
        ctx.stroke(path2d)
      }
      ctx.restore()
      ctx.globalAlpha = 1
    }

    for (const stroke of strokes) {
      if (stroke.points.length === 0) continue
      const pathData = getSvgPathFromStroke(
        getStroke(stroke.points, { size: stroke.width, thinning: 0.5, smoothing: 0.5, streamline: 0.5 }),
      )
      const path2d = new Path2D(pathData)
      ctx.globalAlpha = stroke.tool === 'highlighter' ? 0.38 : 1
      ctx.fillStyle = stroke.color
      ctx.fill(path2d)
    }

    if (currentStroke.length > 0 && tool !== 'eraser') {
      const currentWidth = tool === 'highlighter' ? Math.max(strokeWidth, 12) : strokeWidth
      const pathData = getSvgPathFromStroke(
        getStroke(currentStroke, { size: currentWidth, thinning: 0.5, smoothing: 0.5, streamline: 0.5 }),
      )
      const path2d = new Path2D(pathData)
      ctx.globalAlpha = tool === 'highlighter' ? 0.38 : 1
      ctx.fillStyle = strokeColor
      ctx.fill(path2d)
    }

    if (currentStroke.length > 0 && tool === 'eraser') {
      const [x, y] = currentStroke[currentStroke.length - 1]
      ctx.globalAlpha = 1
      ctx.strokeStyle = 'var(--text-primary)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(x, y, 12, 0, Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }, [committedPaths, currentStroke, editOrigin, strokeColor, strokeWidth, strokes, tool])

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

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawMode) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return
    setCurrentStroke([[event.clientX - rect.left, event.clientY - rect.top, event.pressure]])
  }

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawMode || currentStroke.length === 0) return
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return
    setCurrentStroke([...currentStroke, [event.clientX - rect.left, event.clientY - rect.top, event.pressure]])
  }

  const eraseAtPoints = useCallback((points: number[][]) => {
    pushHistory()
    const radius = 16
    if (editOrigin) {
      const localPoints = points.map(([x, y, pressure]) => [x - editOrigin.x, y - editOrigin.y, pressure])
      setCommittedPaths((paths) =>
        paths.filter((path) => !localPoints.some((point) => hasPointNearPath(path.points, point, radius))),
      )
    }
    setStrokes((items) =>
      items.filter((stroke) =>
        !points.some(([x, y]) => stroke.points.some(([sx, sy]) => Math.hypot(sx - x, sy - y) <= radius)),
      ),
    )
  }, [editOrigin, pushHistory])

  const handlePointerUp = () => {
    if (!isDrawMode || currentStroke.length === 0) return
    if (tool === 'eraser') {
      eraseAtPoints(currentStroke)
      setCurrentStroke([])
      return
    }
    pushHistory()
    setStrokes([
      ...strokes,
      {
        points: currentStroke,
        color: strokeColor,
        width: tool === 'highlighter' ? Math.max(strokeWidth, 12) : strokeWidth,
        tool,
      },
    ])
    setCurrentStroke([])
  }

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
      <canvas
        ref={canvasRef}
        width={3000}
        height={3000}
        style={{ pointerEvents: 'all', zIndex: 10 }}
        className="absolute inset-0"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      />
      <div className="fixed top-20 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-3 rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-4 py-2 shadow-[var(--glow-panel)]">
        <button type="button" onClick={() => setTool('pen')} className={getToolbarButtonClasses(tool === 'pen')}>Pen</button>
        <button type="button" onClick={() => setTool('highlighter')} className={getToolbarButtonClasses(tool === 'highlighter')}>Highlighter</button>
        <button type="button" onClick={() => setTool('eraser')} className={getToolbarButtonClasses(tool === 'eraser')}>Eraser</button>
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
        <button type="button" onClick={handleUndo} className={getToolbarButtonClasses()} disabled={history.length === 0}>
          Undo
        </button>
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
  const updateCanvasViewport = useWorkspaceStore((state) => state.updateCanvasViewport)

  const [toolbarMode, setToolbarMode] = useState<CanvasToolbarMode>('draw')
  const [isDrawMode, setIsDrawMode] = useState(false)
  const [isFreezeOpen, setIsFreezeOpen] = useState(false)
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
  const [historyRevision, setHistoryRevision] = useState(0)
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [pendingSelectionDelete, setPendingSelectionDelete] = useState<PendingCanvasSelectionDelete | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const canvasAreaRef = useRef<HTMLDivElement>(null)
  const undoStackRef = useRef<CanvasHistoryEntry[]>([])
  const redoStackRef = useRef<CanvasHistoryEntry[]>([])
  const isApplyingHistoryRef = useRef(false)

  const { zoomIn, zoomOut, getViewport } = useReactFlow()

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
  const editingDrawing = useMemo<ActiveDrawingEdit | null>(() => {
    const node = editingDrawingId ? activeNodeMap.get(editingDrawingId) : null
    if (!node || node.node_type !== 'drawing') return null
    const parsed = parseDrawingContent(node.content, node.width, node.height)
    return { node, paths: parsed.paths, bounds: parsed.bounds }
  }, [activeNodeMap, editingDrawingId])

  const nodeCount = activeNodes.length
  const viewportState = activeCanvas?.viewport_state ?? null
  const canUndo = historyRevision >= 0 && undoStackRef.current.length > 0
  const canRedo = historyRevision >= 0 && redoStackRef.current.length > 0

  const getCurrentSnapshot = useCallback(
    () => createCanvasSnapshot(activeNodes, activeEdges),
    [activeEdges, activeNodes],
  )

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
      isApplyingHistoryRef.current = true
      try {
        await applyCanvasSnapshot(getCurrentSnapshot(), target, {
          upsertNode: upsertCanvasNode,
          upsertEdge: upsertCanvasEdge,
          deleteNode: deleteCanvasNode,
          deleteEdge: deleteCanvasEdge,
        })
      } finally {
        isApplyingHistoryRef.current = false
      }
    },
    [deleteCanvasEdge, deleteCanvasNode, getCurrentSnapshot, upsertCanvasEdge, upsertCanvasNode],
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

  const handleOpenPageReference = useCallback(
    (pageId: string) => {
      if (pagesById.has(pageId)) setActivePage(pageId)
    },
    [pagesById, setActivePage],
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
          style: { width: node.width, height: node.height },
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
        return {
          id: node.id,
          type: 'page_reference',
          position: { x: node.position_x, y: node.position_y },
          style: { width: node.width, height: node.height },
          data: {
            node,
            pageId,
            page: pageId ? pagesById.get(pageId) ?? null : null,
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
      return {
        id: node.id,
        type: nodeType,
        position: { x: node.position_x, y: node.position_y },
        style: { width: node.width, height: node.height },
        data: { node, onContentBlur: handleNodeContentBlur },
      } as Node<CanvasFlowNodeData>
    }),
    [activeNodes, handleEditDrawing, handleNodeContentBlur, handleOpenPageReference, handleSectionContentBlur, pagesById],
  )

  const reactFlowEdges = useMemo<CanvasFlowEdge[]>(
    () => activeEdges.map((edge) => ({
      id: edge.id,
      source: edge.source_node_id,
      target: edge.target_node_id,
      label: edge.label ?? undefined,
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
      for (const nodeId of nodeIds) {
        void deleteCanvasNode(nodeId)
      }
      for (const edgeId of edgeIdsToDelete) {
        void deleteCanvasEdge(edgeId)
      }
      setSelectedNodeIds((current) => current.filter((nodeId) => !nodeIds.has(nodeId)))
      setSelectedEdgeIds((current) => current.filter((edgeId) => !edgeIdsToDelete.has(edgeId)))
      setEditingEdgeId((current) => current && edgeIdsToDelete.has(current) ? null : current)
    },
    [activeEdges, activeNodes, deleteCanvasEdge, deleteCanvasNode, getCurrentSnapshot, recordHistoryEntry],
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
        for (const nodeId of updatedNodeIds) {
          const currentNode = activeNodeMap.get(nodeId)
          const patch = updatesByNodeId.get(nodeId)
          if (!currentNode || !patch) continue
          void upsertCanvasNode({ ...currentNode, ...patch })
        }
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
      upsertCanvasNode,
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
        for (const edgeId of removedEdgeIds) {
          void deleteCanvasEdge(edgeId)
        }
        setSelectedEdgeIds((current) => current.filter((edgeId) => !removedEdgeIds.has(edgeId)))
        setEditingEdgeId((current) => current && removedEdgeIds.has(current) ? null : current)
      }
    },
    [activeEdges, activeNodes, deleteCanvasEdge, getCurrentSnapshot, onEdgesChangeInternal, recordHistoryEntry],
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
    [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, setEdges, upsertCanvasEdge],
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
  }, [activeEdgeMap, activeEdges, activeNodes, edgeLabelDraft, editingEdgeId, getCurrentSnapshot, recordHistoryEntry, upsertCanvasEdge])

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
    const section = createNewCanvasNode(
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
    }
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create section', before, createCanvasSnapshot([...activeNodes, section], activeEdges))
    void upsertCanvasNode(section)
  }, [activeCanvasId, activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, recordHistoryEntry, selectedNodeIds, upsertCanvasNode])

  const handleDeleteSelection = useCallback(() => {
    if (selectedNodeIds.length === 0 && selectedEdgeIds.length === 0) return
    setPendingSelectionDelete({
      nodeIds: [...selectedNodeIds],
      edgeIds: [...selectedEdgeIds],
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
      void upsertCanvasNode(nextNode)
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
      void upsertCanvasEdge(nextEdge)
    }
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
    collectSectionCascadeIds,
    getCurrentSnapshot,
    recordHistoryEntry,
    selectedNodeIds,
    upsertCanvasEdge,
    upsertCanvasNode,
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
      for (const nodeId of nodeIds) {
        const node = activeNodeMap.get(nodeId)
        if (!node) continue
        void upsertCanvasNode({
          ...node,
          position_x: node.position_x + deltaX,
          position_y: node.position_y + deltaY,
        })
      }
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
      upsertCanvasNode,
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
    if (!activeCanvasId || payload.paths.length === 0) return

    if (payload.targetNodeId) {
      const currentNode = activeNodeMap.get(payload.targetNodeId)
      if (!currentNode) return
      const nextNode = {
        ...currentNode,
        content: JSON.stringify({ paths: payload.paths, bounds: payload.bounds }),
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
    const viewport = getViewport()
    node.position_x = (payload.origin.x - viewport.x) / viewport.zoom
    node.position_y = (payload.origin.y - viewport.y) / viewport.zoom
    node.content = JSON.stringify({ paths: payload.paths, bounds: payload.bounds })
    node.width = payload.bounds.width
    node.height = payload.bounds.height
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create drawing', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node)
  }, [activeCanvasId, activeEdges, activeNodeMap, activeNodes, getCurrentSnapshot, getViewport, recordHistoryEntry, upsertCanvasNode])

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
    const node = createNewCanvasNode(activeCanvasId, type)
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create node', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode])

  const handleCreateShape = useCallback((shapeKind: ShapeKind) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = createNewCanvasNode(activeCanvasId, 'shape', shapeKind)
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create shape', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode])

  const handleCreateImageNode = useCallback((image: ImageUploadPayload) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = createNewCanvasNode(
      activeCanvasId,
      'image',
      'rectangle',
      JSON.stringify(image),
    )
    node.content = image.alt
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create image', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode])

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
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()))
      const src = await invoke<string>('save_image_to_vault', {
        vaultId: activeCanvas.vault_id,
        fileName: file.name,
        bytes,
      })
      handleCreateImageNode({ src, fileName: file.name, alt: file.name })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setImageUploadError(message || 'Failed to upload image.')
    } finally {
      setIsImageUploading(false)
      if (imageInputRef.current) imageInputRef.current.value = ''
    }
  }, [activeCanvas?.vault_id, handleCreateImageNode])

  const handleCreatePageReference = useCallback((page: Page) => {
    setShowNodePicker(false)
    setShowShapePicker(false)
    setShowPagePicker(false)
    setEditingDrawingId(null)
    setIsDrawMode(false)
    if (!activeCanvasId) return
    const node = createNewCanvasNode(
      activeCanvasId,
      'page_reference',
      'rectangle',
      JSON.stringify({ pageId: page.id }),
    )
    node.content = page.title
    const before = getCurrentSnapshot()
    recordHistoryEntry('Create page reference', before, createCanvasSnapshot([...activeNodes, node], activeEdges))
    void upsertCanvasNode(node)
  }, [activeCanvasId, activeEdges, activeNodes, getCurrentSnapshot, recordHistoryEntry, upsertCanvasNode])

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
    <section className="relative flex h-full flex-col rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold text-[var(--text-primary)]">{activeCanvas?.title ?? 'Canvas Editor'}</h2>
        <div className="relative">
          <input
            ref={imageInputRef}
            type="file"
            accept={SUPPORTED_IMAGE_ACCEPT}
            className="hidden"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              if (file) void handleImageFile(file)
            }}
          />
          <button
            type="button"
            onClick={() => setShowNodePicker(!showNodePicker)}
            className="rounded-[var(--radius-md)] bg-[var(--accent-blue-bright)] px-3 py-2 text-sm font-semibold text-[var(--text-primary)] transition-all duration-150 hover:bg-[var(--accent-blue-mid)] active:scale-[0.98]"
          >
            Add Node
          </button>
          {showNodePicker && (
            <div className="absolute right-0 top-12 z-50 flex w-40 flex-col rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] shadow-[var(--glow-panel)]">
              <button type="button" onClick={() => handleCreateNode('sticky')} className={pickerButtonClasses}>Sticky</button>
              <button type="button" onClick={() => handleCreateNode('text')} className={pickerButtonClasses}>Text Box</button>
              <button type="button" onClick={() => handleCreateNode('drawing')} className={pickerButtonClasses}>Drawing</button>
              <button type="button" onClick={handleCreateSection} className={pickerButtonClasses}>Section</button>
              <button type="button" onClick={() => imageInputRef.current?.click()} className={pickerButtonClasses}>Image</button>
              <div className="border-t border-[var(--border-subtle)]" />
              <button type="button" onClick={() => handleCreateShape('rectangle')} className={pickerButtonClasses}>Rectangle</button>
              <button type="button" onClick={() => handleCreateShape('ellipse')} className={pickerButtonClasses}>Ellipse</button>
              <button type="button" onClick={() => handleCreateShape('diamond')} className={pickerButtonClasses}>Diamond</button>
              <button type="button" onClick={() => handleCreateShape('arrow')} className={pickerButtonClasses}>Arrow</button>
              <button type="button" onClick={() => handleCreateShape('line')} className={pickerButtonClasses}>Line</button>
              <div className="border-t border-[var(--border-subtle)]" />
              {pagesForActiveCanvas.length > 0 ? (
                pagesForActiveCanvas.slice(0, 8).map((page) => (
                  <button key={page.id} type="button" onClick={() => handleCreatePageReference(page)} className={pickerButtonClasses}>
                    Page: {page.title}
                  </button>
                ))
              ) : (
                <div className="px-4 py-2 text-sm text-[var(--text-muted)]">No pages</div>
              )}
            </div>
          )}
        </div>
      </div>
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
          <button
            type="button"
            onClick={() => setIsMenuOpen(true)}
            className="rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-3 py-1 text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)]"
          >
            Menu
          </button>
          {isMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setIsMenuOpen(false)} />
              <div className="absolute left-0 top-10 z-50 flex w-24 flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] shadow-[var(--glow-panel)]">
                <button type="button" onClick={() => { setToolbarMode('draw'); setIsMenuOpen(false) }} className={menuButtonClasses}>Draw</button>
                <button type="button" onClick={() => { setToolbarMode('tools'); setIsMenuOpen(false) }} className={menuButtonClasses}>Tools</button>
              </div>
            </>
          )}
        </div>

        <div
          className="fixed left-1/2 top-10 z-50 flex -translate-x-1/2 items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-3 py-1.5 shadow-[var(--glow-panel)]"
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
              <button type="button" onClick={() => handleCreateNode('sticky')} className={getToolbarButtonClasses()} title="Add sticky note">Sticky</button>
              <button type="button" onClick={() => handleCreateNode('text')} className={getToolbarButtonClasses()} title="Add text box">Text</button>
              <button type="button" onClick={handleCreateSection} className={getToolbarButtonClasses()} title="Create section">Section</button>
              <button type="button" onClick={() => imageInputRef.current?.click()} className={getToolbarButtonClasses()} title="Add image">Image</button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowShapePicker((current) => !current)}
                  className={getToolbarButtonClasses(showShapePicker)}
                  title="Add shape"
                  aria-expanded={showShapePicker}
                >
                  Shapes
                </button>
                {showShapePicker ? (
                  <div className="absolute left-0 top-10 z-[70] flex w-36 flex-col overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] shadow-[var(--glow-panel)]">
                    <button type="button" onClick={() => handleCreateShape('rectangle')} className={pickerButtonClasses}>Rectangle</button>
                    <button type="button" onClick={() => handleCreateShape('ellipse')} className={pickerButtonClasses}>Ellipse</button>
                    <button type="button" onClick={() => handleCreateShape('diamond')} className={pickerButtonClasses}>Diamond</button>
                    <button type="button" onClick={() => handleCreateShape('arrow')} className={pickerButtonClasses}>Arrow</button>
                    <button type="button" onClick={() => handleCreateShape('line')} className={pickerButtonClasses}>Line</button>
                  </div>
                ) : null}
              </div>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowPagePicker((current) => !current)}
                  className={getToolbarButtonClasses(showPagePicker)}
                  title="Add page reference"
                  aria-expanded={showPagePicker}
                >
                  Page Ref
                </button>
                {showPagePicker ? (
                  <div className="absolute left-0 top-10 z-[70] max-h-72 w-48 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] shadow-[var(--glow-panel)]">
                    {pagesForActiveCanvas.length > 0 ? (
                      pagesForActiveCanvas.map((page) => (
                        <button key={page.id} type="button" onClick={() => handleCreatePageReference(page)} className={pickerButtonClasses}>
                          {page.title}
                        </button>
                      ))
                    ) : (
                      <div className="px-4 py-2 text-sm text-[var(--text-muted)]">No pages in this vault</div>
                    )}
                  </div>
                ) : null}
              </div>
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
                onClick={handleDeleteSelection}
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
              <button type="button" onClick={() => setIsFreezeOpen(true)} className={getToolbarButtonClasses()} title="Open recovery">Freeze</button>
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
          snapToGrid={!isDrawMode}
          snapGrid={[12, 12]}
          nodesDraggable={!nodesLocked && !isDrawMode}
          nodesConnectable={!nodesLocked && !isDrawMode}
          elementsSelectable={nodeCount < 200}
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
            viewport={getViewport()}
          />
        )}
      </div>

      {isFreezeOpen && (
        <FreezeDialog pageId={activeCanvasId} onClose={() => setIsFreezeOpen(false)} />
      )}

      {pendingSelectionDelete && (
        <ConfirmDialog
          title={`Delete ${pendingSelectionDeleteCount} selected canvas item${pendingSelectionDeleteCount === 1 ? '' : 's'}?`}
          body="This selection will be removed from the canvas. Type DELETE to confirm the multi-item delete."
          confirmLabel="Delete selection"
          confirmationText="DELETE"
          confirmationLabel="Type DELETE to confirm this canvas selection delete."
          isDanger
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
