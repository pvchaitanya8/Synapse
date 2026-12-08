import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import type { FocusClock, FocusMode } from '../utils/focusClock'

export type FocusCompletion = { operation_id: string; mode: FocusMode; planned_seconds: number; elapsed_seconds: number
  started_at: string; completed_at: string; quest_id: string | null }
export type FocusSummary = { completed_seconds: number; completed_sessions: number }
export type FocusHistoryItem = { id: string; mode: FocusMode; elapsed_seconds: number; started_at: string; completed_at: string
  revision: string; quest: { id: string; title: string; revision: string; accepts_effort?: boolean } | null
  linked_quest_unavailable: boolean; confirmed_effort_minutes?: number | null }
export type FocusHistoryPage = { items: FocusHistoryItem[]; next_cursor: string | null }
export type FocusRepairPreview = { original_operation_id: string; replacement_id: string; mode: FocusMode; elapsed_seconds: number }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]+$/
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
const positiveSeconds = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 60 && value <= 10800 && value % 60 === 0
const endpoint = (vault: string) => `/vaults/${encodeURIComponent(vault)}/focus-sessions`
export const FOCUS_HISTORY_CHANGED = 'synapse-focus-history-changed'

export function focusCompletion(clock: FocusClock, questId: string | null): FocusCompletion {
  if (clock.state !== 'complete' || clock.elapsedMs !== clock.durationSeconds * 1000
    || clock.completedAt === null || !Number.isFinite(clock.completedAt)
    || clock.completedAt - clock.startedAt < clock.elapsedMs) throw new Error('Finish the timer before recording history.')
  return { operation_id: crypto.randomUUID(), mode: clock.mode, planned_seconds: clock.durationSeconds,
    elapsed_seconds: clock.durationSeconds, started_at: new Date(clock.startedAt).toISOString(),
    completed_at: new Date(clock.completedAt).toISOString(), quest_id: questId }
}

export function readFocusCompletion(draft: RecoveryDraft): FocusCompletion {
  const fail = () => new Error('This original Focus record cannot be verified. Export it before discarding it.')
  if (draft.workflow !== 'focus_session' || draft.schemaVersion !== 2 || !draft.generation || draft.entityType !== 'focus_session'
    || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId) || typeof draft.payload.body !== 'string') throw fail()
  let body: unknown
  try { body = JSON.parse(draft.payload.body) } catch { throw fail() }
  if (!record(body) || Object.keys(body).sort().join() !== 'completed_at,elapsed_seconds,mode,operation_id,planned_seconds,quest_id,started_at'
    || body.operation_id !== draft.entityId || body.operation_id !== draft.operationId
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'focus_session', draft.entityId, 'complete')
    || !['work', 'break'].includes(String(body.mode)) || !positiveSeconds(body.planned_seconds)
    || body.elapsed_seconds !== body.planned_seconds || !date(body.started_at) || !date(body.completed_at)
    || (body.quest_id !== null && (typeof body.quest_id !== 'string' || !uuid.test(body.quest_id)))) throw fail()
  return body as FocusCompletion
}

export async function stageFocusCompletion(vaultId: string, body: FocusCompletion): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || !lease.isCurrent()) throw new Error('Unlock protected browser drafts before saving Focus history.')
  const draft: RecoveryDraft = { key: draftKey(lease.userId, vaultId, 'focus_session', body.operation_id, 'complete'),
    userId: lease.userId, vaultId, entityId: body.operation_id, entityType: 'focus_session', workflow: 'focus_session',
    schemaVersion: 2, generation: crypto.randomUUID(), operationId: body.operation_id, baseRevision: null,
    title: `${body.mode === 'work' ? 'Focus' : 'Break'} · ${body.elapsed_seconds / 60} minutes`,
    payload: { body: JSON.stringify(body) }, savedAt: new Date().toISOString() }
  readFocusCompletion(draft)
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  guard()
  return draft
}

async function currentFocusDraft(draft: RecoveryDraft) {
  const body = readFocusCompletion(draft), lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || !lease.isCurrent()) throw new Error('Open the account that owns this Focus record.')
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body) throw new Error('This Focus record changed. Reopen Recovery drafts.')
  return { body, current, lease, guard }
}

async function finishFocusDraft(draft: RecoveryDraft, guard: () => void): Promise<{ cleanupWarning: string | null }> {
  window.dispatchEvent(new Event(FOCUS_HISTORY_CHANGED))
  try {
    const removed = await removeDraft(draft.key, draft.generation)
    guard()
    return { cleanupWarning: removed ? null : 'Focus history saved, but a newer Recovery record remains.' }
  } catch { guard(); return { cleanupWarning: 'Focus history saved, but its Recovery record could not be cleared. Retry uses the original operation.' } }
}

function assertReceipt(receipt: unknown, body: FocusCompletion, expectedId: string) {
  if (!record(receipt) || receipt.operation_id !== expectedId || receipt.session_id !== expectedId
    || receipt.mode !== body.mode || receipt.elapsed_seconds !== body.elapsed_seconds
    || typeof receipt.revision !== 'string' || !hlc.test(receipt.revision)) {
    throw new Error('The history acknowledgment could not be verified. Keep its original record for retry.')
  }
}

