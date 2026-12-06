import { API_TIMEOUT_MS } from './requestDeadline'
import { browserEntityVersion, watchBrowserEntityChanges } from './browserEntityChanges'
import { createBrowserChangeFence } from './browserChangeFence'
import { browserDraftLease, browserRequest, browserSessionGuard, type BrowserDraftLease } from './browserSession'
import type { QuestFields } from './synixQuestReview'
import type { ScheduleFields } from './synixScheduleReview'
import type { MemoAnswer } from './smartMemo'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, handoffDraft, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'

export type SynixCategory = 'page' | 'collection_record' | 'calendar' | 'smart_memo'
export type SourceGrant = { category: SynixCategory; enabled: boolean; revision: number }
export type SimulatedConsent = {
  enabled: boolean
  revision: number
  request_limit: number
  requests_used: number
  max_output_tokens: number
}
export type SynixScope = { grants: SourceGrant[]; consent: SimulatedConsent | null }
export type SynixMode = { minimal: boolean; generation: number }
export type EligibleSynixSource = { id: string; title: string; kind: 'page' | 'collection_record' }
export type EligibleSynixSources = { matches: EligibleSynixSource[]; selected: EligibleSynixSource[]; partial: boolean }
export type ConnectedQuestion = {
  operation_id: string
  mode_generation: number
  prompt: string
  source_ids: string[]
  intent?: 'research' | 'quest_preview' | 'schedule_preview' | 'smart_memo'
  calendar_window?: SynixCalendarWindow
  calendar_revision?: string
}
type SourceEvidence = { kind: 'page' | 'collection_record'; id: string; title: string; page_revision: string; block_id: string | null;
  block_revision: string | null; excerpt: string; collection_id: string | null; record_revision: number | null }
export type QuestProposal = { number: number; label: string; rationale: string; fields: QuestFields; source: SourceEvidence;
  decision?: 'approve' | 'dismiss' | null }
export type ScheduleProposal = { number: number; label: string; rationale: string; fields: ScheduleFields }
export type ConnectedAnswer = { operation_id: string; provider: 'openai'; route: 'simulation'; answer: string;
  citations: { number: number; evidence: SourceEvidence }[]; proposals?: QuestProposal[];
  source_tool?: { tool: 'read_selected_sources'; transport: 'mcp_in_process' | 'mcp_streamable_http_asgi'; protocol: '2026-07-28';
    source_count: number; elapsed_ms: number } | null;
  calendar_tool?: { tool: 'read_eligible_calendar'; transport: 'mcp_streamable_http_asgi'; protocol: '2026-07-28';
    occurrence_count: number; elapsed_ms: number } | null;
  schedule_proposals?: ScheduleProposal[]; calendar_evidence?: { number: number; event: SynixCalendarOccurrence }[];
  eligible_coverage?: SynixCalendarPreview['coverage']; expires_at?: string } & Partial<Pick<MemoAnswer, 'memo_source' | 'memo_proposals'>>
export type ConnectedHistoryItem = { operation_id: string; created_at: string }
export type ConnectedHistoryPage = { items: ConnectedHistoryItem[]; next_after: string | null }
export type SynixQuestionOutcome = 'unrecorded' | 'pending' | 'complete' | 'cancelled' | 'failed'
export type ConnectedOperationState = { operation_id: string; status: SynixQuestionOutcome; previous_session?: boolean;
  provider_progress?: 'accepted' | 'generating' }

const vaultPath = (vault: string) => `/vaults/${encodeURIComponent(vault)}/synix`

export type SynixCalendarWindow = { start_time: string; end_time: string; timezone: string }
type SynixCalendarOccurrence = { event_id: string; root_event_id: string; title: string; start_time: string; end_time: string;
  original_start: string; is_all_day: boolean; revision: string; root_revision: string }
export type SynixCalendarPreview = {
  window: SynixCalendarWindow
  coverage: 'complete_for_eligible_calendar' | 'limited'
  snapshot_revision: string
  occurrences: SynixCalendarOccurrence[]
}
export function previewSynixCalendar(vault: string, window: SynixCalendarWindow,
  generation: number, signal: AbortSignal) {
  return browserRequest<SynixCalendarPreview>(vaultPath(vault) + '/calendar-preview', {
    method: 'POST', signal, body: JSON.stringify({ window, mode_generation: generation }),
  })
}

