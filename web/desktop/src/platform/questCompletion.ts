import { apiRequest } from '../api/client'
import type { Quest, QuestReminder } from '../types/workspace'
import { BrowserRequestError, browserSessionGuard, currentBrowserSession } from './browserSession'
import { invalidateBrowserEntities } from './browserRepository'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { compareRecovery, equalRecoveryValue, mergeRecovery, type RecoveryField, type RecoverySnapshot } from './recoveryMerge'

const editable = ['title', 'description', 'priority', 'start_date', 'due_date', 'category', 'icon_emoji',
  'my_day_date', 'estimate_minutes', 'energy_level', 'collection_id', 'is_starred', 'is_pinned',
  'exclude_from_ai', 'ordering_index', 'rrule', 'status'] as const
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Body = { operation_id: string; expected_revision: string; expected_reminders: Record<string, string>; changes: Record<string, unknown> }
export type CompletionAcknowledgment = { operation_id: string; quest_id: string; completed_revision: string; next_quest_id: string | null; next_reminder_ids: string[] }
export type CompletionInspection = { state: 'acknowledged'; acknowledgment: CompletionAcknowledgment }
  | { state: 'available' | 'deleted' | 'completed'; revision: string; quest: Quest; reminders: Record<string, string> }
export type CompletionReview = { quests: Quest[]; reminders: QuestReminder[]; acknowledgment: CompletionAcknowledgment | null; editable_fields: string[] }
const running = new Map<string, { signature: string; promise: Promise<{ cleanupWarning: string | null }> }>()

function scope(userId: string) {
  const session = browserSessionGuard()
  const guard = () => { session(); if (currentBrowserSession()?.user.id !== userId) throw new Error('The workspace session changed.') }
  guard()
  return { guard, current: () => { try { guard(); return true } catch { return false } } }
}

export function completionIdentity(draft: RecoveryDraft): Body {
  const invalid = () => new Error('This completion record cannot be verified. Export it before discarding it.')
  if (draft.workflow !== 'quest_completion' || draft.schemaVersion !== 2 || !draft.generation
    || !uuid.test(draft.entityId) || !draft.operationId || !uuid.test(draft.operationId)
    || draft.entityType !== 'quest' || typeof draft.payload.body !== 'string'
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'quest', draft.entityId, 'completion')
    || !['pending', 'rejected'].includes(String(draft.payload.outcome))) throw invalid()
  let value: unknown
  try { value = JSON.parse(draft.payload.body) } catch { throw invalid() }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const body = value as Record<string, unknown>
  if (Object.keys(body).sort().join(',') !== 'changes,expected_reminders,expected_revision,operation_id'
    || body.operation_id !== draft.operationId || body.expected_revision !== draft.baseRevision
    || typeof body.expected_revision !== 'string' || !body.expected_revision
    || !body.changes || typeof body.changes !== 'object' || Array.isArray(body.changes)
    || !body.expected_reminders || typeof body.expected_reminders !== 'object' || Array.isArray(body.expected_reminders)) throw invalid()
  const changes = body.changes as Record<string, unknown>
  if (changes.status !== 'done' || Object.keys(changes).some(key => !editable.some(field => field === key))) throw invalid()
  if (Object.entries(body.expected_reminders).some(([id, revision]) => !uuid.test(id) || typeof revision !== 'string' || !revision)) throw invalid()
  return body as Body
}

async function owned(draft: RecoveryDraft) {
  const account = scope(draft.userId)
  const body = completionIdentity(draft)
  const stored = await readDraft(draft.key)
  account.guard()
  if (!stored || stored.generation !== draft.generation || stored.payload.body !== draft.payload.body) {
    throw new Error('This completion changed or was discarded. Reopen Recovery drafts.')
  }
  return { ...account, body, stored }
}

function validAcknowledgment(ack: CompletionAcknowledgment, draft: RecoveryDraft): boolean {
  return Boolean(ack && ack.operation_id === draft.operationId && ack.quest_id === draft.entityId
    && typeof ack.completed_revision === 'string' && ack.completed_revision
    && (ack.next_quest_id === null || (typeof ack.next_quest_id === 'string' && uuid.test(ack.next_quest_id)))
    && Array.isArray(ack.next_reminder_ids) && ack.next_reminder_ids.every(id => typeof id === 'string' && uuid.test(id)))
}

