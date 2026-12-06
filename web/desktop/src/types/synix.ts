export interface SynixConversation {
  id: string
  user_id: string
  title: string
  model_id: string
  system_prompt: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface PageRef {
  entity_type: 'page' | 'block' | 'capture' | 'q_card' | 'quest' | 'calendar_event' | 'canvas_node'
  entity_id: string
  page_id: string
  page_title: string
  block_id?: string
  excerpt: string
  range?: { start: number; end: number } | null
  label?: string | null
  occurrence_start?: string | null
  occurrence_timezone?: string | null
}

export interface SynixMessage {
  id: string
  conversation_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  token_count: number | null
  latency_ms: number | null
  created_at: string
  sources?: PageRef[]
  agent_steps?: SynixAgentStep[]
  review_actions?: SynixReviewAction[]
  review_action?: SynixReviewAction
  review_decision?: 'accepted' | 'dismissed'
  calendar_context?: SynixCalendarContext | null
  planning_context?: SynixCalendarPlanningSummary | null
  planning_context_status?: 'available' | 'unavailable' | null
}

export type SynixToolName =
  | 'create_quest'
  | 'create_time_block'
  | 'create_calendar_event'
  | 'search_pages'
  | 'search_quests'
  | 'search_captures'
  | 'search_calendar'
  | 'search_knowledge_graph'
  | 'add_tag'
  | 'create_capture'
  | 'create_knowledge_graph_link'

export type SynixToolReviewStatus = 'pending' | 'approving' | 'approved' | 'cancelled' | 'failed' | 'executed'

export interface SynixToolReviewDraft {
  request_id: string
  tool_name: SynixToolName
  source: 'synix'
  vault_id: string
  arguments: Record<string, unknown>
  requires_review: boolean
  side_effect: 'Read' | 'DurableWrite'
  lld8_category: string
  rationale?: string
  confidence?: number
  created_at: string
}

export interface SynixToolResult {
  success: boolean
  message: string
  created_entity_id: string | null
  review_draft: SynixToolReviewDraft | null
  status?: SynixToolReviewStatus
}

export interface SynixToolCallPayload {
  __synix_tool_call: true
  tool: SynixToolName
  args: Record<string, unknown>
  result: SynixToolResult
}

export interface SynixProviderStatus {
  status: 'ready' | 'unavailable'
  provider: string
  model: string
  mode: 'live' | 'mock' | 'unconfigured' | string
  reason: string | null
}

export interface SynixAgentStep {
  id: string
  label: string
  status: string
  detail: string
}

export interface SynixReviewAction {
  id: string
  type: SynixToolName
  label: string
  rationale: string
  confidence: number
  payload: Record<string, unknown>
  status: 'pending' | 'accepted' | 'dismissed' | string
  created_at: string
  vault_id?: string
  revision?: string
  created_entity_id?: string | null
  blocked_reason?: string | null
}

export interface SynixAgentResponse {
  operation_id?: string | null
  conversation: SynixConversation
  messages: SynixMessage[]
  answer: string
  sources: PageRef[]
  steps: SynixAgentStep[]
  review_actions: SynixReviewAction[]
  unavailable_capabilities: string[]
  latency_ms: number
  provider: string
  model: string
  calendar_context?: SynixCalendarContext | null
}

export interface SynixCalendarWindow {
  start_time: string
  end_time: string
  timezone: string
}

export interface SynixCalendarPlanningSummary {
  schema_version: 1
  vault_id: string
  window: SynixCalendarWindow
  scope: 'ai_eligible_calendar_only'
  coverage: 'complete_for_eligible_calendar' | 'limited'
  limit_reasons: Array<'record_limit' | 'occurrence_limit' | 'expansion_limit'>
  occurrence_count: number
  snapshot_revision: string
  captured_at: string
  unavailable_capabilities: Array<'complete_free_busy' | 'time_blocks'>
}

export interface SynixCalendarContext {
  vault_id: string
  window: SynixCalendarWindow
  scope: 'ai_eligible_calendar_only'
  coverage: 'complete_for_eligible_calendar' | 'limited'
  limit_reasons: Array<'record_limit' | 'occurrence_limit' | 'expansion_limit'>
  snapshot_revision: string
  unavailable_capabilities: string[]
  occurrences: Array<{
    event_id: string
    root_event_id: string
    title: string
    start_time: string
    end_time: string
    original_start: string
    event_timezone: string
    is_all_day: boolean
    is_override: boolean
    revision: string
    root_revision: string
  }>
}

export interface GhostArc {
  id: string
  user_id: string
  quest_id: string | null
  title: string
  suggested_start: string
  suggested_end: string
  confidence: number
  status: 'suggested' | 'accepted' | 'dismissed'
  reasoning: string | null
  created_at: string
  expires_at: string
}

export interface GhostLink {
  id: string
  source_page_id: string
  target_page_id: string
  similarity_score: number
  status: 'suggested' | 'accepted' | 'dismissed'
  created_at: string
}

export interface ReviewedGhostLink extends GhostLink {
  review_token: string
  source_title: string
  target_title: string
}

export interface RelatedNoteRead {
  items: ReviewedGhostLink[]
  needs_scan: boolean
}
