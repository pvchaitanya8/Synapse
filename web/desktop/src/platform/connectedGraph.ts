import { browserRequest } from './browserSession'
import type { AuthoredGraphEntityType, GraphEdgeType, GraphEntityType } from '../components/KnowledgeGraphFiltersData'

export type GraphNodeIdentity = { kind: GraphEntityType; id: string }
export type ConnectedGraphNode = GraphNodeIdentity & { title: string; revision: string; starts_at: string | null }
export type ConnectedGraphLink = { id: string; kind: GraphEdgeType; origin: 'authored' | 'canvas_reference';
  source: GraphNodeIdentity; target: GraphNodeIdentity; created_at: string | null; revision: string | null }
export type ConnectedGraph = { nodes: ConnectedGraphNode[]; links: ConnectedGraphLink[]; partial: boolean }
export type ConnectedGraphPath = Pick<ConnectedGraph, 'nodes' | 'links'>
export type SavedGraphViewSettings = { mode: 'graph' | 'list'; kinds: GraphEntityType[]; relations: GraphEdgeType[] }
export type SavedGraphViewInput = { name: string; settings: SavedGraphViewSettings }
export type SavedGraphView = SavedGraphViewInput & { id: string; archived: boolean }
export type GraphCheckpoint = { id: string; captured_at: string }
export type GraphHistoryPresence = 'both' | 'earlier' | 'later'
export type GraphHistory = {
  earlier: GraphCheckpoint
  later: GraphCheckpoint
  nodes: (ConnectedGraphNode & { presence: GraphHistoryPresence })[]
  links: (ConnectedGraphLink & { presence: GraphHistoryPresence })[]
  partial: boolean
}
const root = (vault: string) => `/vaults/${encodeURIComponent(vault)}/connected-graph`
const viewPath = (vault: string, id: string) => `${root(vault)}/views/${encodeURIComponent(id)}`

export function readGraphViews(vault: string, signal: AbortSignal) {
  return browserRequest<SavedGraphView[]>(root(vault) + '/views', { signal, cache: 'no-store' })
}

export function checkGraphView(vault: string, id: string, signal: AbortSignal) {
  return browserRequest<SavedGraphView>(viewPath(vault, id), { signal, cache: 'no-store' })
}

export function saveGraphView(vault: string, id: string, input: SavedGraphViewInput, signal: AbortSignal) {
  return browserRequest<SavedGraphView>(viewPath(vault, id), { method: 'PUT', body: JSON.stringify(input), signal })
}

export function archiveGraphView(vault: string, id: string, signal: AbortSignal) {
  return browserRequest<SavedGraphView>(viewPath(vault, id) + '/archive', { method: 'PUT', signal })
}

export function readConnectedGraph(vault: string, anchor: GraphNodeIdentity | null, signal: AbortSignal) {
  const search = anchor ? new URLSearchParams({ anchor_kind: anchor.kind, anchor_id: anchor.id }) : null
  return browserRequest<ConnectedGraph>(root(vault) + (search ? `?${search}` : ''), { signal, cache: 'no-store' })
}

export function resolveConnectedGraphNode(vault: string, kind: GraphEntityType, id: string, signal: AbortSignal) {
  return browserRequest<ConnectedGraphNode>(`${root(vault)}/nodes/${kind}/${encodeURIComponent(id)}`, { signal, cache: 'no-store' })
}

export function readConnectedGraphPath(vault: string, source: GraphNodeIdentity, target: GraphNodeIdentity,
  kinds: GraphEntityType[], relations: GraphEdgeType[], signal: AbortSignal) {
  const query = new URLSearchParams({ source_kind: source.kind, source_id: source.id, target_kind: target.kind, target_id: target.id })
  for (const kind of kinds) query.append('kinds', kind)
  for (const relation of relations) query.append('relations', relation)
  return browserRequest<ConnectedGraphPath>(root(vault) + '/path?' + query, { signal, cache: 'no-store' })
}

export function readGraphTargets(vault: string, source: { type: AuthoredGraphEntityType; id: string },
  kind: AuthoredGraphEntityType, query: string, signal: AbortSignal) {
  const search = new URLSearchParams({ source_kind: source.type, source_id: source.id, target_kind: kind, query })
  return browserRequest<{ items: (GraphNodeIdentity & { title: string })[]; partial: boolean }>(
    root(vault) + '/targets?' + search, { signal, cache: 'no-store' },
  )
}

export function readGraphCheckpoints(vault: string, signal: AbortSignal) {
  return browserRequest<GraphCheckpoint[]>(root(vault) + '/history/checkpoints', { signal, cache: 'no-store' })
}

export function saveGraphCheckpoint(vault: string, id: string, signal: AbortSignal) {
  return browserRequest<GraphCheckpoint>(root(vault) + '/history/checkpoints',
    { method: 'POST', signal, body: JSON.stringify({ id }) })
}

export function checkGraphCheckpoint(vault: string, id: string, signal: AbortSignal) {
  return browserRequest<GraphCheckpoint>(root(vault) + '/history/checkpoints/' + encodeURIComponent(id),
    { signal, cache: 'no-store' })
}

export function compareGraphHistory(vault: string, earlier: string, later: string, signal: AbortSignal) {
  const query = new URLSearchParams({ earlier, later })
  return browserRequest<GraphHistory>(root(vault) + '/history/compare?' + query, { signal, cache: 'no-store' })
}