export async function reviewQuestCompletion(draft: RecoveryDraft): Promise<CompletionReview> {
  const { guard } = await owned(draft)
  const result = await apiRequest<CompletionReview>(`/quests/${draft.entityId}/completion-review/${draft.operationId}`, undefined, 'Completion comparison')
  guard()
  if (!result || !Array.isArray(result.quests) || !Array.isArray(result.reminders)
    || !Array.isArray(result.editable_fields) || result.editable_fields.some(field => typeof field !== 'string')
    || (result.acknowledgment !== null && !validAcknowledgment(result.acknowledgment, draft))
    || result.quests[0]?.id !== draft.entityId || result.quests.some(quest => quest.vault_id !== draft.vaultId || !quest.hlc_timestamp)
    || new Set(result.quests.map(quest => quest.id)).size !== result.quests.length
    || result.quests.length !== (result.acknowledgment?.next_quest_id ? 2 : 1)
    || (result.quests[1] && result.quests[1].id !== result.acknowledgment?.next_quest_id)
    || new Set(result.reminders.map(reminder => reminder.id)).size !== result.reminders.length
    || result.reminders.some(reminder => !uuid.test(reminder.id) || !reminder.hlc_timestamp
      || !result.quests.some(quest => quest.id === reminder.quest_id)
      || typeof reminder.remind_at !== 'string' || !Number.isFinite(Date.parse(reminder.remind_at)))) {
    throw new Error('The saved completion comparison could not be verified.')
  }
  return result
}

export function completionComparison(draft: RecoveryDraft, review: CompletionReview): { snapshot: RecoverySnapshot; fields: RecoveryField[] } {
  const body = completionIdentity(draft)
  const quest = review.quests[0]
  const snapshot: RecoverySnapshot = { state: quest.is_deleted ? 'deleted' : 'available', entity: { ...quest },
    revision: quest.hlc_timestamp, editable_fields: review.editable_fields.filter(key => key !== 'status' && editable.some(field => field === key)) }
  return { snapshot, fields: compareRecovery({ ...draft, payload: Object.fromEntries(Object.entries(body.changes).filter(([key]) => key !== 'status')) }, snapshot) }
}

// A rejected request is replaced only after explicit review; uncertain requests keep their exact identity.
export async function stageReviewedQuestCompletion(draft: RecoveryDraft, review: CompletionReview, fields: RecoveryField[], remindersApproved: boolean): Promise<RecoveryDraft> {
  const { guard, current, stored } = await owned(draft)
  if (stored.payload.outcome !== 'rejected' || draft.payload.outcome !== 'rejected') throw new Error('The original outcome is uncertain. Retry the original completion before changing it.')
  const quest = review.quests[0]
  if (review.acknowledgment || quest.id !== draft.entityId || quest.vault_id !== draft.vaultId || quest.is_deleted || quest.status === 'done') {
    throw new Error('This quest cannot be completed from recovery. Review its saved lifecycle first.')
  }
  if (!remindersApproved) throw new Error('Review the saved reminders before completing the quest.')
  const comparison = completionComparison(draft, review)
  // Do not allow callers to smuggle fields or values outside the displayed comparison.
  if (fields.length !== comparison.fields.length || comparison.fields.some(field => {
    const selected = fields.find(candidate => candidate.key === field.key)
    return !selected || !equalRecoveryValue({ ...selected, choice: null }, { ...field, choice: null })
      || !['draft', 'saved'].includes(String(selected.choice))
  })) throw new Error('The comparison changed. Review it again before saving.')
  const merged = mergeRecovery(comparison.snapshot, fields)
  const changes: Record<string, unknown> = { status: 'done' }
  for (const key of editable) if (key !== 'status' && !equalRecoveryValue(merged[key], quest[key])) changes[key] = merged[key]
  const reminders = review.reminders.filter(reminder => reminder.quest_id === quest.id && !reminder.is_deleted)
  const body: Body = { operation_id: crypto.randomUUID(), expected_revision: quest.hlc_timestamp,
    expected_reminders: Object.fromEntries(reminders.map(reminder => [reminder.id, reminder.hlc_timestamp])), changes }
  const next: RecoveryDraft = { ...draft, generation: crypto.randomUUID(), operationId: body.operation_id,
    baseline: { ...quest }, baselineReminders: reminders.map(reminder => ({ ...reminder })), baseRevision: quest.hlc_timestamp,
    payload: { ...draft.payload, body: JSON.stringify(body), outcome: 'pending' }, savedAt: new Date().toISOString() }
  completionIdentity(next)
  await saveDraft(next, draft.generation, current)
  guard()
  return next
}

