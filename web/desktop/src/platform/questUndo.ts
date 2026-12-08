import type { Quest } from '../types/workspace'
import { browserDraftLease, browserRequest, browserSessionGuard, BrowserRequestError } from './browserSession'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { invalidateBrowserEntities } from './browserRepository'

export type UndoReview = { state: 'unavailable'; reason: string } | {
  state: 'available'; transition_id: string; quest_id: string; revision: string
  restore_status: 'backlog' | 'todo' | 'in_progress'; reward: { version: 1; award: string }
  successor: { id: string; title: string; revision: string; changed: boolean; is_deleted: boolean } | null
  successor_missing: boolean; reminder_notice: string
}
export type UndoBody = { operation_id: string; transition_id: string; expected_revision: string
  successor_revision: string | null; successor_action: 'remove_unchanged' | 'keep' }
type UndoReceipt = { operation_id: string; transition_id: string; quest_id: string; revision: string; reversed_xp: string; removed_successor_id: string | null }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]+$/
const decimal = /^\d{1,32}(?:\.\d{1,6})?$/
const exactAmount = (value: string) => { const [whole, fraction = ''] = value.split('.'); return BigInt(whole + fraction.padEnd(6, '0')) }
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const key = (user: string, vault: string, quest: string) => draftKey(user, vault, 'quest', quest, 'completion-undo')
const endpoint = (id: string) => `/quests/${encodeURIComponent(id)}/completion-undo`

export function readQuestUndo(draft: RecoveryDraft): UndoBody {
  const invalid = () => new Error('This original undo cannot be verified. Export it before discarding it.')
  if (draft.workflow !== 'quest_undo' || draft.schemaVersion !== 2 || !draft.generation || draft.entityType !== 'quest'
    || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId) || !draft.operationId || !uuid.test(draft.operationId)
    || draft.key !== key(draft.userId, draft.vaultId, draft.entityId) || typeof draft.payload.body !== 'string'
    || !draft.baseline || typeof draft.baseline.award !== 'string' || !decimal.test(draft.baseline.award)
    || !(draft.baseline.successor_id === null || typeof draft.baseline.successor_id === 'string' && uuid.test(draft.baseline.successor_id))
    || !['pending', 'rejected'].includes(String(draft.payload.outcome))) throw invalid()
  let value: unknown
  try { value = JSON.parse(draft.payload.body) } catch { throw invalid() }
  if (!record(value) || Object.keys(value).sort().join(',') !== 'expected_revision,operation_id,successor_action,successor_revision,transition_id'
    || value.operation_id !== draft.operationId || typeof value.transition_id !== 'string' || !uuid.test(value.transition_id)
    || typeof value.expected_revision !== 'string' || !hlc.test(value.expected_revision) || draft.baseRevision !== value.expected_revision
    || !(value.successor_revision === null || typeof value.successor_revision === 'string' && hlc.test(value.successor_revision))
    || !['remove_unchanged', 'keep'].includes(String(value.successor_action))) throw invalid()
  return value as UndoBody
}

export async function loadQuestUndo(id: string): Promise<UndoReview> {
  if (!uuid.test(id)) throw new Error('This task identity is unavailable.')
  const guard = browserSessionGuard()
  const value = await browserRequest<unknown>(`${endpoint(id)}/review`)
  guard()
  if (record(value) && value.state === 'unavailable' && typeof value.reason === 'string' && value.reason.length <= 500) return value as UndoReview
  if (!record(value) || value.state !== 'available' || value.quest_id !== id || typeof value.transition_id !== 'string' || !uuid.test(value.transition_id)
    || typeof value.revision !== 'string' || !hlc.test(value.revision) || !['backlog', 'todo', 'in_progress'].includes(String(value.restore_status))
    || !record(value.reward) || value.reward.version !== 1 || typeof value.reward.award !== 'string' || !decimal.test(value.reward.award)
    || typeof value.successor_missing !== 'boolean' || typeof value.reminder_notice !== 'string') throw new Error('The completion review could not be verified.')
  const next = value.successor
  if (next !== null && (!record(next) || typeof next.id !== 'string' || !uuid.test(next.id) || typeof next.title !== 'string'
    || typeof next.revision !== 'string' || !hlc.test(next.revision) || typeof next.changed !== 'boolean' || typeof next.is_deleted !== 'boolean')) {
    throw new Error('The next occurrence could not be verified.')
  }
  return value as UndoReview
}

