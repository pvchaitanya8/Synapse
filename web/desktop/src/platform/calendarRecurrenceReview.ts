import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { invalidateBrowserCalendar } from './browserRepository'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'

const workflow = 'calendar_recurrence_edit'
type RecurrenceChanges = Record<string, string | boolean | null | undefined>
type RecurrencePayload = { operation_id: string; expected_revision: string; expected_exception_digest: string; changes: RecurrenceChanges; delete?: true }
type RecurrenceReceipt = { event_id: string; revision: string }

export async function keepReviewedRecurrence(vaultId: string, eventId: string, revision: string,
  identities: string, changes: RecurrenceChanges, deleting = false): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  if (!lease?.isCurrent()) throw new Error('Open the original account before applying the recurring edit.')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identities))
  const input: RecurrencePayload = { operation_id: crypto.randomUUID(), expected_revision: revision,
    expected_exception_digest: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''), changes, ...(deleting ? { delete: true } : {}) }
  const draft: RecoveryDraft = { key: draftKey(lease.userId, vaultId, workflow, eventId), userId: lease.userId, vaultId,
    entityType: workflow, workflow, entityId: eventId, operationId: input.operation_id, baseRevision: revision,
    generation: crypto.randomUUID(), schemaVersion: 2, title: deleting ? 'Original recurrence deletion' : 'Original recurring schedule change',
    payload: { body: JSON.stringify(input) }, savedAt: new Date().toISOString() }
  if (await readDraft(draft.key)) throw new Error('Check the earlier recurring change in Recovery before starting a new one.')
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  if (!lease.isCurrent()) throw new Error('The recurring change is protected in Recovery.')
  return draft
}

export function reviewedRecurrenceValues(draft: RecoveryDraft): RecurrenceChanges | null {
  if (typeof draft.payload.body !== 'string') return null
  try {
    const parsed = JSON.parse(draft.payload.body) as RecurrencePayload
    if (parsed.operation_id !== draft.operationId || parsed.expected_revision !== draft.baseRevision
      || !parsed.changes || typeof parsed.changes !== 'object' || Array.isArray(parsed.changes)) return null
    return parsed.changes
  } catch { return null }
}

async function originalRecurrence(draft: RecoveryDraft, signal?: AbortSignal) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || lease.userId !== draft.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.schemaVersion !== 2 || !draft.operationId || !draft.generation
    || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId)) {
    throw new Error('Open the original protected recurring change.')
  }
  const saved = await readDraft(draft.key)
  guard(); signal?.throwIfAborted()
  const body = saved?.payload.body
  if (!saved || saved.generation !== draft.generation || saved.operationId !== draft.operationId
    || typeof body !== 'string' || body !== draft.payload.body || !reviewedRecurrenceValues(saved)) {
    throw new Error('The protected recurring change changed. Reopen Recovery.')
  }
  const path = `/vaults/${encodeURIComponent(draft.vaultId)}/calendar-events/${encodeURIComponent(draft.entityId)}/reviewed-recurrence`
  return { path, body, guard }
}

export async function verifyReviewedRecurrence(draft: RecoveryDraft, signal?: AbortSignal, checkOnly = false): Promise<RecurrenceReceipt> {
  const { path, body, guard } = await originalRecurrence(draft, signal)
  const receipt = await browserRequest<RecurrenceReceipt>(checkOnly ? path + '/receipt' : path, { method: 'POST', signal, body })
  guard(); signal?.throwIfAborted()
  if (typeof receipt.event_id !== 'string' || typeof receipt.revision !== 'string') {
    throw new Error('The recurring change acknowledgment is unavailable.')
  }
  invalidateBrowserCalendar()
  return receipt
}

export async function retireReviewedRecurrence(draft: RecoveryDraft, signal: AbortSignal): Promise<void> {
  const { path, body, guard } = await originalRecurrence(draft, signal)
  const result = await browserRequest<{ operation_id: string; retired: true }>(path + '/retire',
    { method: 'POST', body, signal, cache: 'no-store' })
  guard(); signal.throwIfAborted()
  if (result.operation_id !== draft.operationId || result.retired !== true) {
    throw new Error('The exact retirement could not be verified.')
  }
}

export function clearReviewedRecurrence(draft: RecoveryDraft) {
  return removeDraft(draft.key, draft.generation)
}