export async function loadConfirmedSynixActions(vault: string, start: string, end: string, signal: AbortSignal) {
  const search = new URLSearchParams({ start, end })
  const result = await browserRequest<{ approved_quests: number; approved_time_blocks: number }>(
    vaultPath(vault) + '/confirmed-actions?' + search, { signal, cache: 'no-store' },
  )
  const valid = (count: number) => Number.isSafeInteger(count) && count >= 0
  const total = result.approved_quests + result.approved_time_blocks
  if (!valid(result.approved_quests) || !valid(result.approved_time_blocks) || !valid(total)) {
    throw new Error('Synix actions are unavailable.')
  }
  return total
}

export function readConnectedSources(vault: string, generation: number, query: string,
  selected: string[], signal: AbortSignal) {
  const search = new URLSearchParams({ mode_generation: String(generation), query })
  for (const id of selected) search.append('selected', id)
  return browserRequest<EligibleSynixSources>(vaultPath(vault) + '/connected-sources?' + search, { signal, cache: 'no-store' })
}

export function readConnectedProvider(vault: string, signal: AbortSignal) {
  return browserRequest<{ available: boolean; provider: 'openai'; route: 'simulation' }>(
    vaultPath(vault) + '/connected-provider', { signal, cache: 'no-store' },
  )
}

export function readConnectedHistory(vault: string, after: string | null, signal: AbortSignal) {
  const path = vaultPath(vault) + '/connected-history' + (after ? '?after=' + encodeURIComponent(after) : '')
  return browserRequest<ConnectedHistoryPage>(path, { signal, cache: 'no-store' })
}

export function readConnectedHistoryAnswer(vault: string, operation: string, signal: AbortSignal) {
  return browserRequest<ConnectedAnswer>(vaultPath(vault) + '/connected-history/' + encodeURIComponent(operation),
    { signal, cache: 'no-store' })
}

export function readSynixScope(vault: string, signal: AbortSignal) {
  return browserRequest<SynixScope>(vaultPath(vault) + '/scope', { signal, cache: 'no-store' })
}

export function readSynixMode(signal: AbortSignal) {
  return browserRequest<SynixMode>('/synix/web/mode', { signal, cache: 'no-store' })
}

const synixAccessFence = createBrowserChangeFence('synapse-synix-authority')

export function currentSynixEvidenceVersion(): string | null {
  const authority = synixAccessFence.version(), source = browserEntityVersion()
  return authority === null || source === null ? null : authority + '/' + source
}

export function watchSynixEvidenceChanges(retire: () => void): () => void {
  const stopAccess = synixAccessFence.watch(retire)
  const stopSource = watchBrowserEntityChanges(retire)
  return () => { stopAccess(); stopSource() }
}

async function changeSynixAccess<T>(request: () => Promise<T>): Promise<T> {
  const settle = synixAccessFence.beginWrite(API_TIMEOUT_MS)
  try { return await request() } finally { settle() }
}

export function setSynixMode(confirmed: SynixMode, minimal: boolean, signal: AbortSignal) {
  return changeSynixAccess(() => browserRequest<SynixMode>('/synix/web/mode', {
    method: 'PUT', signal, body: JSON.stringify({ minimal, generation: confirmed.generation }),
  }))
}

export function changeSynixGrant(vault: string, category: SynixCategory, confirmed: SourceGrant | null, signal: AbortSignal) {
  return changeSynixAccess(() => browserRequest<SourceGrant>(`${vaultPath(vault)}/source-grants/${category}`, {
    method: 'PUT', signal, body: JSON.stringify({ enabled: !confirmed?.enabled, expected_revision: confirmed?.revision ?? null }),
  }))
}