export async function retainedQuestUndo(quest: Pick<Quest, 'id' | 'vault_id'>): Promise<RecoveryDraft | undefined> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease) throw new Error('Unlock protected browser drafts before undoing completion.')
  const draft = await readDraft(key(lease.userId, quest.vault_id, quest.id))
  guard()
  if (draft) readQuestUndo(draft)
  return draft
}

export async function stageQuestUndo(quest: Pick<Quest, 'id' | 'vault_id' | 'title'>,
  review: Extract<UndoReview, { state: 'available' }>, keep: boolean, replaceRejected = false): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || !lease.isCurrent()) throw new Error('Unlock protected browser drafts before undoing completion.')
  if (quest.id !== review.quest_id || !uuid.test(quest.vault_id)) throw new Error('The reviewed task changed.')
  if ((review.successor?.changed || review.successor_missing) && !keep) throw new Error('Keep the changed next occurrence explicitly before undoing.')
  const previous = await retainedQuestUndo(quest)
  guard()
  if (previous && (previous.payload.outcome !== 'rejected' || !replaceRejected)) {
    throw new Error('An original undo remains in Recovery drafts. Resolve it before starting another.')
  }
  const body: UndoBody = { operation_id: crypto.randomUUID(), transition_id: review.transition_id, expected_revision: review.revision,
    successor_revision: review.successor?.revision ?? null, successor_action: keep ? 'keep' : 'remove_unchanged' }
  const draft: RecoveryDraft = { key: key(lease.userId, quest.vault_id, quest.id), userId: lease.userId, vaultId: quest.vault_id,
    entityId: quest.id, entityType: 'quest', workflow: 'quest_undo', schemaVersion: 2, generation: crypto.randomUUID(),
    operationId: body.operation_id, title: quest.title, baseRevision: review.revision,
    baseline: { award: review.reward.award, successor_id: review.successor?.id ?? null },
    payload: { body: JSON.stringify(body), outcome: 'pending' }, savedAt: new Date().toISOString() }
  readQuestUndo(draft)
  await saveDraft(draft, previous?.generation ?? null, lease.isCurrent, lease.writer)
  guard()
  return draft
}

export async function submitQuestUndo(draft: RecoveryDraft): Promise<{ receipt: UndoReceipt; cleanupWarning: string | null }> {
  const body = readQuestUndo(draft), lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || !lease.isCurrent()) throw new Error('Open the account that owns this undo.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation || stored.payload.body !== draft.payload.body
    || JSON.stringify(stored.baseline) !== JSON.stringify(draft.baseline)) throw new Error('The original undo changed. Reopen Recovery drafts.')
  let receipt: UndoReceipt
  try {
    receipt = await browserRequest<UndoReceipt>(endpoint(draft.entityId), { method: 'POST', body: draft.payload.body as string })
    guard()
  } catch (failure) {
    guard()
    if (failure instanceof BrowserRequestError && [400, 409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, lease.isCurrent, lease.writer)
    }
    throw failure
  }
  if (!receipt || receipt.operation_id !== body.operation_id || receipt.transition_id !== body.transition_id || receipt.quest_id !== draft.entityId
    || !hlc.test(receipt.revision) || typeof receipt.reversed_xp !== 'string' || !decimal.test(receipt.reversed_xp)
    || exactAmount(receipt.reversed_xp) !== exactAmount(String(draft.baseline?.award))
    || receipt.removed_successor_id !== (body.successor_action === 'remove_unchanged' ? draft.baseline?.successor_id : null)) {
    throw new Error('The undo acknowledgment could not be verified. Keep this original request for retry.')
  }
  invalidateBrowserEntities()
  let cleanupWarning: string | null = null
  try {
    if (!await removeDraft(draft.key, draft.generation)) cleanupWarning = 'Undo saved, but a newer Recovery record remains.'
    guard()
  } catch { guard(); cleanupWarning = 'Undo saved, but its Recovery record could not be cleared. Checking it again uses the original request.' }
  return { receipt, cleanupWarning }
}
