import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { create } from 'zustand'
import type {
  SynixConversation,
  SynixMessage,
  SynixAgentResponse,
  SynixProviderStatus,
  SynixReviewAction,
  GhostArc,
  GhostLink,
  PageRef,
  SynixToolCallPayload,
  SynixToolName,
  SynixToolResult,
  SynixToolReviewDraft,
  SynixToolReviewStatus,
} from '../types/synix'
import type { CalendarEvent, CaptureItem, EntityTag, KnowledgeGraphEdge, Quest, Tag, TimeBlock } from '../types/workspace'
import { apiRequest } from '../api/client'
import { useAuthStore } from './authStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { useSettingsStore } from './settingsStore'
import { useQuestStore } from './questStore'

interface TagSuggestion {
  tag_id: string
  tag_name: string
  confidence: number
  color: string | null
  icon_emoji: string | null
}

type SynixAvailabilityStatus = 'unknown' | 'ready' | 'unavailable'

const SYNIX_VOICE_UNAVAILABLE_REASON = 'Voice is unavailable in the V1 release.'
const SYNIX_MODEL_UNAVAILABLE_MESSAGE = 'Synix local model is unavailable. Check model installation from AI settings.'
const SYNIX_BACKEND_UNAVAILABLE_MESSAGE = 'Synix backend storage is unavailable. Conversation history and responses may not load.'

const SYNIX_TOOL_NAMES: SynixToolName[] = [
  'create_quest',
  'create_time_block',
  'create_calendar_event',
  'search_pages',
  'search_quests',
  'search_captures',
  'search_calendar',
  'search_knowledge_graph',
  'add_tag',
  'create_capture',
  'create_knowledge_graph_link',
]

const APPROVABLE_TOOL_NAMES: SynixToolName[] = [
  'create_quest',
  'create_time_block',
  'create_calendar_event',
  'add_tag',
  'create_capture',
  'create_knowledge_graph_link',
]

const QUEST_PRIORITIES: Quest['priority'][] = ['none', 'low', 'medium', 'high', 'urgent']
const TAGGABLE_ENTITY_TYPES: EntityTag['entity_type'][] = ['page', 'q_card']
const GRAPH_ENTITY_TYPES: KnowledgeGraphEdge['source_entity_type'][] = ['page', 'canvas', 'quest', 'calendar_event', 'q_card']
const GRAPH_EDGE_TYPES: KnowledgeGraphEdge['edge_type'][] = ['related_to', 'references', 'blocks', 'continuation_of', 'semantic_similarity']
const TOOL_REVIEW_STATUSES: SynixToolReviewStatus[] = ['pending', 'approving', 'approved', 'cancelled', 'failed', 'executed']
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function formatSynixError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  const message = String(error).trim()
  return message || 'Unknown error'
}

function isSynixToolName(value: unknown): value is SynixToolName {
  return typeof value === 'string' && SYNIX_TOOL_NAMES.includes(value as SynixToolName)
}

function isPageRefEntityType(value: unknown): value is PageRef['entity_type'] {
  return (
    value === 'page' ||
    value === 'block' ||
    value === 'capture' ||
    value === 'q_card' ||
    value === 'quest' ||
    value === 'calendar_event' ||
    value === 'canvas_node'
  )
}

function isSynixToolReviewStatus(value: unknown): value is SynixToolReviewStatus {
  return typeof value === 'string' && TOOL_REVIEW_STATUSES.includes(value as SynixToolReviewStatus)
}

function isApprovableToolName(value: SynixToolName): boolean {
  return APPROVABLE_TOOL_NAMES.includes(value)
}

function stringField(args: Record<string, unknown>, fieldName: string): string {
  const value = args[fieldName]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing required parameter: ${fieldName}`)
  }
  return value.trim()
}

function optionalStringField(args: Record<string, unknown>, fieldName: string): string | null {
  const value = args[fieldName]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function normalizeCitationRange(value: unknown): PageRef['range'] {
  if (!isRecord(value) || typeof value.start !== 'number' || typeof value.end !== 'number') {
    return null
  }
  if (!Number.isInteger(value.start) || !Number.isInteger(value.end) || value.start < 0 || value.end < value.start) {
    return null
  }
  return { start: value.start, end: value.end }
}

function normalizePageRef(value: unknown): PageRef | null {
  if (!isRecord(value)) return null

  const blockId = optionalStringField(value, 'block_id')
  const rawEntityType = value.entity_type
  const entityType = isPageRefEntityType(rawEntityType) ? rawEntityType : blockId ? 'block' : 'page'
  const pageId = optionalStringField(value, 'page_id') ?? (entityType === 'page' ? optionalStringField(value, 'entity_id') : null)
  const entityId = optionalStringField(value, 'entity_id') ?? blockId ?? pageId
  if (!pageId || !entityId) return null

  const pageTitle = optionalStringField(value, 'page_title') ?? optionalStringField(value, 'label') ?? 'Untitled'
  const excerpt = optionalStringField(value, 'excerpt') ?? ''

  return {
    entity_type: entityType,
    entity_id: entityId,
    page_id: pageId,
    page_title: pageTitle,
    block_id: blockId ?? undefined,
    excerpt,
    range: normalizeCitationRange(value.range),
    label: optionalStringField(value, 'label'),
  }
}

function normalizePageRefs(value: unknown): PageRef[] {
  if (!Array.isArray(value)) return []

  const seen = new Set<string>()
  const refs: PageRef[] = []
  for (const item of value) {
    const ref = normalizePageRef(item)
    if (!ref) continue

    const key = `${ref.entity_type}:${ref.entity_id}:${ref.block_id ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    refs.push(ref)
  }

  return refs
}