export function changeSynixConsent(vault: string, confirmed: SimulatedConsent | null, limits: {
  requests: number; outputTokens: number
}, signal: AbortSignal) {
  return changeSynixAccess(() => browserRequest<SimulatedConsent>(vaultPath(vault) + '/provider-consent', {
    method: 'PUT', signal, body: JSON.stringify({
      disclosure: 'openai-responses-local-simulation-v1',
      enabled: !confirmed?.enabled,
      expected_revision: confirmed?.revision ?? null,
      request_limit: limits.requests,
      max_output_tokens: limits.outputTokens,
    }),
  }))
}

const operationKind = 'synix_connected_turn'
const formKind = 'synix_connected_form'
export type ConnectedForm = Pick<ConnectedQuestion, 'prompt' | 'source_ids' | 'intent' | 'calendar_window' | 'calendar_revision'>

export function readConnectedForm(draft: RecoveryDraft): ConnectedForm {
  const { prompt, ids, window, revision } = draft.payload
  const intent = draft.payload.intent ?? 'research'
  if (draft.workflow !== formKind || draft.entityType !== formKind || draft.schemaVersion !== 2
    || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000
    || !Array.isArray(ids) || ids.length > 8 || !ids.every(id => typeof id === 'string')
    || new Set(ids).size !== ids.length || !['research', 'quest_preview', 'schedule_preview', 'smart_memo'].includes(String(intent))) {
    throw new Error('The protected question could not be opened.')
  }
  if (intent !== 'research' && intent !== 'quest_preview' && intent !== 'schedule_preview' && intent !== 'smart_memo') {
    throw new Error('The original request type is unavailable.')
  }
  if (intent !== 'schedule_preview' || window === undefined && revision === undefined) return { prompt, source_ids: ids, intent }
  if (!window || typeof window !== 'object' || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)
    || !('start_time' in window) || typeof window.start_time !== 'string'
    || !('end_time' in window) || typeof window.end_time !== 'string'
    || !('timezone' in window) || typeof window.timezone !== 'string') {
    throw new Error('The original Calendar window is unavailable.')
  }
  return { prompt, source_ids: [], intent, calendar_revision: revision,
    calendar_window: { start_time: window.start_time, end_time: window.end_time, timezone: window.timezone } }
}

export async function inspectConnectedForm(draft: RecoveryDraft): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || !draft.editorId || !draft.generation
    || draft.key !== draftKey(lease.userId, draft.vaultId, formKind, draft.entityId, draft.editorId)) {
    throw new Error('Open the original account and protected question.')
  }
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation) throw new Error('The question changed. Reopen Recovery.')
  readConnectedForm(stored)
  return stored
}

export function connectedFormCheckpoint(lease: BrowserDraftLease, vault: string, editor: string, previous: RecoveryDraft | null = null) {
  return new DraftCheckpoint<ConnectedForm>(lease, previous, async (values, retained, current) => {
    const draft: RecoveryDraft = {
      key: draftKey(lease.userId, vault, formKind, editor, editor),
      userId: lease.userId, vaultId: vault, entityType: formKind, entityId: editor, editorId: editor,
      workflow: formKind, baseRevision: null, generation: crypto.randomUUID(), schemaVersion: 2,
      title: 'Unsent Synix question', payload: {
        prompt: values.prompt, ids: [...values.source_ids], intent: values.intent ?? 'research',
        ...(values.calendar_window ? { window: structuredClone(values.calendar_window), revision: values.calendar_revision } : {}),
      },
      savedAt: new Date().toISOString(),
    }
    await saveDraft(draft, retained?.generation ?? null, current, lease.writer)
    return draft
  })
}

