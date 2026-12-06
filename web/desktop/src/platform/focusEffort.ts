import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { FOCUS_HISTORY_CHANGED, type FocusHistoryItem } from './focusHistory'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const revision = /^\d{13}:\d{6}:[^:\s]+$/
const digest = /^[0-9a-f]{64}$/
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

type Selection = { operation_id: string; quest_id: string; focus_revision: string; quest_revision: string; minutes: number }
type Confirmation = Selection & { preview_digest: string }
export type FocusEffortReview = { focusId: string; questTitle: string; maximumMinutes: number; selection: Confirmation }

const path = (vault: string, focus: string) =>
  '/vaults/' + encodeURIComponent(vault) + '/focus-sessions/' + encodeURIComponent(focus) + '/quest-effort/'
const storageKey = (user: string, vault: string, focus: string) => draftKey(user, vault, 'focus_effort', focus, 'confirm')

export async function previewFocusEffort(vault: string, item: FocusHistoryItem, minutes: number, signal: AbortSignal): Promise<FocusEffortReview> {
  if (!item.quest || !item.quest.accepts_effort || item.mode !== 'work' || item.confirmed_effort_minutes != null
    || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > item.elapsed_seconds / 60) {
    throw new Error('Choose completed minutes for the saved linked Quest.')
  }
  const body: Selection = { operation_id: crypto.randomUUID(), quest_id: item.quest.id,
    quest_revision: item.quest.revision, focus_revision: item.revision, minutes }
  const response = await browserRequest<unknown>(path(vault, item.id) + 'preview', {
    method: 'POST', signal, body: JSON.stringify(body),
  })
  if (!object(response) || response.operation_id !== body.operation_id || response.quest_id !== body.quest_id
    || response.focus_session_id !== item.id || response.minutes !== minutes || typeof response.quest_title !== 'string'
    || response.maximum_minutes !== item.elapsed_seconds / 60 || typeof response.preview_digest !== 'string'
    || !digest.test(response.preview_digest)) throw new Error('The Focus effort preview could not be verified.')
  return { focusId: item.id, questTitle: response.quest_title, maximumMinutes: response.maximum_minutes,
    selection: { ...body, preview_digest: response.preview_digest } }
}

export function readFocusEffort(draft: RecoveryDraft): Confirmation {
  const error = () => new Error('The original Focus effort request could not be verified.')
  if (draft.workflow !== 'focus_effort' || draft.entityType !== 'focus_effort' || draft.schemaVersion !== 2
    || !draft.generation || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.key !== storageKey(draft.userId, draft.vaultId, draft.entityId) || typeof draft.payload.body !== 'string') throw error()
  let data: unknown
  try { data = JSON.parse(draft.payload.body) } catch { throw error() }
  if (!object(data) || Object.keys(data).sort().join(',') !== 'focus_revision,minutes,operation_id,preview_digest,quest_id,quest_revision'
    || typeof data.operation_id !== 'string' || !uuid.test(data.operation_id) || data.operation_id !== draft.operationId
    || typeof data.quest_id !== 'string' || !uuid.test(data.quest_id)
    || typeof data.focus_revision !== 'string' || !revision.test(data.focus_revision)
    || typeof data.quest_revision !== 'string' || !revision.test(data.quest_revision) || data.quest_revision !== draft.baseRevision
    || typeof data.preview_digest !== 'string' || !digest.test(data.preview_digest)
    || typeof data.minutes !== 'number' || !Number.isSafeInteger(data.minutes) || data.minutes < 1 || data.minutes > 180) throw error()
  return data as Confirmation
}

export async function stageFocusEffort(vault: string, review: FocusEffortReview): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || !lease.isCurrent()) throw new Error('Unlock protected browser drafts before confirming effort.')
  const key = storageKey(lease.userId, vault, review.focusId)
  if (await readDraft(key)) throw new Error('An earlier effort request is in Recovery drafts. Check it before saving a new one.')
  guard()
  const draft: RecoveryDraft = { key, userId: lease.userId, vaultId: vault, entityId: review.focusId,
    workflow: 'focus_effort', entityType: 'focus_effort', schemaVersion: 2, generation: crypto.randomUUID(),
    operationId: review.selection.operation_id, baseRevision: review.selection.quest_revision,
    title: review.questTitle, payload: { body: JSON.stringify(review.selection) }, savedAt: new Date().toISOString() }
  readFocusEffort(draft)
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  guard()
  return draft
}

export async function submitFocusEffort(draft: RecoveryDraft): Promise<string | null> {
  const body = readFocusEffort(draft), lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || !lease.isCurrent()) throw new Error('Open the account that owns this effort request.')
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body) {
    throw new Error('The original effort request changed. Open Recovery drafts again.')
  }
  const receipt = await browserRequest<unknown>(path(draft.vaultId, draft.entityId) + 'confirm', {
    method: 'POST', body: current.payload.body as string,
  })
  guard()
  if (!object(receipt) || receipt.operation_id !== body.operation_id || receipt.quest_id !== body.quest_id
    || receipt.focus_session_id !== draft.entityId || receipt.minutes !== body.minutes) {
    throw new Error('The effort acknowledgment could not be verified. Check the original request.')
  }
  window.dispatchEvent(new Event(FOCUS_HISTORY_CHANGED))
  try {
    const removed = await removeDraft(draft.key, draft.generation)
    guard()
    return removed ? null : 'Effort saved. A newer Recovery record remains.'
  } catch {
    guard()
    return 'Effort saved. Check its original record if Recovery could not clear it.'
  }
}
