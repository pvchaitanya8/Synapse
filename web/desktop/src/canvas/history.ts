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
  applyOperation?: (operation: {
    upsertNodes: CanvasNode[]
    upsertEdges: CanvasEdge[]
    deleteNodeIds: string[]
    deleteEdgeIds: string[]
  }) => Promise<void>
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
  const deleteEdgeIds = current.edges.filter((edge) => !targetEdgeIds.has(edge.id)).map((edge) => edge.id)
  const deleteNodeIds = current.nodes.filter((node) => !targetNodeIds.has(node.id)).map((node) => node.id)

  if (api.applyOperation) {
    await api.applyOperation({
      upsertNodes: target.nodes,
      upsertEdges: target.edges,
      deleteNodeIds,
      deleteEdgeIds,
    })
    return
  }

  for (const edgeId of deleteEdgeIds) {
    await api.deleteEdge(edgeId)
  }
  for (const nodeId of deleteNodeIds) {
    await api.deleteNode(nodeId)
  }
  for (const node of target.nodes) {
    await api.upsertNode(node)
  }
  for (const edge of target.edges) {
    await api.upsertEdge(edge)
  }
}