export async function stageConnectedQuestion(vault: string, question: ConnectedQuestion, source: RecoveryDraft) {
  const lease = browserDraftLease()
  if (!lease?.isCurrent() || source.userId !== lease.userId || source.vaultId !== vault || source.workflow !== formKind
    || source.entityType !== formKind || !source.generation || !source.editorId
    || source.key !== draftKey(lease.userId, vault, formKind, source.entityId, source.editorId)
    || source.payload.prompt !== question.prompt || (source.payload.intent ?? 'research') !== (question.intent ?? 'research')
    || source.payload.revision !== question.calendar_revision
    || JSON.stringify(source.payload.window) !== JSON.stringify(question.calendar_window)
    || JSON.stringify(source.payload.ids) !== JSON.stringify(question.source_ids)) {
    throw new Error('Keep the exact protected Synix question before sending.')
  }
  const original: RecoveryDraft = {
    key: draftKey(lease.userId, vault, operationKind, question.operation_id),
    userId: lease.userId, vaultId: vault, entityType: operationKind, entityId: question.operation_id,
    workflow: operationKind, operationId: question.operation_id, baseRevision: null,
    generation: crypto.randomUUID(), schemaVersion: 2, title: 'Original Synix question',
    payload: { body: JSON.stringify(question) }, savedAt: new Date().toISOString(),
  }
  await handoffDraft(source, original, lease.isCurrent)
  if (!lease.isCurrent()) throw new Error('The browser session changed. The original question stays in Recovery.')
  return original
}

async function requireOriginal(draft: RecoveryDraft) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || lease.userId !== draft.userId || draft.workflow !== operationKind
      || draft.entityType !== operationKind || draft.key !== draftKey(draft.userId, draft.vaultId, operationKind, draft.entityId)
      || draft.operationId !== draft.entityId || draft.schemaVersion !== 2 || !draft.generation) {
    throw new Error('Open the original protected Synix question.')
  }
  const saved = await readDraft(draft.key)
  guard()
  if (!saved || saved.generation !== draft.generation || typeof saved.payload.body !== 'string'
    || saved.payload.body !== draft.payload.body) throw new Error('The original question changed. Reopen Recovery.')
  return { saved, body: saved.payload.body, guard }
}

export async function sendConnectedQuestion(draft: RecoveryDraft, signal: AbortSignal, recover = false): Promise<ConnectedAnswer> {
  const { saved, body, guard } = await requireOriginal(draft)
  const base = vaultPath(saved.vaultId) + '/connected-turns'
  const path = recover ? `${base}/${encodeURIComponent(saved.entityId)}/recover` : base
  const response = await browserRequest<ConnectedAnswer>(path, { method: 'POST', body, signal })
  guard()
  if (response.operation_id !== draft.entityId || response.route !== 'simulation' || response.provider !== 'openai') {
    throw new Error('The original Synix acknowledgment could not be verified.')
  }
  return response
}

export function originalConnectedQuestion(draft: RecoveryDraft): ConnectedQuestion {
  if (draft.workflow !== operationKind || typeof draft.payload.body !== 'string') {
    throw new Error('Open the original protected Synix question.')
  }
  const question = JSON.parse(draft.payload.body) as ConnectedQuestion
  if (question.operation_id !== draft.entityId) throw new Error('This question does not match its original operation.')
  return question
}

export async function revalidateConnectedAnswer(vaultId: string, original: ConnectedQuestion, signal: AbortSignal) {
  const response = await browserRequest<ConnectedAnswer>(
    `${vaultPath(vaultId)}/connected-turns/${encodeURIComponent(original.operation_id)}/recover`,
    { method: 'POST', body: JSON.stringify(original), signal, cache: 'no-store' },
  )
  if (response.operation_id !== original.operation_id || response.route !== 'simulation' || response.provider !== 'openai') {
    throw new Error('The original Synix answer could not be verified.')
  }
  return response
}

export async function checkConnectedQuestion(draft: RecoveryDraft, cancel: boolean, signal: AbortSignal): Promise<ConnectedOperationState> {
  const { saved, guard } = await requireOriginal(draft)
  const path = `${vaultPath(saved.vaultId)}/connected-turns/${encodeURIComponent(saved.entityId)}`
  const response = await browserRequest<ConnectedOperationState>(cancel ? path + '/cancel' : path + '/status',
    { method: 'POST', body: cancel ? undefined : JSON.stringify(originalConnectedQuestion(saved)), signal, cache: 'no-store' })
  guard()
  if (response.operation_id !== draft.entityId) throw new Error('The original Synix acknowledgment could not be verified.')
  return response
}

export async function clearAcknowledgedSynixQuestion(draft: RecoveryDraft): Promise<boolean> {
  const { saved } = await requireOriginal(draft)
  return removeDraft(saved.key, saved.generation)
}
