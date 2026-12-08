import { browserInvoke, inspectBrowserDraft } from './browserRepository'
import { browserRequest, browserSessionGuard, currentBrowserSession, loadBrowserSession } from './browserSession'
import { listDrafts, readDraft, removeDraft, type RecoveryDraft } from './drafts'
import { readQuestStepForm, type QuestStepForm } from './questStepFormRecovery'
import type { RecoverySnapshot } from './recoveryMerge'

export type QuestStepReview = { draft: RecoveryDraft; form: QuestStepForm; parent: RecoverySnapshot
  state: 'new' | 'already_saved' | 'deleted_parent' | 'deleted_step' | 'unavailable' | 'pending'
  step?: RecoverySnapshot; submitted?: RecoveryDraft }

function creationInstant(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)) return NaN
  // SyncMixin stores UTC; historical recovery responses serialize it without a timezone suffix.
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`)
}

export async function inspectQuestStepForm(draft: RecoveryDraft): Promise<QuestStepReview> {
  const form = readQuestStepForm(draft)
  const guard = browserSessionGuard()
  const session = currentBrowserSession() ?? await loadBrowserSession()
  guard()
  if (!session || session.user.id !== draft.userId) throw new Error('Sign in with the account that owns this step form.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation) throw new Error('This step form changed. Reopen Recovery drafts.')
  const parent = await browserRequest<RecoverySnapshot>(`/recovery/quest/${encodeURIComponent(form.questId)}`)
  guard()
  const result = { draft, form, parent }
  if (!parent.entity || parent.entity.id !== form.questId || parent.entity.vault_id !== draft.vaultId) return { ...result, state: 'unavailable' }
  if (parent.state === 'deleted' && parent.entity.is_deleted === true) return { ...result, state: 'deleted_parent' }
  if (parent.state !== 'available' || parent.entity.is_deleted !== false || !parent.revision
    || parent.entity.hlc_timestamp !== parent.revision) throw new Error('The original task could not be verified. Retry its review before adding a step.')
  const drafts = await listDrafts(draft.userId)
  guard()
  const submitted = drafts.find(item => item.key !== draft.key && item.vaultId === draft.vaultId
    && item.entityType === 'quest_subtask' && item.entityId === draft.entityId && (item.operationId || item.pendingOperationId))
  if (submitted) return { ...result, state: 'pending', submitted }
  const step = await inspectBrowserDraft(draft)
  guard()
  if (step.entity && (step.entity.id !== draft.entityId || step.entity.quest_id !== form.questId
    || creationInstant(step.entity.created_at) !== creationInstant(form.identity.createdAt))) return { ...result, step, state: 'unavailable' }
  if (step.state === 'deleted') return { ...result, step, state: 'deleted_step' }
  if (step.state === 'missing' && !step.entity && step.revision === null) return { ...result, step, state: 'new' }
  if (step.state !== 'available' || !step.entity || step.entity.is_deleted !== false || !step.revision
    || step.entity.hlc_timestamp !== step.revision) throw new Error('The saved step could not be verified. Retry its comparison.')
  return { ...result, step, state: 'already_saved' }
}

/** Approval revalidates the original parent and null creation revision; no resurrection or reparenting. */
export async function recoverQuestStepForm(review: QuestStepReview): Promise<void> {
  const guard = browserSessionGuard()
  const prepared = await inspectQuestStepForm(review.draft)
  guard()
  if (prepared.state !== 'new' || review.state !== 'new' || prepared.parent.revision !== review.parent.revision) {
    throw new Error('The task or step changed. Review its current state before creating a step.')
  }
  const title = prepared.form.title.trim()
  if (!title) throw new Error('Enter a step title before creating it.')
  const { identity, questId } = prepared.form
  await browserInvoke('upsert_quest_subtask', { creating: true, subtask: {
    id: identity.id, quest_id: questId, title, is_completed: false, is_deleted: false,
    ordering_index: identity.orderingIndex, created_at: identity.createdAt, updated_at: identity.createdAt, hlc_timestamp: '',
  } })
  guard()
  if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('The step is saved, but a newer local form remains. Reopen Recovery drafts; do not create it again.')
  guard()
}

export async function finishQuestStepForm(review: QuestStepReview): Promise<void> {
  const guard = browserSessionGuard()
  const prepared = await inspectQuestStepForm(review.draft)
  guard()
  if (review.state !== 'already_saved' || prepared.state !== 'already_saved' || prepared.step?.revision !== review.step?.revision) {
    throw new Error('Review the current saved step before finishing this local form.')
  }
  if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('A newer step form remains. Reopen it before finishing.')
  guard()
}