function normalizeMessageSources(message: SynixMessage): SynixMessage {
  return message.role === 'assistant'
    ? { ...message, sources: normalizePageRefs(message.sources) }
    : { ...message, sources: [] }
}

function getSynixAllowedVault(vaultId: string): { id: string; vault_type: 'cloud' | 'local'; is_deleted: boolean } | null {
  const vault = useWorkspaceStore.getState().vaults.find((candidate) => candidate.id === vaultId)
  return vault && vault.vault_type !== 'local' && !vault.is_deleted ? vault : null
}

function validateSynixVault(vaultId: string): void {
  if (!vaultId || !getSynixAllowedVault(vaultId)) {
    throw new Error('Synix can only use an active synced cloud vault.')
  }
}

function validateTagTarget(vaultId: string, entityType: EntityTag['entity_type'], entityId: string): void {
  const workspace = useWorkspaceStore.getState()
  if (entityType === 'page') {
    const page = workspace.pages.find((candidate) => candidate.id === entityId)
    if (!page || page.vault_id !== vaultId || page.is_deleted || page.exclude_from_ai) {
      throw new Error('Target page is unavailable to Synix or is excluded from AI.')
    }
  }
  if (entityType === 'quest') {
    const quest = useQuestStore.getState().quests.find((candidate) => candidate.id === entityId)
    if (!quest || quest.vault_id !== vaultId || quest.is_deleted || quest.exclude_from_ai) {
      throw new Error('Target quest is unavailable to Synix or is excluded from AI.')
    }
  }
  if (entityType === 'q_card') {
    throw new Error('Q Card tag targets are unavailable until Synix can privacy-validate the Q Card store.')
  }
}

function toSynixToolResult(value: unknown): SynixToolResult | null {
  if (!isRecord(value) || typeof value.success !== 'boolean' || typeof value.message !== 'string') {
    return null
  }

  const rawDraft = value.review_draft
  let reviewDraft: SynixToolReviewDraft | null = null
  if (isRecord(rawDraft) && isSynixToolName(rawDraft.tool_name) && isRecord(rawDraft.arguments)) {
    reviewDraft = {
      request_id: typeof rawDraft.request_id === 'string' ? rawDraft.request_id : crypto.randomUUID(),
      tool_name: rawDraft.tool_name,
      source: 'synix',
      vault_id: typeof rawDraft.vault_id === 'string' ? rawDraft.vault_id : '',
      arguments: rawDraft.arguments,
      requires_review: rawDraft.requires_review === true,
      side_effect: rawDraft.side_effect === 'Read' ? 'Read' : 'DurableWrite',
      lld8_category: typeof rawDraft.lld8_category === 'string' ? rawDraft.lld8_category : '',
      created_at: typeof rawDraft.created_at === 'string' ? rawDraft.created_at : new Date().toISOString(),
    }
  }

  return {
    success: value.success,
    message: value.message,
    created_entity_id: typeof value.created_entity_id === 'string' ? value.created_entity_id : null,
    review_draft: reviewDraft,
    status: isSynixToolReviewStatus(value.status) ? value.status : reviewDraft ? 'pending' : 'executed',
  }
}

function parseRawToolCall(text: string): { tool: SynixToolName; args: Record<string, unknown> } | null {
  try {
    const parsed = JSON.parse(text)
    if (isRecord(parsed) && isSynixToolName(parsed.tool) && isRecord(parsed.args)) {
      return { tool: parsed.tool, args: parsed.args }
    }
  } catch {
    // Normal assistant content, not a tool call.
  }
  return null
}

function serializeToolPayload(text: string, toolResult: unknown): string {
  const normalizedResult = toSynixToolResult(toolResult)
  if (!normalizedResult) return text

  const rawCall = parseRawToolCall(text)
  const reviewDraft = normalizedResult.review_draft
  const tool = reviewDraft?.tool_name ?? rawCall?.tool
  if (!tool) return text

  const args = reviewDraft?.arguments ?? rawCall?.args ?? {}
  const payload: SynixToolCallPayload = {
    __synix_tool_call: true,
    tool,
    args,
    result: normalizedResult,
  }

  return JSON.stringify(payload)
}

export function parseToolPayload(content: string): SynixToolCallPayload | null {
  try {
    const parsed = JSON.parse(content)
    const result = isRecord(parsed) ? toSynixToolResult(parsed.result) : null
    if (
      isRecord(parsed) &&
      parsed.__synix_tool_call === true &&
      isSynixToolName(parsed.tool) &&
      isRecord(parsed.args) &&
      result
    ) {
      return {
        __synix_tool_call: true,
        tool: parsed.tool,
        args: parsed.args,
        result,
      }
    }
  } catch {
    // Not a rendered tool payload.
  }
  return null
}

function updateToolPayloadContent(
  content: string,
  update: (payload: SynixToolCallPayload) => SynixToolCallPayload,
): string {
  const payload = parseToolPayload(content)
  return payload ? JSON.stringify(update(payload)) : content
}

