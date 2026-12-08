import { invoke } from '../platform/invoke'
import { create } from 'zustand'
import type {
  SynixConversation,
  SynixMessage,
  SynixAgentResponse,
  SynixCalendarContext,
  SynixCalendarWindow,
  SynixProviderStatus,
  SynixReviewAction,
  GhostArc,
  ReviewedGhostLink,
  RelatedNoteRead,
  PageRef,
  SynixToolCallPayload,
  SynixToolName,
  SynixToolResult,
  SynixToolReviewDraft,
  SynixToolReviewStatus,
} from '../types/synix'
import type { CalendarEvent, CaptureItem, EntityTag, KnowledgeGraphEdge, Quest, Tag, TimeBlock } from '../types/workspace'
import { apiRequest } from '../api/client'
import { AI_TIMEOUT_MS } from '../platform/requestDeadline'
import { useAuthStore } from './authStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { useSettingsStore } from './settingsStore'
import { useQuestStore } from './questStore'
import { useCalendarStore } from './calendarStore'
import { useCaptureStore } from './captureStore'
import { useTagStore } from './tagStore'
import { dateKeyAt } from '../utils/calendarModel'
import { isDesktop } from '../platform/runtime'
import { browserSessionGuard } from '../platform/browserSession'
import { stageAgentRun, submitAgentRun, type AgentRetryIdentity } from '../platform/synixAgentRecovery'
import { stageReviewDecision, submitReviewDecision } from '../platform/synixReviewRecovery'
import type { RecoveryDraft } from '../platform/drafts'
import { readCalendarWindow, sameCalendarWindow } from '../utils/synixCalendarWindow'
import { normalizePlanningSummary } from '../utils/synixPlanningSummary'

interface TagSuggestion {
  tag_id: string
  tag_name: string
  confidence: number
  color: string | null
  icon_emoji: string | null
  review_token: string
}

interface TagApplyRequest {
  operation_id: string
  entity_tag_id: string
  page_id: string
  tag_id: string
  review_token: string
  hlc: string
}
let tagReadGeneration = 0
const tagAttempts = new Map<string, TagApplyRequest>()
const tagPending = new Map<string, { generation: number; request: Promise<void> }>()

type SynixAvailabilityStatus = 'unknown' | 'ready' | 'unavailable'

type PendingAgentRun = AgentRetryIdentity

const SYNIX_VOICE_UNAVAILABLE_REASON = 'Voice is unavailable in the V1 release.'
const SYNIX_MODEL_UNAVAILABLE_MESSAGE = 'Synix local model is unavailable. Check model installation from AI settings.'
const SYNIX_BACKEND_UNAVAILABLE_MESSAGE = 'Synix backend storage is unavailable. Conversation history and responses may not load.'
let activeAgentController: AbortController | null = null
let conversationLoadGeneration = 0
let providerCheckGeneration = 0
let conversationListGeneration = 0
let citationLoadGeneration = 0
let authScopeGeneration = 0
let ghostArcScopeGeneration = 0
let ghostArcReadGeneration = 0
const ghostArcDecisions = new Map<string, { status: string; request: Promise<void> }>()
let relatedPageGeneration = 0
let relatedReadGeneration = 0
type RelatedChoice = 'promote' | 'dismiss'
const relatedAttempts = new Map<string, { choice: RelatedChoice; token: string; hlc: string }>()
const relatedPending = new Map<string, { generation: number; request: Promise<void> }>()

function retireRelatedNotes(): void {
  relatedPageGeneration++
  relatedReadGeneration++
  tagReadGeneration++
  useSynixStore.setState({ tagSuggestions: [], tagSuggestionStatus: 'idle', tagSuggestionError: null, tagSuggestionNotice: null, tagSuggestionPending: {}, tagSuggestionRetries: {} })
  useSynixStore.setState({ ghostLinks: [], ghostLinksError: null, ghostLinksStatus: 'idle', ghostLinksScanning: false,
    ghostLinkPending: {}, ghostLinkChoices: {}, ghostLinksNotice: null, ghostLinksNeedScan: false })
}

function retireGhostArcScope(): void {
  ghostArcScopeGeneration++
  ghostArcReadGeneration++
  useSynixStore.setState({ ghostArcs: [], ghostArcsError: null })
  retireRelatedNotes()
}
// A lock/unlock cycle invalidates work even when the final user and lock state match.
const unsubscribeAuthScope = useAuthStore.subscribe((state, previous) => {
  if (state.user !== previous.user || state.isLocked !== previous.isLocked || state.isAuthenticated !== previous.isAuthenticated) {
    authScopeGeneration++
    activeAgentController?.abort()
    relatedAttempts.clear()
    relatedPending.clear()
    tagAttempts.clear()
    tagPending.clear()
    retireGhostArcScope()
  }
})
const unsubscribeGhostArcVault = useWorkspaceStore.subscribe((state, previous) => {
  const current = state.vaults.find(vault => vault.id === state.activeVaultId)
  const old = previous.vaults.find(vault => vault.id === previous.activeVaultId)
  if (state.activeVaultId !== previous.activeVaultId || current?.user_id !== old?.user_id
    || current?.vault_type !== old?.vault_type || current?.is_deleted !== old?.is_deleted) retireGhostArcScope()
  else if (state.activePageId !== previous.activePageId || state.pages !== previous.pages) retireRelatedNotes()
})
const unsubscribeGhostArcMode = useSettingsStore.subscribe((state, previous) => {
  if (state.isMinimalMode !== previous.isMinimalMode) retireGhostArcScope()
})
if (import.meta.hot) import.meta.hot.dispose(() => {
  unsubscribeAuthScope()
  unsubscribeGhostArcVault()
  unsubscribeGhostArcMode()
})

function nativeGhostArcScope(): { userId: string; vaultId: string; generation: number; current: () => boolean } | null {
  const auth = useAuthStore.getState()
  const workspace = useWorkspaceStore.getState()
  const vault = workspace.vaults.find(item => item.id === workspace.activeVaultId)
  if (!isDesktop() || !auth.isAuthenticated || auth.isLocked || !auth.user
    || useSettingsStore.getState().isMinimalMode || !vault || vault.is_deleted
    || vault.vault_type !== 'cloud' || vault.user_id !== auth.user.id) return null
  const generation = ghostArcScopeGeneration
  return { userId: auth.user.id, vaultId: vault.id, generation,
    current: () => ghostArcScopeGeneration === generation }
}

function relatedScope(pageId: string) {
  const base = nativeGhostArcScope()
  const workspace = useWorkspaceStore.getState()
  const page = workspace.pages.find(p => p.id === pageId)
  if (!base || workspace.activePageId !== pageId || !page || page.vault_id !== base.vaultId || page.is_deleted || page.exclude_from_ai) return null
  const generation = relatedPageGeneration
  return { ...base, pageId, generation, current: () => base.current() && relatedPageGeneration === generation }
}