export async function submitFocusCompletion(draft: RecoveryDraft): Promise<{ cleanupWarning: string | null }> {
  const { body, current, guard } = await currentFocusDraft(draft)
  if (current.payload.repair !== undefined) throw new Error('Check the retained Focus replacement instead.')
  const receipt = await browserRequest<unknown>(endpoint(draft.vaultId), { method: 'POST', body: current.payload.body as string })
  guard()
  assertReceipt(receipt, body, body.operation_id)
  return finishFocusDraft(draft, guard)
}

function readRepairReview(value: unknown, original: FocusCompletion): FocusRepairPreview {
  if (!record(value) || value.original_operation_id !== original.operation_id || typeof value.replacement_id !== 'string'
    || !uuid.test(value.replacement_id) || value.replacement_id === original.operation_id
    || value.mode !== original.mode || value.elapsed_seconds !== original.elapsed_seconds || original.quest_id === null) {
    throw new Error('The unlinked replacement could not be verified.')
  }
  return value as FocusRepairPreview
}

export function retainedFocusRepair(draft: RecoveryDraft): FocusRepairPreview | null {
  return draft.payload.repair === undefined ? null : readRepairReview(draft.payload.repair, readFocusCompletion(draft))
}

export async function previewFocusRepair(draft: RecoveryDraft): Promise<FocusRepairPreview> {
  const { body, current, guard } = await currentFocusDraft(draft)
  if (current.payload.repair !== undefined) throw new Error('The replacement is already retained for retry.')
  const result = await browserRequest<unknown>(endpoint(draft.vaultId) + '/repair-preview', {
    method: 'POST', body: draft.payload.body as string,
  })
  guard()
  return readRepairReview(result, body)
}

export async function keepFocusRepair(draft: RecoveryDraft, review: FocusRepairPreview): Promise<RecoveryDraft> {
  const { body, current, lease, guard } = await currentFocusDraft(draft)
  if (current.payload.repair !== undefined) throw new Error('The replacement is already retained for retry.')
  const repaired: RecoveryDraft = {
    ...current, generation: crypto.randomUUID(), savedAt: new Date().toISOString(),
    payload: { ...current.payload, repair: readRepairReview(review, body) },
  }
  await saveDraft(repaired, current.generation, lease.isCurrent, lease.writer)
  guard()
  return repaired
}

export async function submitFocusRepair(draft: RecoveryDraft): Promise<{ cleanupWarning: string | null }> {
  const { body, current, guard } = await currentFocusDraft(draft)
  const review = retainedFocusRepair(current)
  if (!review) throw new Error('Confirm and keep the replacement before saving.')
  const request = { original: body, replacement_id: review.replacement_id }
  const receipt = await browserRequest<unknown>(endpoint(draft.vaultId) + '/repair', {
    method: 'POST', body: JSON.stringify(request),
  })
  guard()
  if (!record(receipt) || receipt.original_operation_id !== body.operation_id) {
    throw new Error('The replacement acknowledgment could not be verified. Check its retained request.')
  }
  assertReceipt(receipt, body, review.replacement_id)
  return finishFocusDraft(draft, guard)
}

function params(start: string, end: string, cursor?: string): string {
  return new URLSearchParams({ start, end, ...(cursor ? { cursor } : {}) }).toString()
}

export async function loadFocusSummary(vault: string, start: string, end: string, signal?: AbortSignal): Promise<FocusSummary> {
  const value = await browserRequest<unknown>(`/vaults/${encodeURIComponent(vault)}/focus-summary?${params(start, end)}`, { signal })
  if (!record(value) || !Number.isSafeInteger(value.completed_seconds) || Number(value.completed_seconds) < 0
    || !Number.isSafeInteger(value.completed_sessions) || Number(value.completed_sessions) < 0) throw new Error('Focus time is unavailable. Refresh completed history.')
  return { completed_seconds: Number(value.completed_seconds), completed_sessions: Number(value.completed_sessions) }
}

export async function loadFocusHistory(vault: string, start: string, end: string, cursor?: string, signal?: AbortSignal): Promise<FocusHistoryPage> {
  const value = await browserRequest<unknown>(`${endpoint(vault)}?${params(start, end, cursor)}`, { signal })
  if (!record(value) || !Array.isArray(value.items) || value.items.length > 100
    || (value.next_cursor !== null && (typeof value.next_cursor !== 'string' || value.next_cursor.length > 600))) throw new Error('Completed history is unavailable.')
  for (const item of value.items) {
    if (!record(item) || typeof item.id !== 'string' || !uuid.test(item.id) || !['work', 'break'].includes(String(item.mode))
      || !positiveSeconds(item.elapsed_seconds) || !date(item.started_at) || !date(item.completed_at)
      || typeof item.revision !== 'string' || !hlc.test(item.revision) || typeof item.linked_quest_unavailable !== 'boolean'
      || (item.confirmed_effort_minutes != null && (!Number.isSafeInteger(item.confirmed_effort_minutes)
        || Number(item.confirmed_effort_minutes) < 1 || Number(item.confirmed_effort_minutes) * 60 > item.elapsed_seconds))
      || (item.quest !== null && (!record(item.quest) || typeof item.quest.id !== 'string' || !uuid.test(item.quest.id)
        || typeof item.quest.title !== 'string' || typeof item.quest.revision !== 'string' || !hlc.test(item.quest.revision)
        || (item.quest.accepts_effort !== undefined && typeof item.quest.accepts_effort !== 'boolean')))) throw new Error('A completed history record could not be verified.')
  }
  return value as FocusHistoryPage
}
