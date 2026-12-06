import { browserInvoke, inspectBrowserDraft, recoverBrowserDraft } from './browserRepository'
import { browserRequest, browserSessionGuard, currentBrowserSession, loadBrowserSession } from './browserSession'
import { readCollectionForm, type CollectionFormRecord } from './collectionFormRecovery'
import { listDrafts, readDraft, removeDraft, type RecoveryDraft } from './drafts'
import type { RecoverySnapshot } from './recoveryMerge'

export type CollectionFormReview = { draft: RecoveryDraft; form: CollectionFormRecord; snapshot: RecoverySnapshot
  state: 'new' | 'edit' | 'deleted' | 'unavailable' | 'already_saved' }

/** Read-only preparation uses authorized live data; cached workspace rows cannot approve a write. */
export async function inspectCollectionForm(draft: RecoveryDraft): Promise<CollectionFormReview> {
  const form = readCollectionForm(draft)
  const guard = browserSessionGuard()
  const session = currentBrowserSession() ?? await loadBrowserSession()
  guard()
  if (!session || session.user.id !== draft.userId) throw new Error('Sign in with the account that owns this collection form.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation) throw new Error('This form changed. Reopen Recovery drafts before reviewing it.')
  const siblings = await listDrafts(draft.userId)
  guard()
  if (siblings.some(item => item.key !== draft.key && item.entityType === draft.entityType && item.entityId === draft.entityId
    && item.vaultId === draft.vaultId && (item.operationId || item.pendingOperationId))) {
    throw new Error('A submitted save for this collection still needs review. Resolve that draft before resuming this form.')
  }
  // This authenticated, RLS-scoped endpoint returns only active owned vaults.
  const vaults = await browserRequest<Array<{ id: string; vault_type: string }>>('/vaults/')
  guard()
  if (!Array.isArray(vaults) || !vaults.some(vault => vault.id === draft.vaultId
    && vault.vault_type === 'cloud')) throw new Error('The original cloud vault is unavailable. Export this form to preserve its values.')
  const snapshot = await inspectBrowserDraft(draft)
  guard()
  if (snapshot.entity && (snapshot.entity.id !== draft.entityId || snapshot.entity.vault_id !== draft.vaultId)) {
    throw new Error('This collection is not available in the original vault.')
  }
  if (snapshot.state === 'available' && (!snapshot.entity || snapshot.entity.is_deleted !== false
    || typeof snapshot.revision !== 'string' || snapshot.entity.hlc_timestamp !== snapshot.revision)) {
    throw new Error('The saved collection could not be verified. Reload its comparison before saving.')
  }
  const state = snapshot.state === 'deleted' ? 'deleted' : snapshot.state === 'available' && snapshot.entity
    ? form.baseline ? 'edit' : 'already_saved' : snapshot.state === 'missing' && !form.baseline ? 'new' : 'unavailable'
  return { draft, form, snapshot, state }
}

export class CollectionFormCleanupRequiredError extends Error {
  constructor() {
    super('Collection saved, but its local form could not be removed. Review the saved version and finish without creating it again.')
    this.name = 'CollectionFormCleanupRequiredError'
  }
}

/** Explicit approval only. New creations reuse ordinary collection validation and null revisions. */
export async function recoverCollectionForm(review: CollectionFormReview, name: string): Promise<void> {
  const guard = browserSessionGuard()
  const prepared = await inspectCollectionForm(review.draft)
  guard()
  if (prepared.state !== review.state || prepared.snapshot.revision !== review.snapshot.revision) {
    throw new Error('The saved collection changed again. Review its current version before saving.')
  }
  if (!['new', 'edit'].includes(prepared.state)) throw new Error('This form cannot overwrite or restore that collection. Use its saved version or Trash.')
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Enter a collection name.')
  if (prepared.state === 'new') {
    const { identity } = prepared.form
    await browserInvoke('create_quest_collection', { collection: {
      id: identity.id, vault_id: prepared.draft.vaultId, name: trimmed, icon_emoji: null, color: null,
      ordering_index: identity.orderingIndex, is_deleted: false, created_at: identity.createdAt,
      updated_at: identity.createdAt, hlc_timestamp: '',
    } })
    guard()
    try {
      if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('Newer form exists')
    } catch { throw new CollectionFormCleanupRequiredError() }
    guard()
    return
  }
  if (!prepared.form.baseline || prepared.snapshot.state !== 'available' || !prepared.snapshot.entity) {
    throw new Error('The saved collection is unavailable. Export this form instead.')
  }
  if (!prepared.snapshot.editable_fields.includes('name')) throw new Error('This collection name is read-only. Export the form instead.')
  // The canonical recovery owner replaces this raw envelope with its immutable
  // submitted request. Uncertain writes therefore use its existing retry UI.
  const submitted: RecoveryDraft = { ...prepared.draft, workflow: undefined,
    payload: { ...prepared.form.baseline, name: trimmed } }
  await recoverBrowserDraft(submitted, { snapshot: prepared.snapshot, payload: { ...prepared.snapshot.entity, name: trimmed } })
  guard()
}

/** A separate, explicit local-only acknowledgment after a creation already reached the server. */
export async function finishCollectionForm(review: CollectionFormReview): Promise<void> {
  const guard = browserSessionGuard()
  const prepared = await inspectCollectionForm(review.draft)
  guard()
  if (prepared.state !== 'already_saved' || review.state !== 'already_saved'
    || prepared.snapshot.revision !== review.snapshot.revision) throw new Error('Review the current saved collection before finishing this form.')
  if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('A newer form remains. Reopen it before finishing.')
  guard()
}