export async function inspectQuestCompletion(draft: RecoveryDraft): Promise<CompletionInspection> {
  const { guard } = await owned(draft)
  const result = await apiRequest<CompletionInspection>(`/quests/${draft.entityId}/completion/${draft.operationId}`, undefined, 'Completion recovery check')
  guard()
  if (!['acknowledged', 'available', 'deleted', 'completed'].includes(result.state)
    || (result.state === 'acknowledged' ? !validAcknowledgment(result.acknowledgment, draft)
      : result.quest.id !== draft.entityId || result.quest.vault_id !== draft.vaultId
        || result.revision !== result.quest.hlc_timestamp || !result.reminders || typeof result.reminders !== 'object')) {
    throw new Error('The saved completion could not be verified.')
  }
  return result
}

export async function submitQuestCompletion(draft: RecoveryDraft) {
  const { guard, current } = await owned(draft)
  let ack: CompletionAcknowledgment
  try {
    ack = await apiRequest<CompletionAcknowledgment>(`/quests/${draft.entityId}/complete`,
      { method: 'POST', body: draft.payload.body as string }, 'Quest completion')
    guard()
  } catch (failure) {
    guard()
    if (failure instanceof BrowserRequestError && [400, 409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, current)
    }
    throw failure
  }
  if (!validAcknowledgment(ack, draft)) {
    throw new Error('The completion acknowledgment could not be verified. Keep the original request for retry.')
  }
  // Reload authoritative entities; a historical receipt must not restore a later deletion.
  invalidateBrowserEntities()
  let cleanupWarning: string | null = null
  try {
    if (!await removeDraft(draft.key, draft.generation)) cleanupWarning = 'Completion saved, but a newer recovery record remains.'
  } catch { guard(); cleanupWarning = 'Completion saved, but its recovery record could not be cleared.' }
  guard()
  return { cleanupWarning }
}

export function completeBrowserQuest(original: Quest, desired: Quest) {
  const userId = currentBrowserSession()?.user.id
  if (!userId) return Promise.reject(new Error('Sign in before completing a quest.'))
  const { guard, current } = scope(userId)
  const changes: Record<string, unknown> = { status: 'done' }
  for (const key of editable) if (desired[key] !== original[key]) changes[key] = desired[key]
  const signature = JSON.stringify({ revision: original.hlc_timestamp, changes })
  const key = draftKey(userId, original.vault_id, 'quest', original.id, 'completion')
  const pending = running.get(key)
  if (pending) return pending.signature === signature ? pending.promise
    : Promise.reject(new Error('A different completion is already being saved. Wait for its result.'))
  const save = async () => {
    let draft = await readDraft(key)
    guard()
    if (draft) {
      const previous = completionIdentity(draft)
      if (JSON.stringify(previous.changes) !== JSON.stringify(changes) || previous.expected_revision !== original.hlc_timestamp) {
        throw new Error('An earlier completion remains in Recovery drafts. Review it before saving a different completion.')
      }
    } else {
      const latest = await apiRequest<{ quest: Quest; reminders: QuestReminder[] }>(`/quests/${original.id}`, undefined, 'Quest completion review')
      guard()
      if (latest.quest.id !== original.id || latest.quest.vault_id !== original.vault_id
        || latest.quest.hlc_timestamp !== original.hlc_timestamp || latest.quest.status === 'done' || latest.quest.is_deleted) {
        throw new Error('The quest changed. Reload and review it before completing it.')
      }
      const body: Body = { operation_id: crypto.randomUUID(), expected_revision: original.hlc_timestamp,
        expected_reminders: Object.fromEntries(latest.reminders.map(reminder => [reminder.id, reminder.hlc_timestamp])), changes }
      draft = { key, userId, vaultId: original.vault_id, entityType: 'quest', entityId: original.id,
        workflow: 'quest_completion', schemaVersion: 2, generation: crypto.randomUUID(), operationId: body.operation_id,
        title: original.title, baseline: { ...original }, baselineReminders: latest.reminders.map(reminder => ({ ...reminder })), baseRevision: original.hlc_timestamp,
        payload: { body: JSON.stringify(body), outcome: 'pending' }, savedAt: new Date().toISOString() }
      completionIdentity(draft)
      await saveDraft(draft, null, current)
      guard()
    }
    return submitQuestCompletion(draft)
  }
  const promise = save().finally(() => { if (running.get(key)?.promise === promise) running.delete(key) })
  running.set(key, { signature, promise })
  return promise
}
