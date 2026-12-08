import { browserInvoke, inspectBrowserDraft, recoverBrowserDraft } from './browserRepository'
import { browserRequest, browserSessionGuard, currentBrowserSession, loadBrowserSession } from './browserSession'
import { readHabitForm, type HabitFormRecord } from './habitFormRecovery'
import { listDrafts, readDraft, removeDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue, type RecoverySnapshot } from './recoveryMerge'
import { habitDraftValues, type HabitDraft } from '../utils/habitDraft'
import { validateHabitFields } from '../utils/habitValidation'
import type { Habit } from '../types/workspace'

export type HabitFormReview = { draft: RecoveryDraft; form: HabitFormRecord; snapshot: RecoverySnapshot
  state: 'new' | 'edit' | 'deleted' | 'unavailable' | 'already_saved' }

export async function inspectHabitForm(draft: RecoveryDraft): Promise<HabitFormReview> {
  const form = readHabitForm(draft), guard = browserSessionGuard()
  const session = currentBrowserSession() ?? await loadBrowserSession()
  guard()
  if (!session || session.user.id !== draft.userId) throw new Error('Sign in with the account that owns this Habit form.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation) throw new Error('This form changed. Reopen Recovery drafts before reviewing it.')
  const siblings = await listDrafts(draft.userId)
  guard()
  if (siblings.some(item => item.key !== draft.key && item.entityType === 'habit' && item.entityId === draft.entityId
    && item.vaultId === draft.vaultId && (item.operationId || item.pendingOperationId))) {
    throw new Error('A submitted Habit save still needs review. Resolve that request before resuming this form.')
  }
  const vaults = await browserRequest<Array<{ id: string; vault_type: string }>>('/vaults/')
  guard()
  if (!Array.isArray(vaults) || !vaults.some(vault => vault.id === draft.vaultId && vault.vault_type === 'cloud')) {
    throw new Error('The original cloud vault is unavailable. Export this form to preserve its input.')
  }
  const snapshot = await inspectBrowserDraft(draft)
  guard()
  if (snapshot.entity && (snapshot.entity.id !== draft.entityId || snapshot.entity.vault_id !== draft.vaultId
    || snapshot.entity.user_id !== draft.userId)) throw new Error('This Habit is unavailable in the original account and vault.')
  if (snapshot.state === 'available' && (!snapshot.entity || snapshot.entity.is_deleted !== false
    || typeof snapshot.revision !== 'string' || snapshot.entity.hlc_timestamp !== snapshot.revision)) {
    throw new Error('The saved Habit could not be verified. Reload its comparison before saving.')
  }
  let matchesSaved = false
  try {
    const fields = habitDraftValues(form.fields)
    matchesSaved = Boolean(snapshot.entity && Object.entries(fields).every(([key, value]) => equalRecoveryValue(value, snapshot.entity?.[key])))
  } catch { /* Invalid raw input remains available for correction, not a saved acknowledgment. */ }
  const state = snapshot.state === 'deleted' ? 'deleted' : snapshot.state === 'available' && snapshot.entity
    ? matchesSaved ? 'already_saved' : form.baseline ? 'edit' : 'unavailable' : snapshot.state === 'missing' && !form.baseline ? 'new' : 'unavailable'
  return { draft, form, snapshot, state }
}

export async function recoverHabitForm(review: HabitFormReview, raw: HabitDraft, approved?: Record<string, unknown>): Promise<void> {
  const fields = habitDraftValues(raw), guard = browserSessionGuard()
  const prepared = await inspectHabitForm(review.draft)
  guard()
  if (prepared.state !== review.state || prepared.snapshot.revision !== review.snapshot.revision) {
    throw new Error('The saved Habit changed again. Review its current version before saving.')
  }
  if (prepared.state === 'new') {
    const { identity } = prepared.form
    await browserInvoke('create_habit', { habit: { id: identity.id, user_id: prepared.draft.userId,
      vault_id: prepared.draft.vaultId, ...fields, icon_emoji: null, timezone: identity.timezone,
      current_streak: 0, longest_streak: 0, total_completions: 0, is_deleted: false, hlc_timestamp: '',
      created_at: identity.createdAt, updated_at: identity.createdAt } })
    guard()
    try { if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('Newer form remains') }
    catch { throw new Error('Habit saved, but its local form remains. Review the saved version and finish without creating it again.') }
    guard(); return
  }
  if (prepared.state !== 'edit' || !prepared.form.baseline || !prepared.snapshot.entity || !approved) {
    throw new Error('This form cannot overwrite or restore that Habit. Export it to preserve your input.')
  }
  const saved = prepared.snapshot.entity
  for (const key of new Set([...Object.keys(saved), ...Object.keys(approved)])) {
    if (!equalRecoveryValue(approved[key], saved[key]) && (!Object.hasOwn(fields, key)
      || !prepared.snapshot.editable_fields.includes(key) || !equalRecoveryValue(approved[key], fields[key as keyof typeof fields]))) {
      throw new Error('Approve only the displayed editable Habit fields.')
    }
  }
  if (typeof approved.name !== 'string' || typeof approved.target_frequency !== 'string'
    || !['daily', 'weekly', 'monthly', 'custom'].includes(approved.target_frequency)
    || typeof approved.target_count !== 'number'
    || (approved.recurrence_rule !== null && typeof approved.recurrence_rule !== 'string')) throw new Error('Review valid Habit values before saving.')
  validateHabitFields({ name: approved.name, target_frequency: approved.target_frequency as Habit['target_frequency'],
    target_count: approved.target_count, recurrence_rule: approved.recurrence_rule })
  await recoverBrowserDraft({ ...prepared.draft, workflow: undefined,
    payload: { ...prepared.form.baseline, ...fields } }, { snapshot: prepared.snapshot, payload: approved })
  guard()
}

export async function finishHabitForm(review: HabitFormReview): Promise<void> {
  const guard = browserSessionGuard(), prepared = await inspectHabitForm(review.draft)
  guard()
  if (prepared.state !== 'already_saved' || review.state !== 'already_saved'
    || prepared.snapshot.revision !== review.snapshot.revision) throw new Error('Review the current saved Habit before finishing this form.')
  if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('A newer form remains. Reopen it before finishing.')
  guard()
}
