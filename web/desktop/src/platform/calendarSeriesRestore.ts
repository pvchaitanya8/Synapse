import type { CalendarEvent } from '../types/workspace'
import { BrowserRequestError, browserRequest, browserSessionGuard, currentBrowserSession } from './browserSession'
import { invalidateBrowserCalendar } from './browserRepository'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'

export type OccurrenceState = 'deleted_with_series' | 'previously_cancelled' | 'unknown' | 'active'
export type RestoreChoice = 'restore' | 'keep'
export interface SeriesRestoreReview {
  event: CalendarEvent
  occurrences: Array<{ event: CalendarEvent; state: OccurrenceState }>
  reminders_rearmed: false
}
export interface SeriesRestoreRequest {
  operation_id: string
  expected_revision: string
  occurrences: Array<{ event_id: string; expected_revision: string; action: RestoreChoice }>
}
interface RestoreAcknowledgment { operation_id: string; restored_events: CalendarEvent[]; reminders_rearmed: false }

export function calendarRestoreKey(userId: string, vaultId: string, eventId: string): string {
  return draftKey(userId, vaultId, 'calendar_event', eventId, 'calendar-series-restore')
}

function sessionFor(userId?: string) {
  const session = currentBrowserSession()
  if (!session || (userId && session.user.id !== userId)) throw new Error('Sign in with the account that owns this restore.')
  const guard = browserSessionGuard()
  const isCurrent = () => { try { guard(); return currentBrowserSession()?.user.id === session.user.id } catch { return false } }
  return { session, guard, isCurrent }
}

export async function readCalendarRestore(vaultId: string, eventId: string): Promise<RecoveryDraft | undefined> {
  const { session, guard } = sessionFor()
  const draft = await readDraft(calendarRestoreKey(session.user.id, vaultId, eventId))
  guard()
  if (draft && (draft.workflow !== 'calendar_series_restore' || draft.userId !== session.user.id || draft.vaultId !== vaultId || draft.entityId !== eventId)) {
    throw new Error('This recovery record cannot be restored here. Export it from Recovery drafts.')
  }
  return draft
}

export async function reviewCalendarSeries(vaultId: string, eventId: string): Promise<SeriesRestoreReview> {
  const { guard } = sessionFor()
  const review = await browserRequest<SeriesRestoreReview>(`/calendar-events/${encodeURIComponent(eventId)}/restore-review`)
  guard()
  if (review.event?.id !== eventId || review.event.vault_id !== vaultId || !review.event.is_deleted || !review.event.recurrence_rule
    || review.reminders_rearmed !== false || !Array.isArray(review.occurrences) || review.occurrences.length > 10000
    || new Set(review.occurrences.map(row => row.event?.id)).size !== review.occurrences.length
    || review.occurrences.some(row => !row.event?.id || row.event.vault_id !== vaultId || !row.event.hlc_timestamp
      || !['deleted_with_series', 'previously_cancelled', 'unknown', 'active'].includes(row.state))) {
    throw new Error('The saved series could not be verified. Retry the review; nothing was restored.')
  }
  return review
}

export function initialRestoreChoices(review: SeriesRestoreReview, previous: Record<string, RestoreChoice | ''> = {}): Record<string, RestoreChoice | ''> {
  return Object.fromEntries(review.occurrences.map(row => [row.event.id, previous[row.event.id]
    ?? (row.state === 'deleted_with_series' ? 'restore' : row.state === 'unknown' ? '' : 'keep')]))
}