function validRelatedRead(value: RelatedNoteRead, pageId: string): boolean {
  return !!value && Array.isArray(value.items) && typeof value.needs_scan === 'boolean' && value.items.every(row =>
    typeof row.id === 'string' && row.status === 'suggested' && Number.isFinite(row.similarity_score)
    && row.similarity_score >= 0 && row.similarity_score <= 1 && /^[a-f0-9]{64}$/.test(row.review_token)
    && typeof row.source_title === 'string' && typeof row.target_title === 'string'
    && row.source_page_id !== row.target_page_id && [row.source_page_id, row.target_page_id].includes(pageId))
}

async function decideRelatedNote(linkId: string, vaultId: string, choice: RelatedChoice): Promise<void> {
  const store = useSynixStore.getState()
  const pageId = useWorkspaceStore.getState().activePageId
  const scope = pageId ? relatedScope(pageId) : null
  const row = store.ghostLinks.find(item => item.id === linkId)
  if (!scope || scope.vaultId !== vaultId || !row || store.ghostLinksScanning) return
  const key = `${scope.userId}:${vaultId}:${linkId}`
  const active = relatedPending.get(key)
  if (active?.generation === scope.generation) return active.request
  let attempt = relatedAttempts.get(key)
  if (attempt && attempt.token !== row.review_token) { relatedAttempts.delete(key); attempt = undefined }
  if (attempt && attempt.choice !== choice) {
    useSynixStore.setState({ ghostLinksError: 'A previous review is unconfirmed. Retry the same action or refresh related notes.' })
    return
  }
  try { attempt ??= { choice, token: row.review_token, hlc: choice === 'promote' ? generateHlc() : '' } }
  catch { useSynixStore.setState({ ghostLinksError: 'Check the device clock, then refresh related notes before linking.' }); return }
  const frozen = attempt
  relatedAttempts.set(key, frozen)
  relatedReadGeneration++
  useSynixStore.setState({ ghostLinksError: null, ghostLinksNotice: null,
    ghostLinkPending: { ...store.ghostLinkPending, [linkId]: choice }, ghostLinkChoices: { ...store.ghostLinkChoices, [linkId]: choice } })
  const entry = { generation: scope.generation, request: Promise.resolve() }
  entry.request = (async () => {
    try {
      await invoke(choice === 'promote' ? 'promote_ghost_link' : 'dismiss_ghost_link', {
        vaultId, linkId, reviewToken: frozen.token, ...(choice === 'promote' ? { hlc: frozen.hlc } : {}),
      })
      if (relatedAttempts.get(key) === frozen) relatedAttempts.delete(key)
      if (scope.current()) useSynixStore.setState(state => ({ ghostLinks: state.ghostLinks.filter(item => item.id !== linkId),
        ghostLinksError: null, ghostLinksNotice: choice === 'promote' ? 'Link review saved on this device.' : 'Suggestion dismissed.' }))
      if (scope.current() && choice === 'promote') {
        void useTagStore.getState().loadEdgesByEntity('page', scope.pageId).catch(() => {
          if (scope.current()) useSynixStore.setState({ ghostLinksNotice: 'Link review saved on this device. Refresh connections to check the current graph.' })
        })
      }
    } catch {
      if (scope.current()) useSynixStore.setState({ ghostLinksError: 'This review was not acknowledged. Retry the same action or refresh; it may already be queued.' })
    } finally {
      if (relatedPending.get(key) === entry) relatedPending.delete(key)
      if (scope.current()) {
        relatedReadGeneration++
        useSynixStore.setState(state => ({ ghostLinkPending: Object.fromEntries(Object.entries(state.ghostLinkPending).filter(([id]) => id !== linkId)) }))
      }
    }
  })()
  relatedPending.set(key, entry)
  return entry.request
}

function synixRequestScope(): () => boolean {
  const authGeneration = authScopeGeneration
  const vaultId = useWorkspaceStore.getState().activeVaultId
  const checkSession = isDesktop() ? () => undefined : browserSessionGuard()
  return () => {
    try {
      checkSession()
      return authScopeGeneration === authGeneration && useWorkspaceStore.getState().activeVaultId === vaultId
    } catch {
      return false
    }
  }
}

let nativeEvents: Promise<typeof import('@tauri-apps/api/event')> | null = null
async function listenNative<T>(eventName: string, handler: (event: { payload: T }) => void): Promise<void> {
  if (!isDesktop()) return
  nativeEvents ??= import('@tauri-apps/api/event').catch(error => { nativeEvents = null; throw error })
  const { listen } = await nativeEvents
  await listen<T>(eventName, handler)
}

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
  const message = error instanceof Error ? error.message.trim() : String(error).trim()
  if (message) return message.replace(/^Synix agent request failed with \d{3}:\s*/, '')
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
  if (rawEntityType !== undefined && !isPageRefEntityType(rawEntityType)) return null
  const entityType = isPageRefEntityType(rawEntityType) ? rawEntityType : blockId ? 'block' : 'page'
  const pageId = optionalStringField(value, 'page_id') ?? (entityType === 'page' ? optionalStringField(value, 'entity_id') : null)
  const entityId = optionalStringField(value, 'entity_id') ?? blockId ?? pageId
  if (!entityId || ((entityType === 'page' || entityType === 'block') && !pageId)) return null

  const pageTitle = optionalStringField(value, 'page_title') ?? optionalStringField(value, 'label') ?? 'Untitled'
  const excerpt = optionalStringField(value, 'excerpt') ?? ''
  const occurrenceStart = optionalStringField(value, 'occurrence_start')
  const occurrenceTimezone = optionalStringField(value, 'occurrence_timezone')
  if (occurrenceStart || occurrenceTimezone) {
    if (entityType !== 'calendar_event' || !occurrenceStart || !occurrenceTimezone
      || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(occurrenceStart) || !Number.isFinite(Date.parse(occurrenceStart))) return null
    try { new Intl.DateTimeFormat(undefined, { timeZone: occurrenceTimezone }) } catch { return null }
  }

  return {
    entity_type: entityType,
    entity_id: entityId,
    page_id: entityType === 'page' || entityType === 'block' ? pageId! : '',
    page_title: pageTitle,
    block_id: blockId ?? undefined,
    excerpt,
    range: normalizeCitationRange(value.range),
    label: optionalStringField(value, 'label'),
    ...(occurrenceStart ? { occurrence_start: occurrenceStart, occurrence_timezone: occurrenceTimezone } : {}),
  }
}

