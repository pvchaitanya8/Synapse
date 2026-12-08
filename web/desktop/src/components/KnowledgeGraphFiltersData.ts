export type AuthoredGraphEntityType = 'page' | 'quest' | 'calendar_event' | 'q_card'
export type GraphEntityType = AuthoredGraphEntityType | 'canvas'
export type GraphEdgeType = 'related_to' | 'references' | 'blocks' | 'continuation_of' | 'semantic_similarity'

export type GraphFilterState = {
  entityTypes: Record<GraphEntityType, boolean>
  edgeTypes: Record<GraphEdgeType, boolean>
}

export const AUTHORED_GRAPH_ENTITY_OPTIONS: { value: AuthoredGraphEntityType; label: string }[] = [
  { value: 'page', label: 'Pages' },
  { value: 'quest', label: 'Quests' },
  { value: 'calendar_event', label: 'Events' },
  { value: 'q_card', label: 'Q Cards' },
]
export const GRAPH_ENTITY_OPTIONS: { value: GraphEntityType; label: string }[] = [
  ...AUTHORED_GRAPH_ENTITY_OPTIONS, { value: 'canvas', label: 'Canvases' },
]

export const GRAPH_EDGE_OPTIONS: { value: GraphEdgeType; label: string }[] = [
  { value: 'related_to', label: 'Related To' },
  { value: 'references', label: 'References' },
  { value: 'blocks', label: 'Blocks' },
  { value: 'continuation_of', label: 'Continuation Of' },
  { value: 'semantic_similarity', label: 'Semantic Similarity' },
]

export const DEFAULT_GRAPH_FILTERS: GraphFilterState = {
  entityTypes: {
    page: true,
    quest: true,
    calendar_event: true,
    q_card: true,
    canvas: true,
  },
  edgeTypes: {
    related_to: true,
    references: true,
    blocks: true,
    continuation_of: true,
    semantic_similarity: true,
  },
}

export function edgeLabel(edgeType: GraphEdgeType): string {
  return GRAPH_EDGE_OPTIONS.find((option) => option.value === edgeType)?.label ?? edgeType.replaceAll('_', ' ')
}

export function entityLabel(entityType: GraphEntityType): string {
  return GRAPH_ENTITY_OPTIONS.find((option) => option.value === entityType)?.label ?? entityType.replaceAll('_', ' ')
}