export function restoreRequest(draft: RecoveryDraft): SeriesRestoreRequest {
  if (draft.workflow !== 'calendar_series_restore' || typeof draft.payload.body !== 'string') throw new Error('This restore record is incomplete. Export it instead of replaying it.')
  let parsed: unknown
  try { parsed = JSON.parse(draft.payload.body) } catch { throw new Error('This restore record is unreadable. Export it instead of replaying it.') }
  const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!record(parsed) || typeof parsed.operation_id !== 'string' || !parsed.operation_id || parsed.operation_id !== draft.operationId
    || typeof parsed.expected_revision !== 'string' || !parsed.expected_revision || parsed.expected_revision !== draft.baseRevision
    || !Array.isArray(parsed.occurrences) || parsed.occurrences.length > 10000
    || parsed.occurrences.some(row => !record(row) || typeof row.event_id !== 'string' || !row.event_id
      || typeof row.expected_revision !== 'string' || !row.expected_revision || (row.action !== 'restore' && row.action !== 'keep'))
    || new Set(parsed.occurrences.map(row => row.event_id)).size !== parsed.occurrences.length) {
    throw new Error('This restore record is incomplete. Export it instead of replaying it.')
  }
  return parsed as unknown as SeriesRestoreRequest
}

export async function stageCalendarRestore(review: SeriesRestoreReview, choices: Record<string, RestoreChoice | ''>, previous?: RecoveryDraft): Promise<RecoveryDraft> {
  const { session, guard, isCurrent } = sessionFor(previous?.userId)
  if (previous && previous.payload.outcome !== 'rejected') throw new Error('Retry the pending restore before changing its choices.')
  const request: SeriesRestoreRequest = {
    operation_id: crypto.randomUUID(), expected_revision: review.event.hlc_timestamp,
    occurrences: review.occurrences.map(row => {
      const action = choices[row.event.id]
      if (!action || (action === 'restore' && ['previously_cancelled', 'active'].includes(row.state))) {
        throw new Error('Choose a valid action for every occurrence before restoring.')
      }
      return { event_id: row.event.id, expected_revision: row.event.hlc_timestamp, action }
    }),
  }
  const draft: RecoveryDraft = {
    workflow: 'calendar_series_restore', schemaVersion: 2, generation: crypto.randomUUID(),
    key: calendarRestoreKey(session.user.id, review.event.vault_id, review.event.id),
    userId: session.user.id, vaultId: review.event.vault_id, entityType: 'calendar_event', entityId: review.event.id,
    title: review.event.title, baseline: { ...review }, baseRevision: request.expected_revision,
    operationId: request.operation_id, payload: { body: JSON.stringify(request), outcome: 'pending' }, savedAt: new Date().toISOString(),
  }
  await saveDraft(draft, previous?.generation ?? null, isCurrent)
  guard()
  return draft
}

export async function submitCalendarRestore(draft: RecoveryDraft): Promise<{ cleanupWarning: string | null }> {
  const { guard, isCurrent } = sessionFor(draft.userId)
  const request = restoreRequest(draft)
  if (draft.payload.outcome !== 'pending') throw new Error('Review the changed series before submitting another restore.')
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body) throw new Error('A newer restore draft exists. Reopen it before continuing.')
  if (current.payload.outcome !== 'pending') throw new Error('Review the changed series before submitting another restore.')
  let acknowledgment: RestoreAcknowledgment
  try {
    acknowledgment = await browserRequest<RestoreAcknowledgment>(`/calendar-events/${encodeURIComponent(draft.entityId)}/restore-series`, { method: 'POST', body: String(draft.payload.body) })
    guard()
  } catch (failure) {
    guard()
    if (failure instanceof BrowserRequestError && [409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, isCurrent)
    }
    throw failure
  }
  if (acknowledgment.operation_id !== request.operation_id || acknowledgment.reminders_rearmed !== false
    || !Array.isArray(acknowledgment.restored_events) || !acknowledgment.restored_events.some(row => row.id === draft.entityId)
    || acknowledgment.restored_events.some(row => row.vault_id !== draft.vaultId || row.is_deleted)) {
    throw new Error('The acknowledgment could not be verified. Retry this same restore to check its saved result.')
  }
  invalidateBrowserCalendar()
  let cleanupWarning: string | null = null
  try {
    guard()
    if (!await removeDraft(draft.key, draft.generation)) cleanupWarning = 'The restore was acknowledged, but a newer recovery draft remains. Reopen Recovery drafts.'
    guard()
  } catch {
    guard()
    cleanupWarning = 'The restore was acknowledged, but its recovery record could not be cleared. Retrying checks the same saved result.'
  }
  return { cleanupWarning }
}
