import type { CanvasEdge, CanvasNode } from '../types/workspace'

export type CanvasHistorySnapshot = {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export type CanvasHistoryEntry = {
  id: string
  label: string
  before: CanvasHistorySnapshot
  after: CanvasHistorySnapshot
}

export type CanvasHistoryApi = {
  upsertNode: (node: CanvasNode) => Promise<void>
  upsertEdge: (edge: CanvasEdge) => Promise<void>
  deleteNode: (nodeId: string) => Promise<void>
  deleteEdge: (edgeId: string) => Promise<void>
}

const cloneNode = (node: CanvasNode): CanvasNode => ({ ...node })
const cloneEdge = (edge: CanvasEdge): CanvasEdge => ({ ...edge })

export function createCanvasSnapshot(nodes: CanvasNode[], edges: CanvasEdge[]): CanvasHistorySnapshot {
  return {
    nodes: nodes.map(cloneNode),
    edges: edges.map(cloneEdge),
  }
}

export function canvasSnapshotsEqual(left: CanvasHistorySnapshot, right: CanvasHistorySnapshot): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

export async function applyCanvasSnapshot(
  current: CanvasHistorySnapshot,
  target: CanvasHistorySnapshot,
  api: CanvasHistoryApi,
): Promise<void> {
  const targetNodeIds = new Set(target.nodes.map((node) => node.id))
  const targetEdgeIds = new Set(target.edges.map((edge) => edge.id))

  for (const edge of current.edges) {
    if (!targetEdgeIds.has(edge.id)) {
      await api.deleteEdge(edge.id)
    }
  }
  for (const node of current.nodes) {
    if (!targetNodeIds.has(node.id)) {
      await api.deleteNode(node.id)
    }
  }
  for (const node of target.nodes) {
    await api.upsertNode(node)
  }
  for (const edge of target.edges) {
    await api.upsertEdge(edge)
  }
}