function buildQuestFromDraft(vaultId: string, args: Record<string, unknown>): Quest {
  const timestamp = new Date().toISOString()
  const priorityValue = optionalStringField(args, 'priority')
  const priority = QUEST_PRIORITIES.includes(priorityValue as Quest['priority'])
    ? (priorityValue as Quest['priority'])
    : 'none'

  return {
    id: crypto.randomUUID(),
    vault_id: vaultId,
    collection_id: null,
    title: stringField(args, 'title'),
    description: optionalStringField(args, 'notes'),
    status: 'todo',
    priority,
    start_date: optionalStringField(args, 'start_date'),
    due_date: optionalStringField(args, 'due_date'),
    category: optionalStringField(args, 'category'),
    icon_emoji: optionalStringField(args, 'icon_emoji'),
    my_day_date: optionalStringField(args, 'my_day_date'),
    estimate_minutes: typeof args.estimate_minutes === 'number' ? args.estimate_minutes : null,
    energy_level: optionalStringField(args, 'energy_level') as Quest['energy_level'],
    completed_at: null,
    ordering_index: 'a0',
    is_pinned: false,
    is_starred: false,
    rrule: null,
    exclude_from_ai: false,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

function buildTimeBlockFromDraft(vaultId: string, args: Record<string, unknown>): TimeBlock {
  const timestamp = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    vault_id: vaultId,
    title: stringField(args, 'title'),
    start_time: stringField(args, 'start_time'),
    end_time: stringField(args, 'end_time'),
    color: optionalStringField(args, 'color'),
    quest_id: null,
    page_id: null,
    is_completed: false,
    notes: null,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

function buildCalendarEventFromDraft(vaultId: string, args: Record<string, unknown>): CalendarEvent {
  const timestamp = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    vault_id: vaultId,
    title: stringField(args, 'title'),
    description: optionalStringField(args, 'description'),
    start_time: stringField(args, 'start_time'),
    end_time: stringField(args, 'end_time'),
    is_all_day: false,
    timezone: 'UTC',
    location: optionalStringField(args, 'location'),
    color: null,
    recurrence_rule: null,
    source: 'manual',
    external_id: null,
    exclude_from_ai: false,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

function buildCaptureFromDraft(vaultId: string, args: Record<string, unknown>): CaptureItem {
  const timestamp = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    user_id: useAuthStore.getState().user?.id ?? 'local',
    vault_id: vaultId,
    title: stringField(args, 'title'),
    body: optionalStringField(args, 'body') ?? optionalStringField(args, 'notes') ?? '',
    source: 'manual',
    is_triaged: false,
    triaged_to_type: null,
    triaged_to_id: null,
    kind: 'text',
    color: optionalStringField(args, 'color') ?? 'default',
    is_pinned: false,
    reminder_at: optionalStringField(args, 'reminder_at'),
    image_url: null,
    drawing_svg: null,
    audio_url: null,
    audio_transcription: null,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

function graphEntityType(args: Record<string, unknown>, fieldName: string): KnowledgeGraphEdge['source_entity_type'] {
  const value = stringField(args, fieldName)
  if (!GRAPH_ENTITY_TYPES.includes(value as KnowledgeGraphEdge['source_entity_type'])) {
    throw new Error(`${fieldName} must be page | canvas | quest | calendar_event | q_card`)
  }
  return value as KnowledgeGraphEdge['source_entity_type']
}

function graphEdgeType(args: Record<string, unknown>): KnowledgeGraphEdge['edge_type'] {
  const value = optionalStringField(args, 'edge_type') ?? 'related_to'
  if (!GRAPH_EDGE_TYPES.includes(value as KnowledgeGraphEdge['edge_type'])) {
    throw new Error('edge_type is not supported')
  }
  return value as KnowledgeGraphEdge['edge_type']
}

function buildKnowledgeGraphEdgeFromDraft(vaultId: string, args: Record<string, unknown>): KnowledgeGraphEdge {
  const timestamp = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    vault_id: vaultId,
    source_entity_type: graphEntityType(args, 'source_entity_type'),
    source_entity_id: stringField(args, 'source_entity_id'),
    target_entity_type: graphEntityType(args, 'target_entity_type'),
    target_entity_id: stringField(args, 'target_entity_id'),
    edge_type: graphEdgeType(args),
    notes: optionalStringField(args, 'notes') ?? optionalStringField(args, 'rationale'),
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
}

async function approveTagDraft(vaultId: string, args: Record<string, unknown>): Promise<string> {
  const entityId = stringField(args, 'entity_id')
  const entityType = stringField(args, 'entity_type') as EntityTag['entity_type']
  if (!TAGGABLE_ENTITY_TYPES.includes(entityType)) {
    throw new Error('entity_type must be page | q_card')
  }
  validateTagTarget(vaultId, entityType, entityId)

  const tagName = stringField(args, 'tag_name')
  const tags = await invoke<Tag[]>('get_tags', { vaultId: vaultId })
  let tag = tags.find(
    (candidate) => !candidate.is_deleted && candidate.name.trim().toLowerCase() === tagName.toLowerCase(),
  )

  if (!tag) {
    const timestamp = new Date().toISOString()
    tag = {
      id: crypto.randomUUID(),
      vault_id: vaultId,
      name: tagName,
      color: null,
      icon_emoji: null,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }
    await invoke('create_tag', { tag })
  }

  const currentEntityTags = await invoke<EntityTag[]>('get_entity_tags', {
    entityType: entityType,
    entityId: entityId,
  })
  const existingEntityTag = currentEntityTags.find(
    (entityTag) =>
      entityTag.tag_id === tag.id &&
      entityTag.entity_type === entityType &&
      entityTag.entity_id === entityId &&
      !entityTag.is_deleted,
  )
  if (existingEntityTag) return tag.id

  const timestamp = new Date().toISOString()
  const entityTag: EntityTag = {
    id: crypto.randomUUID(),
    tag_id: tag.id,
    entity_type: entityType,
    entity_id: entityId,
    hlc_timestamp: generateHlc(),
    is_deleted: false,
    created_at: timestamp,
    updated_at: timestamp,
  }

  await invoke('create_entity_tag', { entityTag: entityTag })
  return tag.id
}

async function approveToolPayload(payload: SynixToolCallPayload): Promise<string | null> {
  const draft = payload.result.review_draft
  if (!draft || !draft.requires_review || !isApprovableToolName(payload.tool)) {
    throw new Error('This tool result is not awaiting review.')
  }

  const vaultId = draft.vault_id || useWorkspaceStore.getState().activeVaultId || ''
  validateSynixVault(vaultId)

  const args = draft.arguments
  switch (payload.tool) {
    case 'create_quest': {
      const quest = buildQuestFromDraft(vaultId, args)
      await invoke('create_quest', { quest })
      return quest.id
    }
    case 'create_time_block': {
      const block = buildTimeBlockFromDraft(vaultId, args)
      await invoke('create_time_block', { block })
      return block.id
    }
    case 'create_calendar_event': {
      const event = buildCalendarEventFromDraft(vaultId, args)
      await invoke('create_calendar_event', { event })
      return event.id
    }
    case 'create_capture': {
      const item = buildCaptureFromDraft(vaultId, args)
      await invoke('create_capture_item', { item })
      return item.id
    }
    case 'create_knowledge_graph_link': {
      const edge = buildKnowledgeGraphEdgeFromDraft(vaultId, args)
      await invoke('create_edge', { edge })
      return edge.id
    }
    case 'add_tag':
      return approveTagDraft(vaultId, args)
    case 'search_pages':
    case 'search_quests':
    case 'search_captures':
    case 'search_calendar':
    case 'search_knowledge_graph':
      throw new Error('Read-only tools do not require approval.')
  }
}

function reviewActionToMessage(conversationId: string, action: SynixReviewAction, vaultId: string): SynixMessage {
  const draft: SynixToolReviewDraft = {
    request_id: action.id,
    tool_name: action.type,
    source: 'synix',
    vault_id: vaultId,
    arguments: action.payload,
    requires_review: true,
    side_effect: 'DurableWrite',
    lld8_category: action.label,
    created_at: action.created_at,
  }
  const payload: SynixToolCallPayload = {
    __synix_tool_call: true,
    tool: action.type,
    args: action.payload,
    result: {
      success: true,
      message: `${action.rationale} Confidence: ${Math.round(action.confidence * 100)}%.`,
      created_entity_id: null,
      review_draft: draft,
      status: 'pending',
    },
  }

  return {
    id: `review-${action.id}`,
    conversation_id: conversationId,
    role: 'assistant',
    content: JSON.stringify(payload),
    token_count: null,
    latency_ms: null,
    created_at: action.created_at,
  }
}

type SynixState = {
  // Chat
  conversations: SynixConversation[]
  activeConversationId: string | null
  messages: SynixMessage[]
  isMessagesLoading: boolean
  isStreaming: boolean
  isChatOpen: boolean
  lastSources: string[]

  // Citation highlight (cross-component: CitationPill sets, PageEditor reads)
  highlightBlockId: string | null
  citationNavigationError: string | null

  // Streaming state
  streamingMessageId: string | null
  streamingContent: string
  streamingStartTime: number

  // Voice (push-to-talk)
  isListening: boolean
  isTranscribing: boolean
  voiceError: string | null
  voiceUnavailableReason: string
  partialTranscription: string
  finalTranscription: string

  // Ghost Arcs
  ghostArcs: GhostArc[]

  // Ghost Links (per-page)
  ghostLinks: GhostLink[]

  // Tag suggestions (Block 2)
  tagSuggestions: TagSuggestion[]

  // Model status (Block 5)
  isModelReady: boolean
  modelStatus: SynixAvailabilityStatus
  modelError: string | null
  providerStatus: SynixProviderStatus | null
  backendStatus: SynixAvailabilityStatus
  backendError: string | null
  checkModelReady: () => Promise<void>

  // Chat actions
  loadConversations: () => Promise<void>
  createConversation: () => Promise<string>
  deleteConversation: (id: string) => Promise<void>
  setActiveConversation: (id: string | null) => Promise<void>
  sendMessage: (content: string) => Promise<void>
  approveToolDraft: (messageId: string) => Promise<void>
  cancelToolDraft: (messageId: string) => void
  openCitationSource: (source: PageRef) => void
  setChatOpen: (open: boolean) => void

  // Voice actions
  startVoiceCapture: () => Promise<void>
  stopVoiceCapture: () => Promise<void>
  clearVoiceState: () => void

  // Ghost Arc actions
  loadGhostArcs: () => Promise<void>
  updateGhostArcStatus: (arcId: string, status: 'accepted' | 'dismissed') => Promise<void>

  // Ghost Link actions
  loadGhostLinks: (pageId: string) => Promise<void>
  updateGhostLinkStatus: (linkId: string, status: 'accepted' | 'dismissed') => Promise<void>
  promoteGhostLink: (linkId: string, vaultId: string) => Promise<void>

  // Tag suggestion actions
  loadTagSuggestions: (pageId: string, vaultId: string) => Promise<void>
  applyTagSuggestion: (pageId: string, tagId: string, vaultId: string) => Promise<void>
  dismissTagSuggestion: (idx: number) => void

  // Event listeners
  initEventListeners: () => void
}

export const useSynixStore = create<SynixState>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  messages: [],
  isMessagesLoading: false,
  isStreaming: false,
  isChatOpen: false,
  lastSources: [],

  highlightBlockId: null,
  citationNavigationError: null,

  // Streaming state
  streamingMessageId: null,
  streamingContent: '',
  streamingStartTime: 0,

  // Voice (push-to-talk)
  isListening: false,
  isTranscribing: false,
  voiceError: null,
  voiceUnavailableReason: SYNIX_VOICE_UNAVAILABLE_REASON,
  partialTranscription: '',
  finalTranscription: '',

  ghostArcs: [],
  ghostLinks: [],
  tagSuggestions: [],

  isModelReady: false,
  modelStatus: 'unknown',
  modelError: null,
  providerStatus: null,
  backendStatus: 'unknown',
  backendError: null,

  checkModelReady: async () => {
    set({ modelStatus: 'unknown', modelError: null })
    try {
      const providerStatus = await apiRequest<SynixProviderStatus>('/synix/provider-status', undefined, 'Synix provider status')
      const isReady = providerStatus.status === 'ready'
      set({
        providerStatus,
        isModelReady: isReady,
        modelStatus: isReady ? 'ready' : 'unavailable',
        modelError: isReady ? null : (providerStatus.reason ?? SYNIX_MODEL_UNAVAILABLE_MESSAGE),
        backendStatus: 'ready',
        backendError: null,
      })
      return
    } catch (error) {
      const workspace = useWorkspaceStore.getState()
      const activeVault = workspace.vaults.find((vault) => vault.id === workspace.activeVaultId)
      const isAuthenticated = useAuthStore.getState().isAuthenticated
      const canUseLocalProvider = activeVault?.vault_type === 'local' || !isAuthenticated

      if (!canUseLocalProvider) {
        const reason = `Cloud provider status unavailable: ${formatSynixError(error)}`
        set({
          providerStatus: {
            status: 'unavailable',
            provider: 'cloud',
            model: 'server-managed',
            mode: 'unavailable',
            reason,
          },
          isModelReady: false,
          modelStatus: 'unavailable',
          modelError: reason,
          backendStatus: 'unavailable',
          backendError: reason,
        })
        return
      }
    }

    try {
      const models = await invoke<Array<{ id: string; status: string }>>('check_model_status')
      const gemma = models.find((m) => m.id === 'gemma-4' || m.id === 'gemma-4-e4b-it-Q4_K_M.gguf')
      const isReady = gemma?.status === 'ready'
      set({
        providerStatus: {
          status: isReady ? 'ready' : 'unavailable',
          provider: 'local',
          model: gemma?.id ?? 'gemma-4-e4b-it-Q4_K_M.gguf',
          mode: 'local',
          reason: isReady ? null : SYNIX_MODEL_UNAVAILABLE_MESSAGE,
        },
        isModelReady: isReady,
        modelStatus: isReady ? 'ready' : 'unavailable',
        modelError: isReady ? null : SYNIX_MODEL_UNAVAILABLE_MESSAGE,
      })
    } catch (error) {
      set({
        providerStatus: null,
        isModelReady: false,
        modelStatus: 'unavailable',
        modelError: `Model status check failed: ${formatSynixError(error)}`,
      })
    }
  },

  loadConversations: async () => {
    try {
      const conversations = await apiRequest<SynixConversation[]>('/conversations', undefined, 'Synix conversations')
      set({ conversations, backendStatus: 'ready', backendError: null })
    } catch (error) {
      try {
        const conversations = await invoke<SynixConversation[]>('get_conversations')
        set({ conversations, backendStatus: 'ready', backendError: null })
      } catch {
        set({
          conversations: [],
          backendStatus: 'unavailable',
          backendError: `${SYNIX_BACKEND_UNAVAILABLE_MESSAGE} ${formatSynixError(error)}`,
        })
      }
    }
  },

  createConversation: async () => {
    try {
      const conv = await apiRequest<SynixConversation>(
        '/conversations',
        { method: 'POST', body: JSON.stringify({ title: 'New Chat' }) },
        'Create Synix conversation',
      )
      await get().loadConversations()
      set({ activeConversationId: conv.id, backendStatus: 'ready', backendError: null })
      return conv.id
    } catch (error) {
      const userId = useAuthStore.getState().user?.id ?? 'local'
      const now = new Date().toISOString()
      const conv: SynixConversation = {
        id: crypto.randomUUID(),
        user_id: userId,
        title: 'New Chat',
        model_id: 'gemma-4-e4b-it-Q4_K_M.gguf',
        system_prompt: null,
        hlc_timestamp: generateHlc(),
        is_deleted: false,
        created_at: now,
        updated_at: now,
      }
      try {
        await invoke('create_synix_conversation', { conversation: conv })
        await get().loadConversations()
        set({ activeConversationId: conv.id, backendStatus: 'ready', backendError: null })
        return conv.id
      } catch {
        set({
          backendStatus: 'unavailable',
          backendError: `Unable to create a Synix conversation: ${formatSynixError(error)}`,
        })
        throw error
      }
    }
  },

  deleteConversation: async (id: string) => {
    try {
      await invoke('delete_synix_conversation', {
        conversationId: id,
        hlc: generateHlc(),
      })
      await get().loadConversations()
      if (get().activeConversationId === id) {
        set({ activeConversationId: null, messages: [] })
      }
    } catch {
      // delete failure is non-fatal; UI state already updated optimistically
    }
  },

  setActiveConversation: async (id: string | null) => {
    set({ activeConversationId: id, messages: [], isMessagesLoading: Boolean(id) })
    if (id) {
      try {
        const messages = await apiRequest<SynixMessage[]>(`/conversations/${id}/messages`, undefined, 'Synix messages')
        set({
          messages: messages.map(normalizeMessageSources),
          isMessagesLoading: false,
          backendStatus: 'ready',
          backendError: null,
        })
      } catch (error) {
        try {
          const messages = await invoke<SynixMessage[]>('get_synix_messages', { conversationId: id })
          set({
            messages: messages.map(normalizeMessageSources),
            isMessagesLoading: false,
            backendStatus: 'ready',
            backendError: null,
          })
        } catch {
          set({
            messages: [],
            isMessagesLoading: false,
            backendStatus: 'unavailable',
            backendError: `Unable to load Synix messages: ${formatSynixError(error)}`,
          })
        }
      }
    } else {
      set({ messages: [], isMessagesLoading: false })
    }
  },

  sendMessage: async (content: string) => {
    if (useSettingsStore.getState().isMinimalMode) return
    const { activeConversationId, isStreaming } = get()
    if (!activeConversationId) return
    if (isStreaming) return // prevent concurrent sends

    // Air-gap enforcement: no cloud AI calls on local vaults
    const workspace = useWorkspaceStore.getState()
    const activeVaultId = workspace.activeVaultId
    const activeVault = activeVaultId ? getSynixAllowedVault(activeVaultId) : null
    if (!activeVault) {
      const airgapMsg: SynixMessage = {
        id: crypto.randomUUID(),
        conversation_id: activeConversationId,
        role: 'assistant',
        content: 'Synix is disabled until a synced cloud vault is active.',
        token_count: null,
        latency_ms: null,
        created_at: new Date().toISOString(),
      }
      set(s => ({ messages: [...s.messages, airgapMsg] }))
      return
    }

    if (get().modelStatus !== 'ready') {
      await get().checkModelReady()
    }

    if (get().modelStatus !== 'ready') {
      const modelMsg: SynixMessage = {
        id: crypto.randomUUID(),
        conversation_id: activeConversationId,
        role: 'assistant',
        content: get().modelError ?? SYNIX_MODEL_UNAVAILABLE_MESSAGE,
        token_count: null,
        latency_ms: null,
        created_at: new Date().toISOString(),
      }
      set(s => ({ messages: [...s.messages, modelMsg] }))
      return
    }

    const vaultId = activeVault.id
    const now = new Date().toISOString()

    // Build and optimistically render user message
    const userMsg: SynixMessage = {
      id: crypto.randomUUID(),
      conversation_id: activeConversationId,
      role: 'user',
      content,
      token_count: null,
      latency_ms: null,
      created_at: now,
    }

    // Create streaming placeholder for the assistant response
    const streamingId = crypto.randomUUID()
    const streamingPlaceholder: SynixMessage = {
      id: streamingId,
      conversation_id: activeConversationId,
      role: 'assistant',
      content: '',
      token_count: null,
      latency_ms: null,
      created_at: new Date().toISOString(),
    }

    set(s => ({
      messages: [...s.messages, userMsg, streamingPlaceholder],
      isStreaming: true,
      streamingMessageId: streamingId,
      streamingContent: '',
      streamingStartTime: Date.now(),
    }))

    try {
      const response = await apiRequest<SynixAgentResponse>(
        `/conversations/${activeConversationId}/agent`,
        {
          method: 'POST',
          body: JSON.stringify({ vault_id: vaultId, content }),
        },
        'Synix agent request',
      )
      const assistantMessage = response.messages.find((message) => message.role === 'assistant')
      const normalizedSources = normalizePageRefs(response.sources)
      const finalMsg: SynixMessage = {
        id: assistantMessage?.id ?? streamingId,
        conversation_id: activeConversationId,
        role: 'assistant',
        content: response.answer,
        sources: normalizedSources,
        agent_steps: response.steps,
        token_count: assistantMessage?.token_count ?? null,
        latency_ms: response.latency_ms,
        created_at: assistantMessage?.created_at ?? new Date().toISOString(),
      }
      const reviewMessages = response.review_actions.map((action) =>
        reviewActionToMessage(activeConversationId, action, vaultId),
      )

      set(s => ({
        conversations: s.conversations.some((conversation) => conversation.id === response.conversation.id)
          ? s.conversations.map((conversation) => conversation.id === response.conversation.id ? response.conversation : conversation)
          : [response.conversation, ...s.conversations],
        messages: [
          ...s.messages.map(m => m.id === streamingId ? finalMsg : m),
          ...reviewMessages,
        ],
        isStreaming: false,
        streamingMessageId: null,
        streamingContent: '',
        lastSources: normalizedSources.map(ref_ => ref_.page_id),
        backendStatus: 'ready',
        backendError: null,
        providerStatus: {
          status: 'ready',
          provider: response.provider,
          model: response.model,
          mode: response.provider === 'gemini' ? 'live' : 'mock',
          reason: null,
        },
      }))
    } catch (e: unknown) {
      const { streamingMessageId } = get()
      const errorText = formatSynixError(e)
      const errorMsg: SynixMessage = {
        id: streamingMessageId ?? crypto.randomUUID(),
        conversation_id: activeConversationId,
        role: 'assistant',
        content: `Synix agent failed: ${errorText}`,
        token_count: null,
        latency_ms: null,
        created_at: new Date().toISOString(),
      }
      set(s => ({
        messages: s.messages.map(m => m.id === streamingMessageId ? errorMsg : m),
        isStreaming: false,
        streamingMessageId: null,
        streamingContent: '',
        backendStatus: 'unavailable',
        backendError: `Unable to run Synix agent: ${errorText}`,
      }))
    }
  },

  approveToolDraft: async (messageId: string) => {
    const message = get().messages.find((item) => item.id === messageId)
    if (!message) return

    const payload = parseToolPayload(message.content)
    if (!payload || payload.result.status !== 'pending') return

    set((state) => ({
      messages: state.messages.map((item) =>
        item.id === messageId
          ? {
              ...item,
              content: updateToolPayloadContent(item.content, (currentPayload) => ({
                ...currentPayload,
                result: {
                  ...currentPayload.result,
                  status: 'approving',
                  message: 'Review approved. Saving...',
                },
              })),
            }
          : item,
      ),
    }))

    try {
      const createdEntityId = await approveToolPayload(payload)
      set((state) => ({
        messages: state.messages.map((item) =>
          item.id === messageId
            ? {
                ...item,
                content: updateToolPayloadContent(item.content, (currentPayload) => ({
                  ...currentPayload,
                  result: {
                    ...currentPayload.result,
                    success: true,
                    status: 'approved',
                    message: 'Saved after review.',
                    created_entity_id: createdEntityId,
                    review_draft: null,
                  },
                })),
              }
            : item,
        ),
      }))
    } catch (error) {
      set((state) => ({
        messages: state.messages.map((item) =>
          item.id === messageId
            ? {
                ...item,
                content: updateToolPayloadContent(item.content, (currentPayload) => ({
                  ...currentPayload,
                  result: {
                    ...currentPayload.result,
                    success: false,
                    status: 'failed',
                    message: `Save failed: ${String(error)}`,
                  },
                })),
              }
            : item,
        ),
      }))
    }
  },

  cancelToolDraft: (messageId: string) => {
    set((state) => ({
      messages: state.messages.map((item) =>
        item.id === messageId
          ? {
              ...item,
              content: updateToolPayloadContent(item.content, (currentPayload) => ({
                ...currentPayload,
                result: {
                  ...currentPayload.result,
                  success: false,
                  status: 'cancelled',
                  message: 'Cancelled. Nothing was saved.',
                  review_draft: null,
                },
              })),
            }
          : item,
      ),
    }))
  },

  openCitationSource: (source: PageRef) => {
    const workspace = useWorkspaceStore.getState()
    const page = workspace.pages.find((item) => item.id === source.page_id && !item.is_deleted)
    const vault = page ? workspace.vaults.find((item) => item.id === page.vault_id) : null
    if (!page || page.exclude_from_ai || !vault || vault.vault_type === 'local') {
      set({ citationNavigationError: 'Citation source is not available in the current workspace.' })
      return
    }

    workspace.setActivePage(page.id)
    const highlightBlockId = source.block_id ?? (source.entity_type === 'block' ? source.entity_id : null)
    set({
      citationNavigationError: null,
      highlightBlockId,
      isChatOpen: false,
    })

    if (highlightBlockId) {
      window.setTimeout(() => {
        if (useSynixStore.getState().highlightBlockId === highlightBlockId) {
          useSynixStore.setState({ highlightBlockId: null })
        }
      }, 2500)
    }
  },

  setChatOpen: (open: boolean) => {
    set({ isChatOpen: open })
  },

  startVoiceCapture: async () => {
    set({
      isListening: false,
      isTranscribing: false,
      partialTranscription: '',
      finalTranscription: '',
      voiceError: SYNIX_VOICE_UNAVAILABLE_REASON,
    })
  },

  stopVoiceCapture: async () => {
    set({
      isListening: false,
      isTranscribing: false,
      partialTranscription: '',
      finalTranscription: '',
      voiceError: SYNIX_VOICE_UNAVAILABLE_REASON,
    })
  },

  clearVoiceState: () => {
    set({
      partialTranscription: '',
      finalTranscription: '',
      voiceError: null,
      isListening: false,
      isTranscribing: false,
    })
  },

  loadGhostArcs: async () => {
    if (useSettingsStore.getState().isMinimalMode) {
      set({ ghostArcs: [] })
      return
    }
    try {
      const ghostArcs = await invoke<GhostArc[]>('get_ghost_arcs')
      set({ ghostArcs })
    } catch {
      // ghost arcs unavailable; keep empty list
    }
  },

  updateGhostArcStatus: async (arcId: string, status: 'accepted' | 'dismissed') => {
    try {
      if (status === 'accepted') {
        await invoke('accept_ghost_arc', { arcId })
      } else {
        await invoke('dismiss_ghost_arc', { arcId })
      }
      set({ ghostArcs: get().ghostArcs.filter(a => a.id !== arcId) })
    } catch {
      // status update failure is non-fatal; UI state already updated
    }
  },

  loadGhostLinks: async (pageId: string) => {
    if (useSettingsStore.getState().isMinimalMode) {
      set({ ghostLinks: [] })
      return
    }
    try {
      const ghostLinks = await invoke<GhostLink[]>('get_ghost_links', { pageId })
      set({ ghostLinks })
    } catch {
      // ghost links unavailable; keep empty list
    }
  },

  updateGhostLinkStatus: async (linkId: string, status: 'accepted' | 'dismissed') => {
    try {
      if (status === 'accepted') {
        await invoke('accept_ghost_link', { linkId })
      } else {
        await invoke('dismiss_ghost_link', { linkId })
      }
      set({ ghostLinks: get().ghostLinks.filter(l => l.id !== linkId) })
    } catch {
      // status update failure is non-fatal; UI state already updated
    }
  },

  promoteGhostLink: async (linkId: string, vaultId: string) => {
    try {
      await invoke('promote_ghost_link', {
        linkId,
        vaultId,
        hlc: generateHlc(),
      })
      // Remove the promoted link from local state
      set((state) => ({
        ghostLinks: state.ghostLinks.filter((l) => l.id !== linkId),
      }))
    } catch {
      // promote failure is non-fatal; ghost link remains in list for retry
    }
  },

  loadTagSuggestions: async (pageId: string, vaultId: string) => {
    if (useSettingsStore.getState().isMinimalMode) {
      set({ tagSuggestions: [] })
      return
    }
    try {
      const suggestions = await invoke<TagSuggestion[]>('suggest_tags_for_page', {
        pageId,
        vaultId,
      })
      set({ tagSuggestions: suggestions })
    } catch {
      set({ tagSuggestions: [] })
    }
  },

  applyTagSuggestion: async (pageId: string, tagId: string) => {
    await invoke('apply_suggested_tag', {
      pageId,
      tagId,
      hlc: generateHlc(),
    })
    set((state) => ({
      tagSuggestions: state.tagSuggestions.filter((s) => s.tag_id !== tagId),
    }))
  },

  dismissTagSuggestion: (idx: number) => {
    set((state) => ({
      tagSuggestions: state.tagSuggestions.filter((_, i) => i !== idx),
    }))
  },

  initEventListeners: () => {
    // Ghost arc / link listeners (existing — keep unchanged)
    listen('synix://ghost-arcs-updated', () => {
      void get().loadGhostArcs()
    }).catch(() => undefined)
    listen('synix://ghost-links-updated', () => {
      // Ghost links will be reloaded when a page is opened or manually
    }).catch(() => undefined)

    // Voice transcription streaming events
    listen<{ text: string }>('voice-transcription-partial', (event) => {
      set({ partialTranscription: event.payload.text })
    }).catch(() => undefined)

    listen<{ text: string }>('voice-transcription-final', (event) => {
      set({
        partialTranscription: '',
        finalTranscription: event.payload.text,
        isTranscribing: false,
      })
    }).catch(() => undefined)

    // Streaming token — append delta to the streaming bubble
    listen<{ conversation_id: string; delta: string }>('synix-token', (event) => {
      const { conversation_id, delta } = event.payload
      if (get().activeConversationId !== conversation_id) return
      set(s => {
        const streamingId = s.streamingMessageId
        if (!streamingId) return s
        const newContent = s.streamingContent + delta
        return {
          streamingContent: newContent,
          messages: s.messages.map(m =>
            m.id === streamingId ? { ...m, content: newContent } : m
          ),
        }
      })
    }).catch(() => undefined)

    // Stream complete — finalize message, persist to DB, store sources
    listen<{ conversation_id: string; text: string; sources: PageRef[]; tool_result: unknown | null }>('synix-done', async (event) => {
      const { conversation_id, text, sources, tool_result } = event.payload
      if (get().activeConversationId !== conversation_id) return

      const { streamingMessageId, streamingStartTime } = get()
      const latency = Date.now() - streamingStartTime
      const content = tool_result ? serializeToolPayload(text, tool_result) : text
      const normalizedSources = normalizePageRefs(sources)

      const finalMsg: SynixMessage = {
        id: streamingMessageId ?? crypto.randomUUID(),
        conversation_id,
        role: 'assistant',
        content,
        sources: normalizedSources,
        token_count: null,
        latency_ms: latency,
        created_at: new Date().toISOString(),
      }

      set(s => ({
        messages: s.messages.map(m => m.id === streamingMessageId ? finalMsg : m),
        isStreaming: false,
        streamingMessageId: null,
        streamingContent: '',
        lastSources: normalizedSources.map(ref_ => ref_.page_id),
        backendStatus: 'ready',
        backendError: null,
      }))
    }).catch(() => undefined)

    // Stream error — show error bubble, clear streaming state
    listen<{ conversation_id: string; error: string }>('synix-error', (event) => {
      const { conversation_id, error } = event.payload
      if (get().activeConversationId !== conversation_id) return

      const { streamingMessageId } = get()
      const errorMsg: SynixMessage = {
        id: streamingMessageId ?? crypto.randomUUID(),
        conversation_id,
        role: 'assistant',
        content: `Synix error: ${error}`,
        token_count: null,
        latency_ms: null,
        created_at: new Date().toISOString(),
      }
      set(s => ({
        messages: s.messages.map(m => m.id === streamingMessageId ? errorMsg : m),
        isStreaming: false,
        streamingMessageId: null,
        streamingContent: '',
        backendStatus: 'unavailable',
        backendError: `Synix response failed: ${error}`,
      }))
    }).catch(() => undefined)
  },
}))
