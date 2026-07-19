import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { CanvasStackParams } from '../navigation/AppNavigator'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CanvasEdge, CanvasNode } from '../types/workspace'

type Props = NativeStackScreenProps<CanvasStackParams, 'CanvasView'>
type Bounds = { minX: number; minY: number; width: number; height: number }
type CanvasNodeKind = 'sticky' | 'text' | 'shape' | 'drawing' | 'image' | 'page_reference' | 'section'

const colors = {
  background: '#0d0f12',
  surface: '#1a1c23',
  surfaceSoft: '#20242f',
  border: '#2a2d36',
  borderSoft: '#3a4052',
  text: '#e8eaed',
  muted: '#8b8f96',
  accent: '#6f7cf7',
  accentSoft: '#252a52',
  warning: '#f7c66f',
}

function readNodeProperties(node: CanvasNode): Record<string, unknown> {
  if (!node.properties) return {}
  try {
    const parsed: unknown = JSON.parse(node.properties)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function normalizeNodeType(nodeType: string): CanvasNodeKind {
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

function getBoardBounds(nodes: CanvasNode[]): Bounds {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, width: 720, height: 520 }
  }

  const raw = nodes.reduce(
    (bounds, node) => ({
      minX: Math.min(bounds.minX, node.position_x),
      minY: Math.min(bounds.minY, node.position_y),
      maxX: Math.max(bounds.maxX, node.position_x + node.width),
      maxY: Math.max(bounds.maxY, node.position_y + node.height),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  )
  return {
    minX: raw.minX - 80,
    minY: raw.minY - 80,
    width: Math.max(720, raw.maxX - raw.minX + 160),
    height: Math.max(520, raw.maxY - raw.minY + 160),
  }
}

function getNodeTitle(node: CanvasNode): string {
  const properties = readNodeProperties(node)
  if (typeof properties.title === 'string' && properties.title.trim()) return properties.title
  if (node.content.trim()) return node.content.trim()
  const kind = normalizeNodeType(node.node_type)
  if (kind === 'page_reference') return 'Page reference'
  if (kind === 'drawing') return 'Drawing'
  if (kind === 'image') return 'Image'
  if (kind === 'section') return 'Section'
  return 'Untitled'
}

function getNodeStyle(kind: CanvasNodeKind) {
  if (kind === 'section') return styles.sectionNode
  if (kind === 'text') return styles.textNode
  if (kind === 'shape') return styles.shapeNode
  if (kind === 'drawing') return styles.drawingNode
  if (kind === 'image') return styles.imageNode
  if (kind === 'page_reference') return styles.pageNode
  return styles.stickyNode
}

function CanvasEdgeLine({
  edge,
  nodesById,
  bounds,
  zoom,
}: {
  edge: CanvasEdge
  nodesById: Map<string, CanvasNode>
  bounds: Bounds
  zoom: number
}) {
  const source = nodesById.get(edge.source_node_id)
  const target = nodesById.get(edge.target_node_id)
  if (!source || !target) return null

  const startX = (source.position_x - bounds.minX + source.width / 2) * zoom
  const startY = (source.position_y - bounds.minY + source.height / 2) * zoom
  const endX = (target.position_x - bounds.minX + target.width / 2) * zoom
  const endY = (target.position_y - bounds.minY + target.height / 2) * zoom
  const length = Math.hypot(endX - startX, endY - startY)
  const angle = `${Math.atan2(endY - startY, endX - startX)}rad`
  const label = edge.label?.trim()

  return (
    <View pointerEvents="none" style={styles.edgeLayer}>
      <View
        style={[
          styles.edgeLine,
          {
            width: length,
            left: startX,
            top: startY,
            transform: [{ rotate: angle }],
          },
        ]}
      />
      {label ? (
        <Text
          style={[
            styles.edgeLabel,
            {
              left: (startX + endX) / 2 - 42,
              top: (startY + endY) / 2 - 12,
            },
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
      ) : null}
    </View>
  )
}

function CanvasNodeView({ node, bounds, zoom }: { node: CanvasNode; bounds: Bounds; zoom: number }) {
  const kind = normalizeNodeType(node.node_type)
  const title = getNodeTitle(node)
  const childCount = kind === 'section'
    ? (readNodeProperties(node).childIds as unknown[] | undefined)?.length ?? 0
    : 0
  return (
    <View
      style={[
        styles.node,
        getNodeStyle(kind),
        {
          left: (node.position_x - bounds.minX) * zoom,
          top: (node.position_y - bounds.minY) * zoom,
          width: Math.max(64, node.width * zoom),
          height: Math.max(44, node.height * zoom),
          padding: Math.max(6, 10 * zoom),
        },
      ]}
      accessibilityRole="summary"
      accessibilityLabel={`${kind} node: ${title}`}
    >
      <Text style={[styles.nodeTitle, { fontSize: Math.max(10, 13 * zoom) }]} numberOfLines={kind === 'section' ? 1 : 4}>
        {title}
      </Text>
      {kind === 'section' ? (
        <Text style={[styles.nodeMeta, { fontSize: Math.max(9, 11 * zoom) }]}>{childCount} items</Text>
      ) : null}
      {kind === 'drawing' ? <Text style={styles.nodeMeta}>Read-only sketch</Text> : null}
    </View>
  )
}

export default function CanvasViewScreen({ route }: Props) {
  const { canvasId } = route.params
  const currentCanvas = useWorkspaceStore((state) => state.currentCanvas)
  const loadCanvasDetail = useWorkspaceStore((state) => state.loadCanvasDetail)
  const [zoom, setZoom] = useState(0.75)
  const [refreshing, setRefreshing] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const load = useCallback(async () => {
    setIsLoading(true)
    try {
      await loadCanvasDetail(canvasId)
    } catch (error) {
      Alert.alert('Canvas load failed', String(error))
    } finally {
      setIsLoading(false)
    }
  }, [canvasId, loadCanvasDetail])

  useEffect(() => {
    void load()
  }, [load])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadCanvasDetail(canvasId)
    } catch (error) {
      Alert.alert('Canvas refresh failed', String(error))
    } finally {
      setRefreshing(false)
    }
  }, [canvasId, loadCanvasDetail])

  const canvas = currentCanvas?.canvas.id === canvasId ? currentCanvas : null
  const nodes = useMemo(() => canvas?.nodes.filter((node) => !node.is_deleted) ?? [], [canvas?.nodes])
  const edges = useMemo(() => canvas?.edges.filter((edge) => !edge.is_deleted) ?? [], [canvas?.edges])
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const bounds = useMemo(() => getBoardBounds(nodes), [nodes])
  const boardWidth = bounds.width * zoom
  const boardHeight = bounds.height * zoom

  if (isLoading && !canvas) {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator color={colors.accent} />
      </View>
    )
  }

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <Text style={styles.toolbarText}>{nodes.length} nodes</Text>
        <View style={styles.zoomControls}>
          <TouchableOpacity
            style={styles.zoomButton}
            onPress={() => setZoom((value) => Math.max(0.35, Number((value - 0.15).toFixed(2))))}
            accessibilityRole="button"
            accessibilityLabel="Zoom canvas out"
          >
            <Text style={styles.zoomText}>-</Text>
          </TouchableOpacity>
          <Text style={styles.zoomValue}>{Math.round(zoom * 100)}%</Text>
          <TouchableOpacity
            style={styles.zoomButton}
            onPress={() => setZoom((value) => Math.min(2, Number((value + 0.15).toFixed(2))))}
            accessibilityRole="button"
            accessibilityLabel="Zoom canvas in"
          >
            <Text style={styles.zoomText}>+</Text>
          </TouchableOpacity>
        </View>
      </View>
      <ScrollView
        style={styles.verticalScroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
      >
        <ScrollView horizontal>
          <View style={[styles.board, { width: boardWidth, height: boardHeight }]}>
            {edges.map((edge) => (
              <CanvasEdgeLine key={edge.id} edge={edge} nodesById={nodesById} bounds={bounds} zoom={zoom} />
            ))}
            {nodes.map((node) => (
              <CanvasNodeView key={node.id} node={node} bounds={bounds} zoom={zoom} />
            ))}
            {nodes.length === 0 ? <Text style={styles.empty}>This canvas has no synced nodes yet.</Text> : null}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  loadingScreen: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.surface,
  },
  toolbarText: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  zoomControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  zoomButton: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
    backgroundColor: colors.accentSoft,
    borderWidth: 1,
    borderColor: colors.borderSoft,
  },
  zoomText: { color: colors.text, fontSize: 18, fontWeight: '700' },
  zoomValue: { width: 48, textAlign: 'center', color: colors.text, fontSize: 13, fontWeight: '700' },
  verticalScroll: { flex: 1 },
  board: {
    position: 'relative',
    backgroundColor: colors.background,
    overflow: 'hidden',
  },
  edgeLayer: { position: 'absolute', left: 0, top: 0 },
  edgeLine: {
    position: 'absolute',
    height: 2,
    backgroundColor: colors.borderSoft,
    transformOrigin: '0px 1px',
  },
  edgeLabel: {
    position: 'absolute',
    minWidth: 84,
    maxWidth: 160,
    borderRadius: 6,
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 3,
    color: colors.text,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    fontSize: 11,
    textAlign: 'center',
  },
  node: {
    position: 'absolute',
    borderWidth: 1,
    borderRadius: 8,
    overflow: 'hidden',
  },
  stickyNode: { backgroundColor: colors.surfaceSoft, borderColor: colors.border },
  textNode: { backgroundColor: colors.background, borderColor: colors.border },
  shapeNode: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  drawingNode: { backgroundColor: colors.background, borderColor: colors.warning },
  imageNode: { backgroundColor: colors.surface, borderColor: colors.borderSoft },
  pageNode: { backgroundColor: colors.surface, borderColor: colors.accent },
  sectionNode: { backgroundColor: colors.background, borderColor: colors.borderSoft, borderStyle: 'dashed' },
  nodeTitle: { color: colors.text, fontWeight: '700' },
  nodeMeta: { color: colors.muted, marginTop: 6, fontSize: 11 },
  empty: { color: colors.muted, margin: 32, fontSize: 14 },
})