function normalizePageRefs(value: unknown): PageRef[] {
  if (!Array.isArray(value)) return []

  const seen = new Set<string>()
  const refs: PageRef[] = []
  for (const item of value) {
    const ref = normalizePageRef(item)
    if (!ref) continue

    const key = `${ref.entity_type}:${ref.entity_id}:${ref.block_id ?? ''}:${ref.occurrence_start ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    refs.push(ref)
  }

  return refs
}

function normalizeMessageSources(message: SynixMessage): SynixMessage {
  const normalized = normalizePlanningSummary(message)
  return message.role === 'assistant'
    ? { ...normalized, sources: normalizePageRefs(message.sources) }
    : { ...normalized, sources: [] }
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
      rationale: typeof rawDraft.rationale === 'string' ? rawDraft.rationale : undefined,
      confidence: typeof rawDraft.confidence === 'number' ? rawDraft.confidence : undefined,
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

function buildQuestFromDraft(vaultId: string, args: Record<string, unknown>, entityId: string): Quest {
  const timestamp = new Date().toISOString()
  const priorityValue = optionalStringField(args, 'priority')
  const priority = QUEST_PRIORITIES.includes(priorityValue as Quest['priority'])
    ? (priorityValue as Quest['priority'])
    : 'none'

  return {
    id: entityId,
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

function buildTimeBlockFromDraft(vaultId: string, args: Record<string, unknown>, entityId: string): TimeBlock {
  const timestamp = new Date().toISOString()
  return {
    id: entityId,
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

function buildCalendarEventFromDraft(vaultId: string, args: Record<string, unknown>, entityId: string): CalendarEvent {
  const timestamp = new Date().toISOString()
  return {
    id: entityId,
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

function buildCaptureFromDraft(vaultId: string, args: Record<string, unknown>, entityId: string): CaptureItem {
  const timestamp = new Date().toISOString()
  return {
    id: entityId,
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

function buildKnowledgeGraphEdgeFromDraft(vaultId: string, args: Record<string, unknown>, entityId: string): KnowledgeGraphEdge {
  const timestamp = new Date().toISOString()
  return {
    id: entityId,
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
  const entityId = draft.request_id
  switch (payload.tool) {
    case 'create_quest': {
      const quest = buildQuestFromDraft(vaultId, args, entityId)
      await invoke('create_quest', { quest })
      return quest.id
    }
    case 'create_time_block': {
      const block = buildTimeBlockFromDraft(vaultId, args, entityId)
      await invoke('create_time_block', { block })
      return block.id
    }
    case 'create_calendar_event': {
      const event = buildCalendarEventFromDraft(vaultId, args, entityId)
      await invoke('create_calendar_event', { event })
      return event.id
    }
    case 'create_capture': {
      const item = buildCaptureFromDraft(vaultId, args, entityId)
      await invoke('create_capture_item', { item })
      return item.id
    }
    case 'create_knowledge_graph_link': {
      const edge = buildKnowledgeGraphEdgeFromDraft(vaultId, args, entityId)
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
  const available = Boolean(action.revision && action.vault_id)
  const status = action.status === 'accepted' ? 'approved' : action.status === 'dismissed' ? 'cancelled' : available ? 'pending' : 'failed'
  const draft: SynixToolReviewDraft = {
    request_id: action.id,
    tool_name: action.type,
    source: 'synix',
    vault_id: action.vault_id || vaultId,
    arguments: action.payload,
    requires_review: true,
    side_effect: 'DurableWrite',
    lld8_category: action.label,
    rationale: action.rationale,
    confidence: action.confidence,
    created_at: action.created_at,
  }
  const payload: SynixToolCallPayload = {
    __synix_tool_call: true,
    tool: action.type,
    args: action.payload,
    result: {
      success: true,
      message: action.blocked_reason || (!available ? 'This legacy proposal cannot be approved. Request a new proposal.' : `${action.rationale} Confidence: ${Math.round(action.confidence * 100)}%.`),
      created_entity_id: action.created_entity_id ?? null,
      review_draft: available && action.status === 'pending' ? draft : null,
      status,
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
    review_action: action,
  }
}

function messagesWithReviews(messages: SynixMessage[]): SynixMessage[] {
  return messages.flatMap(message => [normalizeMessageSources(message), ...(message.review_actions ?? [])
    .map(action => reviewActionToMessage(message.conversation_id, action, action.vault_id ?? ''))])
}

async function decideServerReview(messageId: string, decision: 'accepted' | 'dismissed'): Promise<void> {
  const message = useSynixStore.getState().messages.find(item => item.id === messageId)
  const action = message?.review_action
  const payload = message ? parseToolPayload(message.content) : null
  if (!message || !action || !action.vault_id || !action.revision || (action.blocked_reason && decision === 'accepted') || !payload
    || !['pending', 'failed'].includes(payload.result.status ?? 'pending') || action.status !== 'pending') return
  const auth = useAuthStore.getState()
  if (!auth.user || !auth.isAuthenticated || auth.isLocked) return
  if (message.review_decision && message.review_decision !== decision) return
  const currentScope = synixRequestScope()
  const current = () => currentScope() && useSynixStore.getState().activeConversationId === message.conversation_id
  const update = (status: SynixToolReviewStatus, text: string) => useSynixStore.setState(state => ({
    messages: state.messages.map(item => item.id !== messageId ? item : { ...item, review_decision: decision,
      content: updateToolPayloadContent(item.content, value => ({ ...value, result: { ...value.result, status,
        success: status !== 'failed', message: text } })) }),
  }))
  update('approving', 'Saving decision...')
  try {
    validateSynixVault(action.vault_id)
    if (useWorkspaceStore.getState().activeVaultId !== action.vault_id) throw new Error('Open the proposal vault before deciding.')
    const body = JSON.stringify({ decision, expected_revision: action.revision })
    const result = isDesktop() ? { action: await apiRequest<SynixReviewAction>(`/synix/review-actions/${action.id}/decision`,
      { method: 'POST', body }, 'Synix proposal decision'), cleanupWarning: null }
      : await submitReviewDecision(await stageReviewDecision(auth.user.id, message.conversation_id, action, decision, current), current)
    const saved = result.action
    if (!current()) return
    if (saved.id !== action.id || saved.type !== action.type || saved.vault_id !== action.vault_id
      || saved.status !== decision || !saved.revision || (decision === 'accepted' && !saved.created_entity_id)) {
      throw new Error('The proposal acknowledgment could not be verified. Retry the same decision.')
    }
    useSynixStore.setState(state => ({ messages: state.messages.map(item => item.id === messageId
      ? reviewActionToMessage(message.conversation_id, saved, action.vault_id!) : item),
      ...(result.cleanupWarning ? { backendError: result.cleanupWarning } : {}) }))
    if (decision === 'accepted' && action.type === 'create_quest' && current()) {
      try { await useQuestStore.getState().loadQuests(action.vault_id) } catch {
        if (current()) useSynixStore.setState({ backendError: 'The quest was saved. Refresh Quests to load it.' })
      }
    }
  } catch (error) {
    if (!current()) return
    update('failed', `Decision not confirmed: ${formatSynixError(error)} Retry the same decision or reload conversation history.`)
  }
}

type SynixState = {
  // Chat
  conversations: SynixConversation[]
  activeConversationId: string | null
  messages: SynixMessage[]
  isMessagesLoading: boolean
  recoveredPrompt: RecoveryDraft | null
  conversationListStatus: 'unknown' | 'loading' | 'ready' | 'error'
  conversationListError: string | null
  messageLoadError: string | null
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
  lastFailedPrompt: string | null
  pendingAgentRun: PendingAgentRun | null
  unavailableCapabilities: string[]

  // Voice (push-to-talk)
  isListening: boolean
  isTranscribing: boolean
  voiceError: string | null
  voiceUnavailableReason: string
  partialTranscription: string
  finalTranscription: string

  // Ghost Arcs
  ghostArcs: GhostArc[]
  ghostArcsError: string | null

  // Ghost Links (per-page)
  ghostLinks: ReviewedGhostLink[]
  ghostLinksError: string | null
  ghostLinksStatus: 'idle' | 'loading' | 'ready' | 'error'
  ghostLinksScanning: boolean
  ghostLinksNeedScan: boolean
  ghostLinksNotice: string | null
  ghostLinkPending: Record<string, RelatedChoice>
  ghostLinkChoices: Record<string, RelatedChoice>

  // Tag suggestions (Block 2)
  tagSuggestions: TagSuggestion[]
  tagSuggestionStatus: 'idle' | 'loading' | 'ready' | 'error'
  tagSuggestionError: string | null
  tagSuggestionNotice: string | null
  tagSuggestionPending: Record<string, boolean>
  tagSuggestionRetries: Record<string, boolean>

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
  sendMessage: (content: string, options?: { sourceDraft?: RecoveryDraft; onStaged?: () => void; calendarWindow?: SynixCalendarWindow; retryLast?: boolean }) => Promise<void>
  cancelResponse: () => void
  showRecoveredAgent: (response: SynixAgentResponse, vaultId: string) => void
  approveToolDraft: (messageId: string) => Promise<void>
  cancelToolDraft: (messageId: string) => Promise<void>
  openCitationSource: (source: PageRef) => Promise<void>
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
  scanRelatedNotes: (pageId: string) => Promise<void>
  updateGhostLinkStatus: (linkId: string, status: 'accepted' | 'dismissed') => Promise<void>
  promoteGhostLink: (linkId: string, vaultId: string) => Promise<void>

  // Tag suggestion actions
  loadTagSuggestions: (pageId: string, vaultId: string) => Promise<void>
  applyTagSuggestion: (pageId: string, tagId: string, vaultId: string) => Promise<void>
  dismissTagSuggestion: (tagId: string) => void

  // Event listeners
  initEventListeners: () => void
}

export const useSynixStore = create<SynixState>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  messages: [],
  isMessagesLoading: false,
  recoveredPrompt: null,
  conversationListStatus: 'unknown',
  conversationListError: null,
  messageLoadError: null,
  isStreaming: false,
  isChatOpen: false,
  lastSources: [],

  highlightBlockId: null,
  citationNavigationError: null,

  // Streaming state
  streamingMessageId: null,
  streamingContent: '',
  streamingStartTime: 0,
  lastFailedPrompt: null,
  pendingAgentRun: null,
  unavailableCapabilities: [],

  // Voice (push-to-talk)
  isListening: false,
  isTranscribing: false,
  voiceError: null,
  voiceUnavailableReason: SYNIX_VOICE_UNAVAILABLE_REASON,
  partialTranscription: '',
  finalTranscription: '',

  ghostArcs: [],
  ghostArcsError: null,
  ghostLinks: [],
  ghostLinksError: null,
  ghostLinksStatus: 'idle',
  ghostLinksScanning: false,
  ghostLinksNeedScan: false,
  ghostLinksNotice: null,
  ghostLinkPending: {},
  ghostLinkChoices: {},
  tagSuggestions: [],
  tagSuggestionStatus: 'idle',
  tagSuggestionError: null,
  tagSuggestionNotice: null,
  tagSuggestionPending: {},
  tagSuggestionRetries: {},

  isModelReady: false,
  modelStatus: 'unknown',
  modelError: null,
  providerStatus: null,
  backendStatus: 'unknown',
  backendError: null,

  checkModelReady: async () => {
    const generation = ++providerCheckGeneration
    const isCurrentScope = synixRequestScope()
    const isCurrent = () => isCurrentScope() && generation === providerCheckGeneration
    set({ modelStatus: 'unknown', modelError: null })
    try {
      const providerStatus = await apiRequest<SynixProviderStatus>('/synix/provider-status', undefined, 'Synix provider status')
      if (!isCurrent()) return
      const isReady = providerStatus.status === 'ready'
      set({
        providerStatus,
        isModelReady: isReady,
        modelStatus: isReady ? 'ready' : 'unavailable',
        modelError: isReady ? null : (providerStatus.reason ?? SYNIX_MODEL_UNAVAILABLE_MESSAGE),
      })
      return
    } catch (error) {
      if (!isCurrent()) return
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
        })
        return
      }
    }

    try {
      const models = await invoke<Array<{ id: string; status: string }>>('check_model_status')
      if (!isCurrent()) return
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
      if (!isCurrent()) return
      set({
        providerStatus: null,
        isModelReady: false,
        modelStatus: 'unavailable',
        modelError: `Model status check failed: ${formatSynixError(error)}`,
      })
    }
  },

  loadConversations: async () => {
    const generation = ++conversationListGeneration
    const isCurrentScope = synixRequestScope()
    const isCurrent = () => isCurrentScope() && generation === conversationListGeneration
    set({ conversationListStatus: 'loading', conversationListError: null })
    try {
      const conversations = await apiRequest<SynixConversation[]>('/conversations', undefined, 'Synix conversations')
      if (!isCurrent()) return
      set({ conversations, conversationListStatus: 'ready', conversationListError: null })
    } catch (error) {
      if (!isCurrent()) return
      try {
        if (!isDesktop()) throw error
        const conversations = await invoke<SynixConversation[]>('get_conversations')
        if (!isCurrent()) return
        set({ conversations, conversationListStatus: 'ready', conversationListError: null })
      } catch {
        if (!isCurrent()) return
        set({
          conversationListStatus: 'error',
          conversationListError: `${SYNIX_BACKEND_UNAVAILABLE_MESSAGE} ${formatSynixError(error)}`,
        })
      }
    }
  },

  createConversation: async () => {
    if (get().isMessagesLoading || get().isStreaming || get().conversationListStatus === 'loading') throw new Error('Wait for the current conversation before creating another.')
    const generation = ++conversationLoadGeneration
    const isCurrentScope = synixRequestScope()
    const isCurrent = () => isCurrentScope() && generation === conversationLoadGeneration
    const checkScope = () => { if (!isCurrent()) throw new Error('The workspace session changed.') }
    set({ isMessagesLoading: true })
    try {
      const conv = await apiRequest<SynixConversation>(
        '/conversations',
        { method: 'POST', body: JSON.stringify({ title: 'New Chat' }) },
        'Create Synix conversation',
      )
      checkScope()
      set(state => ({ conversations: [conv, ...state.conversations.filter(row => row.id !== conv.id)] }))
      await get().loadConversations()
      checkScope()
      set({ activeConversationId: conv.id, messages: [], messageLoadError: null, lastFailedPrompt: null, backendStatus: 'ready', backendError: null })
      return conv.id
    } catch (error) {
      checkScope()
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
        checkScope()
        set(state => ({ conversations: [conv, ...state.conversations.filter(row => row.id !== conv.id)] }))
        await get().loadConversations()
        checkScope()
        set({ activeConversationId: conv.id, messages: [], messageLoadError: null, lastFailedPrompt: null, backendStatus: 'ready', backendError: null })
        return conv.id
      } catch {
        checkScope()
        set({
          backendStatus: 'unavailable',
          backendError: `Unable to create a Synix conversation: ${formatSynixError(error)}`,
        })
        throw error
      }
    } finally {
      if (isCurrent()) set({ isMessagesLoading: false })
    }
  },

  deleteConversation: async (id: string) => {
    const isCurrent = synixRequestScope()
    const checkScope = () => { if (!isCurrent()) throw new Error('The workspace session changed.') }
    try {
      try {
        await apiRequest<void>(`/conversations/${id}`, { method: 'DELETE' }, 'Delete Synix conversation')
        checkScope()
      } catch (apiError) {
        checkScope()
        try {
          await invoke('delete_synix_conversation', {
            conversationId: id,
            hlc: generateHlc(),
          })
          checkScope()
        } catch {
          throw apiError
        }
      }
      if (get().activeConversationId === id) {
        if (get().isStreaming) get().cancelResponse()
        conversationLoadGeneration++
        set({ activeConversationId: null, messages: [], isMessagesLoading: false, messageLoadError: null, lastFailedPrompt: null })
      }
      set(state => ({ conversations: state.conversations.filter(row => row.id !== id) }))
      await get().loadConversations()
      checkScope()
    } catch (error) {
      checkScope()
      const message = `Unable to delete the conversation: ${formatSynixError(error)}`
      set({ backendError: message })
      throw new Error(message)
    }
  },

  setActiveConversation: async (id: string | null) => {
    const generation = ++conversationLoadGeneration
    const isCurrentScope = synixRequestScope()
    const isCurrent = () => isCurrentScope() && generation === conversationLoadGeneration && get().activeConversationId === id
    if (get().isStreaming) get().cancelResponse()
    const cachedMessages = get().activeConversationId === id ? get().messages : []
    set({ activeConversationId: id, messages: cachedMessages, messageLoadError: null, isMessagesLoading: Boolean(id), lastFailedPrompt: null })
    if (id) {
      try {
        const messages = await apiRequest<SynixMessage[]>(`/conversations/${id}/messages`, undefined, 'Synix messages')
        if (!isCurrent()) return
        set({
          messages: messagesWithReviews(messages),
          isMessagesLoading: false,
          messageLoadError: null,
        })
      } catch (error) {
        if (!isCurrent()) return
        try {
          if (!isDesktop()) throw error
          const messages = await invoke<SynixMessage[]>('get_synix_messages', { conversationId: id })
          if (!isCurrent()) return
          set({
            messages: messagesWithReviews(messages),
            isMessagesLoading: false,
            messageLoadError: null,
          })
        } catch {
          if (!isCurrent()) return
          set({
            isMessagesLoading: false,
            messageLoadError: `Unable to load Synix messages: ${formatSynixError(error)}`,
          })
        }
      }
    } else {
      set({ messages: [], messageLoadError: null, isMessagesLoading: false })
    }
  },

  sendMessage: async (content: string, options) => {
    if (get().isMessagesLoading || get().messageLoadError) return
    if (useSettingsStore.getState().isMinimalMode) return
    const auth = useAuthStore.getState()
    if (!auth.isAuthenticated || !auth.user || auth.isLocked) return
    const isCurrentScope = synixRequestScope()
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
    if (!isCurrentScope() || get().activeConversationId !== activeConversationId
      || get().isStreaming || useSettingsStore.getState().isMinimalMode) return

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
    const previousRun = get().pendingAgentRun
    if (options?.retryLast && (!previousRun || previousRun.userId !== auth.user.id || previousRun.vaultId !== vaultId
      || previousRun.conversationId !== activeConversationId || previousRun.content !== content)) throw new Error('This request is no longer available. Reopen Recovery drafts.')
    const requestedWindow = options?.retryLast ? previousRun?.calendarWindow : options?.calendarWindow
    const calendarWindow = requestedWindow ? readCalendarWindow(requestedWindow) : undefined
    const retry = previousRun?.userId === auth.user.id && previousRun.vaultId === vaultId
      && previousRun.conversationId === activeConversationId && previousRun.content === content
      && sameCalendarWindow(previousRun.calendarWindow, calendarWindow)
      ? previousRun : null
    const operationId = retry?.operationId ?? crypto.randomUUID()
    const pendingRun: PendingAgentRun = retry ?? {
      operationId, userId: auth.user.id, vaultId, conversationId: activeConversationId, content,
      body: JSON.stringify({ vault_id: vaultId, content, operation_id: operationId, ...(calendarWindow ? { calendar_window: calendarWindow } : {}) }),
      ...(calendarWindow ? { calendarWindow } : {}),
      userMessageId: crypto.randomUUID(), responseMessageId: crypto.randomUUID(),
    }

    // Build and optimistically render user message
    const userMsg: SynixMessage = {
      id: pendingRun.userMessageId,
      conversation_id: activeConversationId,
      role: 'user',
      content,
      token_count: null,
      latency_ms: null,
      created_at: now,
    }

    // Create streaming placeholder for the assistant response
    const streamingId = pendingRun.responseMessageId
    const streamingPlaceholder: SynixMessage = {
      id: streamingId,
      conversation_id: activeConversationId,
      role: 'assistant',
      content: '',
      token_count: null,
      latency_ms: null,
      created_at: new Date().toISOString(),
    }
    const controller = new AbortController()
    activeAgentController = controller

    set(s => ({
      messages: [...s.messages.filter(message => message.id !== userMsg.id && message.id !== streamingId), userMsg, streamingPlaceholder],
      isStreaming: true,
      streamingMessageId: streamingId,
      streamingContent: '',
      streamingStartTime: Date.now(),
      lastFailedPrompt: content,
      pendingAgentRun: pendingRun,
    }))

    try {
      let recoveryResult: Awaited<ReturnType<typeof submitAgentRun>> | null = null
      if (!isDesktop()) {
        const draft = await stageAgentRun(pendingRun, () => isCurrentScope() && !controller.signal.aborted && activeAgentController === controller, options?.sourceDraft)
        if (!isCurrentScope() || controller.signal.aborted || activeAgentController !== controller) return
        options?.onStaged?.()
        recoveryResult = await submitAgentRun(draft, controller.signal, isCurrentScope)
      }
      if (isDesktop()) options?.onStaged?.()
      const response = recoveryResult?.response ?? await apiRequest<SynixAgentResponse>(
        `/conversations/${activeConversationId}/agent`,
        {
          method: 'POST',
          body: pendingRun.body,
          signal: controller.signal,
          timeoutMs: AI_TIMEOUT_MS,
        },
        'Synix agent request',
      )
      if (controller.signal.aborted || activeAgentController !== controller || !isCurrentScope()
        || get().activeConversationId !== activeConversationId || get().streamingMessageId !== streamingId) return
      const assistantMessage = response.messages.find((message) => message.role === 'assistant')
      const savedUserMessage = response.messages.find((message) => message.role === 'user')
      const normalizedSources = normalizePageRefs(response.sources)
      const finalMsg: SynixMessage = normalizePlanningSummary({
        id: assistantMessage?.id ?? streamingId,
        conversation_id: activeConversationId,
        role: 'assistant',
        content: response.answer,
        sources: normalizedSources,
        agent_steps: response.steps,
        calendar_context: response.calendar_context,
        planning_context: assistantMessage?.planning_context,
        planning_context_status: assistantMessage?.planning_context_status,
        token_count: assistantMessage?.token_count ?? null,
        latency_ms: response.latency_ms,
        created_at: assistantMessage?.created_at ?? new Date().toISOString(),
      })
      const reviewMessages = response.review_actions.map((action) =>
        reviewActionToMessage(activeConversationId, action, vaultId),
      )

      set(s => ({
        conversations: s.conversations.some((conversation) => conversation.id === response.conversation.id)
          ? s.conversations.map((conversation) => conversation.id === response.conversation.id && conversation.hlc_timestamp <= response.conversation.hlc_timestamp ? response.conversation : conversation)
          : [response.conversation, ...s.conversations],
        messages: [
          ...s.messages.map(m => m.id === streamingId ? finalMsg : m.id === userMsg.id && savedUserMessage ? savedUserMessage : m),
          ...reviewMessages,
        ],
        isStreaming: false,
        streamingMessageId: null,
        streamingContent: '',
        lastFailedPrompt: null,
        pendingAgentRun: null,
        unavailableCapabilities: response.unavailable_capabilities,
        lastSources: normalizedSources.map(ref_ => ref_.page_id),
        backendStatus: 'ready',
        backendError: recoveryResult?.cleanupWarning ?? null,
        providerStatus: {
          status: 'ready',
          provider: response.provider,
          model: response.model,
          mode: response.provider === 'gemini' ? 'live' : 'mock',
          reason: null,
        },
      }))
    } catch (e: unknown) {
      if (controller.signal.aborted || activeAgentController !== controller || !isCurrentScope()
        || get().activeConversationId !== activeConversationId || get().streamingMessageId !== streamingId) return
      if (e instanceof DOMException && e.name === 'AbortError') return
      const { streamingMessageId } = get()
      const errorText = formatSynixError(e)
      const errorMsg: SynixMessage = {
        id: streamingMessageId ?? crypto.randomUUID(),
        conversation_id: activeConversationId,
        role: 'assistant',
        content: errorText,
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
        backendError: errorText,
      }))
    } finally {
      if (activeAgentController === controller) {
        activeAgentController = null
        if (get().streamingMessageId === streamingId) {
          set({ isStreaming: false, streamingMessageId: null, streamingContent: '' })
        }
      }
    }
  },

  cancelResponse: () => {
    const { streamingMessageId } = get()
    if (!streamingMessageId) return
    activeAgentController?.abort()
    activeAgentController = null
    const cancelledMessage: SynixMessage = {
      id: streamingMessageId,
      conversation_id: get().activeConversationId ?? '',
      role: 'assistant',
      content: 'Response cancelled. No proposals were applied. Conversation history may still have been saved.',
      token_count: null,
      latency_ms: null,
      created_at: new Date().toISOString(),
    }
    set((state) => ({
      messages: state.messages.map((message) => message.id === streamingMessageId ? cancelledMessage : message),
      isStreaming: false,
      streamingMessageId: null,
      streamingContent: '',
      backendStatus: 'ready',
      backendError: null,
    }))
  },

  showRecoveredAgent: (response, vaultId) => {
    const auth = useAuthStore.getState()
    if (!auth.isAuthenticated || auth.isLocked || auth.user?.id !== response.conversation.user_id || get().isStreaming
      || !getSynixAllowedVault(vaultId)) throw new Error('The workspace session changed. Reopen Recovery drafts.')
    conversationLoadGeneration++
    conversationListGeneration++
    set(state => ({
      conversations: state.conversations.some(row => row.id === response.conversation.id)
        ? state.conversations.map(row => row.id === response.conversation.id && row.hlc_timestamp <= response.conversation.hlc_timestamp ? response.conversation : row)
        : [response.conversation, ...state.conversations],
      activeConversationId: response.conversation.id,
      messages: [...response.messages.map(message => normalizeMessageSources(message.role === 'assistant'
        ? { ...message, calendar_context: response.calendar_context } : message)), ...response.review_actions.map(action => reviewActionToMessage(response.conversation.id, action, vaultId))],
      isMessagesLoading: false, lastFailedPrompt: null, pendingAgentRun: null,
      messageLoadError: null,
      conversationListStatus: state.conversationListStatus === 'loading' ? 'unknown' : state.conversationListStatus,
      backendStatus: 'ready', backendError: null, unavailableCapabilities: response.unavailable_capabilities,
    }))
  },

  approveToolDraft: async (messageId: string) => {
    const message = get().messages.find((item) => item.id === messageId)
    if (!message) return
    if (message.review_action) return decideServerReview(messageId, message.review_decision ?? 'accepted')

    const payload = parseToolPayload(message.content)
    if (!payload || !['pending', 'failed'].includes(payload.result.status ?? 'pending')) return
    const currentScope = synixRequestScope()
    const conversationId = get().activeConversationId
    const current = () => currentScope() && get().activeConversationId === conversationId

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
      if (!current()) return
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
      if (!current()) return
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

  cancelToolDraft: async (messageId: string) => {
    const message = get().messages.find(item => item.id === messageId)
    if (message?.review_action) return decideServerReview(messageId, 'dismissed')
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

  openCitationSource: async (source: PageRef) => {
    const workspace = useWorkspaceStore.getState()
    const checkScope = synixRequestScope()
    const request = ++citationLoadGeneration
    const conversationId = get().activeConversationId
    const view = workspace.activeView
    const route = window.location.href
    const isCurrent = () => checkScope() && request === citationLoadGeneration
      && get().activeConversationId === conversationId && useWorkspaceStore.getState().activeView === view
      && window.location.href === route
    const auth = useAuthStore.getState()
    const activeVault = workspace.vaults.find(item => item.id === workspace.activeVaultId && !item.is_deleted)
    if (auth.isLocked || !auth.isAuthenticated || !activeVault || activeVault.vault_type !== 'cloud'
      || activeVault.user_id !== auth.user?.id) {
      set({ citationNavigationError: 'Unlock an authorized cloud workspace to open this source.' })
      return
    }
    if (source.entity_type !== 'page' && source.entity_type !== 'block') {
      const kind = source.entity_type
      const capture = kind === 'capture' || kind === 'q_card'
      if (!capture && kind !== 'quest' && kind !== 'calendar_event') {
        set({ citationNavigationError: 'This source type cannot be opened yet.' })
        return
      }
      try {
        type SourceSnapshot = { state: string; entity: Quest | CalendarEvent | CaptureItem | null }
        const wireType = capture ? 'capture_item' : kind
        const snapshot = isDesktop() && !source.occurrence_start
          ? await invoke<SourceSnapshot>('read_native_citation_source', {
            vaultId: activeVault.id, entityType: wireType, entityId: source.entity_id,
          })
          : await apiRequest<SourceSnapshot>(`/recovery/${wireType}/${encodeURIComponent(source.entity_id)}`,
            undefined, 'Synix citation source')
        if (!isCurrent()) return
        const entity = snapshot.entity
        if (snapshot.state !== 'available' || !entity || entity.id !== source.entity_id
          || entity.vault_id !== activeVault.id || entity.is_deleted || ('exclude_from_ai' in entity && entity.exclude_from_ai)
          || (capture && (!('user_id' in entity) || entity.user_id !== auth.user?.id))) {
          set({ citationNavigationError: 'Citation source is not available in the current workspace.' })
          return
        }
        let route: string
        if (kind === 'quest' && 'status' in entity) {
          useQuestStore.setState(state => ({ quests: [...state.quests.filter(item => item.id !== entity.id), entity] }))
          useQuestStore.getState().setActiveQuestId(entity.id)
          workspace.setActiveView('quests')
          route = 'quests'
        } else if (kind === 'calendar_event' && 'recurrence_rule' in entity) {
          let selectedStart = entity.start_time
          if (source.occurrence_start) {
            const start = entity.recurrence_rule ? source.occurrence_start : entity.start_time
            const checked = await apiRequest<SynixCalendarContext>('/synix/calendar-context', {
              method: 'POST', body: JSON.stringify({ vault_id: activeVault.id, start_time: start,
                end_time: new Date(Date.parse(start) + 1).toISOString(), timezone: source.occurrence_timezone }),
            }, 'Synix occurrence source')
            if (!isCurrent()) return
            const occurrence = checked.vault_id === activeVault.id && checked.scope === 'ai_eligible_calendar_only'
              && Array.isArray(checked.occurrences) ? checked.occurrences.find(item => item.event_id === entity.id
                && Date.parse(item.original_start) === Date.parse(source.occurrence_start!)) : undefined
            if (!occurrence) throw new Error('This Calendar occurrence changed or is no longer available to AI. Request an updated answer.')
            selectedStart = occurrence.start_time
          }
          useCalendarStore.setState(state => ({ events: [...state.events.filter(item => item.id !== entity.id), entity] }))
          const calendar = useCalendarStore.getState()
          calendar.setSelectedDate(dateKeyAt(selectedStart, calendar.displayTimezone))
          calendar.setActiveEventId(entity.id, entity.recurrence_rule ? source.occurrence_start : null)
          workspace.setActiveView('calendar')
          route = 'calendar'
        } else if (capture && 'body' in entity) {
          useCaptureStore.setState(state => ({ captures: [...state.captures.filter(item => item.id !== entity.id), entity] }))
          workspace.setActiveView('inbox')
          route = `inbox?capture=${encodeURIComponent(entity.id)}`
        } else throw new Error('Citation source could not be verified.')
        set({ citationNavigationError: null, highlightBlockId: null, isChatOpen: false })
        window.dispatchEvent(new CustomEvent('synapse-open-entity', { detail: { route } }))
      } catch (failure) {
        if (isCurrent()) set({ citationNavigationError: formatSynixError(failure) })
      }
      return
    }
    const page = workspace.pages.find((item) => item.id === source.page_id && !item.is_deleted)
    const vault = page ? workspace.vaults.find((item) => item.id === page.vault_id) : null
    if (!page || page.vault_id !== activeVault.id || page.exclude_from_ai || !vault || vault.vault_type === 'local') {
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
    window.dispatchEvent(new CustomEvent('synapse-open-entity', { detail: { route: `page/${page.id}` } }))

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
    const scope = nativeGhostArcScope()
    const read = ++ghostArcReadGeneration
    if (!scope) {
      set({ ghostArcs: [], ghostArcsError: null })
      return
    }
    set({ ghostArcsError: null })
    try {
      const ghostArcs = await invoke<GhostArc[]>('get_ghost_arcs', { vaultId: scope.vaultId })
      if (scope.current() && read === ghostArcReadGeneration) {
        set({ ghostArcs: ghostArcs.filter(arc => arc.user_id === scope.userId), ghostArcsError: null })
      }
    } catch {
      if (scope.current() && read === ghostArcReadGeneration) {
        set({ ghostArcsError: 'Schedule suggestions could not be loaded. Retry when signed in and unlocked.' })
      }
    }
  },

  updateGhostArcStatus: async (arcId: string, status: 'accepted' | 'dismissed') => {
    const scope = nativeGhostArcScope()
    if (!scope) {
      set({ ghostArcs: [], ghostArcsError: null })
      return
    }
    const key = JSON.stringify([scope.generation, scope.vaultId, arcId])
    const pending = ghostArcDecisions.get(key)
    if (pending) {
      if (pending.status !== status) set({ ghostArcsError: 'This suggestion is being reviewed. Wait before trying again.' })
      return pending.request
    }
    // Retire reads on both sides of the decision so a pre-commit snapshot cannot
    // put an acknowledged suggestion back into the list.
    ghostArcReadGeneration++
    set({ ghostArcsError: null })
    const request = (async () => {
      try {
        await invoke(status === 'accepted' ? 'accept_ghost_arc' : 'dismiss_ghost_arc', { vaultId: scope.vaultId, arcId })
        if (scope.current()) set({ ghostArcs: get().ghostArcs.filter(arc => arc.id !== arcId), ghostArcsError: null })
      } catch {
        if (scope.current()) set({ ghostArcsError: 'This suggestion was not acknowledged. Refresh and retry; no schedule was created.' })
      } finally {
        ghostArcDecisions.delete(key)
        if (scope.current()) ghostArcReadGeneration++
      }
    })()
    ghostArcDecisions.set(key, { status, request })
    return request
  },

  loadGhostLinks: async (pageId: string) => {
    const scope = relatedScope(pageId)
    if (!scope || get().ghostLinksScanning) return
    const read = ++relatedReadGeneration
    set({ ghostLinksStatus: 'loading', ghostLinksError: null })
    try {
      const response = await invoke<RelatedNoteRead>('get_ghost_links', { pageId, vaultId: scope.vaultId })
      if (!scope.current() || read !== relatedReadGeneration) return
      if (!validRelatedRead(response, pageId)) throw new Error('Invalid related-note response')
      const choices: Record<string, RelatedChoice> = {}
      for (const row of response.items) {
        const key = `${scope.userId}:${scope.vaultId}:${row.id}`
        const attempt = relatedAttempts.get(key)
        if (attempt?.token === row.review_token) choices[row.id] = attempt.choice
      }
      set({ ghostLinks: response.items, ghostLinksNeedScan: response.needs_scan, ghostLinksStatus: 'ready',
        ghostLinksError: null, ghostLinkChoices: choices })
    } catch {
      if (scope.current() && read === relatedReadGeneration) set({ ghostLinksStatus: 'error',
        ghostLinksError: 'Related notes could not be verified. Refresh to try again.' })
    }
  },

  scanRelatedNotes: async (pageId: string) => {
    const scope = relatedScope(pageId)
    if (!scope || get().ghostLinksScanning || Object.keys(get().ghostLinkPending).length) return
    relatedReadGeneration++
    set({ ghostLinksScanning: true, ghostLinksError: null, ghostLinksNotice: null })
    try {
      await invoke<number>('trigger_ghost_link_scan', { vaultId: scope.vaultId })
      if (!scope.current()) return
      set({ ghostLinksScanning: false, ghostLinksNotice: 'Saved-note analysis complete.' })
      await get().loadGhostLinks(pageId)
    } catch {
      if (scope.current()) set({ ghostLinksScanning: false, ghostLinksError:
        'Analysis did not return a verified result. Refresh related notes before trying again.' })
    } finally {
      if (scope.current()) set({ ghostLinksScanning: false })
    }
  },

  updateGhostLinkStatus: async (linkId: string, status: 'accepted' | 'dismissed') => {
    const vaultId = useWorkspaceStore.getState().activeVaultId
    if (vaultId) await decideRelatedNote(linkId, vaultId, status === 'accepted' ? 'promote' : 'dismiss')
  },

  promoteGhostLink: (linkId: string, vaultId: string) => decideRelatedNote(linkId, vaultId, 'promote'),

  loadTagSuggestions: async (pageId: string, vaultId: string) => {
    const scope = relatedScope(pageId)
    if (!scope || scope.vaultId !== vaultId || Object.keys(get().tagSuggestionPending).length || get().tagSuggestionStatus === 'loading') return
    const read = ++tagReadGeneration
    set({ tagSuggestionStatus: 'loading', tagSuggestionError: null, tagSuggestionNotice: null })
    try {
      const response = await invoke<{ user_id: string; vault_id: string; page_id: string; suggestions: TagSuggestion[] }>('suggest_tags_for_page', { pageId, vaultId })
      if (!scope.current() || read !== tagReadGeneration) return
      if (!response || response.user_id !== scope.userId || response.vault_id !== vaultId || response.page_id !== pageId
        || !Array.isArray(response.suggestions) || response.suggestions.length > 5
        || new Set(response.suggestions.map(row => row.tag_id)).size !== response.suggestions.length
        || response.suggestions.some(row => typeof row.tag_id !== 'string' || typeof row.tag_name !== 'string' || !row.tag_name.trim()
          || (row.icon_emoji !== null && typeof row.icon_emoji !== 'string') || (row.color !== null && typeof row.color !== 'string')
          || !Number.isFinite(row.confidence) || row.confidence <= 0.3 || row.confidence > 1 || !/^[a-f0-9]{64}$/.test(row.review_token))) throw new Error('Unverified tag response')
      const retries: Record<string, boolean> = {}
      for (const row of response.suggestions) {
        const key = `${scope.userId}:${vaultId}:${pageId}:${row.tag_id}:${row.review_token}`
        if (tagAttempts.has(key)) retries[row.tag_id] = true
      }
      set({ tagSuggestions: response.suggestions, tagSuggestionStatus: 'ready', tagSuggestionRetries: retries })
    } catch {
      if (scope.current() && read === tagReadGeneration) set({ tagSuggestionStatus: 'error', tagSuggestionError: 'Tag suggestions could not be verified. Check the local model, then suggest tags again.' })
    }
  },

  applyTagSuggestion: async (pageId: string, tagId: string, vaultId: string) => {
    const scope = relatedScope(pageId)
    const row = get().tagSuggestions.find(item => item.tag_id === tagId)
    if (!scope || scope.vaultId !== vaultId || !row || get().tagSuggestionStatus === 'loading') return
    const key = `${scope.userId}:${vaultId}:${pageId}:${tagId}:${row.review_token}`
    const active = tagPending.get(key)
    if (active?.generation === scope.generation) return active.request
    let request = tagAttempts.get(key)
    try { request ??= { operation_id: crypto.randomUUID(), entity_tag_id: crypto.randomUUID(), page_id: pageId, tag_id: tagId, review_token: row.review_token, hlc: generateHlc() } }
    catch { set({ tagSuggestionError: 'Check the device clock, then suggest tags again.' }); return }
    const frozen = request
    tagAttempts.set(key, frozen)
    tagReadGeneration++
    set(state => ({ tagSuggestionError: null, tagSuggestionNotice: null, tagSuggestionPending: { ...state.tagSuggestionPending, [tagId]: true }, tagSuggestionRetries: { ...state.tagSuggestionRetries, [tagId]: true } }))
    const entry = { generation: scope.generation, request: Promise.resolve() }
    entry.request = (async () => {
      try {
        await invoke('apply_suggested_tag', { vaultId, request: frozen })
        if (tagPending.get(key) === entry && tagAttempts.get(key) === frozen) tagAttempts.delete(key)
        if (!scope.current()) return
        set(state => ({ tagSuggestions: state.tagSuggestions.filter(item => item.tag_id !== tagId), tagSuggestionError: null, tagSuggestionNotice: 'Tag review saved on this device.' }))
        void useTagStore.getState().loadEntityTagsForEntity('page', pageId).catch(() => {
          if (scope.current()) set({ tagSuggestionNotice: 'Tag review saved on this device. Reopen Page settings to refresh applied tags.' })
        })
      } catch (error) {
        if (!scope.current()) return
        // This native rejection occurs before any write, after receipt lookup.
        // Unknown/transport failures must retain the original retry identity.
        if (error === 'The device clock or revision is invalid. Refresh and retry.') {
          if (tagPending.get(key) === entry && tagAttempts.get(key) === frozen) tagAttempts.delete(key)
          set(state => ({ tagSuggestions: state.tagSuggestions.filter(item => item.tag_id !== tagId), tagSuggestionStatus: 'error',
            tagSuggestionError: 'This review timestamp expired or the device clock changed. Check the clock and suggest tags again.' }))
        } else set({ tagSuggestionError: 'Tag review was not acknowledged. Retry Apply or suggest tags again; it may already be queued.' })
      } finally {
        if (tagPending.get(key) === entry) tagPending.delete(key)
        if (scope.current()) set(state => ({ tagSuggestionPending: Object.fromEntries(Object.entries(state.tagSuggestionPending).filter(([id]) => id !== tagId)) }))
      }
    })()
    tagPending.set(key, entry)
    return entry.request
  },

  dismissTagSuggestion: (tagId: string) => {
    if (!get().tagSuggestionRetries[tagId] && !get().tagSuggestionPending[tagId]) set(state => ({ tagSuggestions: state.tagSuggestions.filter(row => row.tag_id !== tagId), tagSuggestionNotice: 'Tag suggestion dismissed.' }))
  },

  initEventListeners: () => {
    // Ghost arc / link listeners (existing — keep unchanged)
    listenNative('synix://ghost-arcs-updated', () => {
      void get().loadGhostArcs()
    }).catch(() => undefined)
    listenNative('synix://ghost-links-updated', () => {
      const pageId = useWorkspaceStore.getState().activePageId
      if (pageId && !get().ghostLinksScanning) void get().loadGhostLinks(pageId)
    }).catch(() => undefined)

    // Voice transcription streaming events
    listenNative<{ text: string }>('voice-transcription-partial', (event) => {
      set({ partialTranscription: event.payload.text })
    }).catch(() => undefined)

    listenNative<{ text: string }>('voice-transcription-final', (event) => {
      set({
        partialTranscription: '',
        finalTranscription: event.payload.text,
        isTranscribing: false,
      })
    }).catch(() => undefined)

    // Agent responses are owned by sendMessage's backend request. Legacy native
    // events lack request/session identities and must not finalize that request.
  },
}))
