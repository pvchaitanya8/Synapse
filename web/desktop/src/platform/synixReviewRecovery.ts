import { apiRequest } from '../api/client'
import type { SynixReviewAction } from '../types/synix'
import { BrowserRequestError, browserSessionGuard, currentBrowserSession } from './browserSession'
import { invalidateBrowserEntities } from './browserRepository'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'

export type ReviewDecision = 'accepted' | 'dismissed'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function scope(userId: string) {
  if (currentBrowserSession()?.user.id !== userId) throw new Error('Sign in with the account that owns this proposal decision.')
  const session = browserSessionGuard()
  const guard = () => { session(); if (currentBrowserSession()?.user.id !== userId) throw new Error('The workspace session changed.') }
  return { guard, current: () => { try { guard(); return true } catch { return false } } }
}

export function reviewDecisionIdentity(draft: RecoveryDraft) {
  const invalid = () => new Error('This decision retry record cannot be verified. Export it instead of submitting it.')
  if (draft.workflow !== 'synix_review' || draft.schemaVersion !== 2 || !draft.generation || !uuid.test(draft.entityId)
    || draft.operationId !== draft.entityId || draft.entityType !== 'synix_review' || !draft.userId || !draft.vaultId
    || typeof draft.payload.body !== 'string' || typeof draft.payload.conversationId !== 'string'
    || !uuid.test(draft.payload.conversationId) || !['pending', 'rejected'].includes(String(draft.payload.outcome))
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'synix_review', draft.entityId)) throw invalid()
  let value: unknown
  try { value = JSON.parse(draft.payload.body) } catch { throw invalid() }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  const body = value as Record<string, unknown>
  if (Object.keys(body).length !== 2 || !['accepted', 'dismissed'].includes(String(body.decision))
    || typeof body.expected_revision !== 'string' || !body.expected_revision || body.expected_revision !== draft.baseRevision) throw invalid()
  return { body: draft.payload.body, decision: body.decision as ReviewDecision, conversationId: draft.payload.conversationId }
}

export async function stageReviewDecision(userId: string, conversationId: string, action: SynixReviewAction,
  decision: ReviewDecision, isCurrentScope: () => boolean): Promise<RecoveryDraft> {
  const { guard, current } = scope(userId)
  if (!action.vault_id || !action.revision || action.status !== 'pending') throw new Error('Reload the proposal before deciding.')
  const key = draftKey(userId, action.vault_id, 'synix_review', action.id)
  const body = JSON.stringify({ decision, expected_revision: action.revision })
  const existing = await readDraft(key)
  guard()
  if (!isCurrentScope()) throw new Error('The workspace session changed.')
  if (existing) {
    const stored = reviewDecisionIdentity(existing)
    if (stored.body !== body || stored.conversationId !== conversationId || existing.payload.outcome !== 'pending') {
      throw new Error('A different or rejected decision remains in Recovery drafts. Review it before choosing another decision.')
    }
    return existing
  }
  const draft: RecoveryDraft = { key, workflow: 'synix_review', schemaVersion: 2, generation: crypto.randomUUID(),
    operationId: action.id, userId, vaultId: action.vault_id, entityId: action.id, entityType: 'synix_review',
    title: action.label, baseRevision: action.revision, baseline: null,
    payload: { body, conversationId, outcome: 'pending' }, savedAt: new Date().toISOString() }
  reviewDecisionIdentity(draft)
  await saveDraft(draft, null, () => current() && isCurrentScope())
  guard()
  if (!isCurrentScope()) throw new Error('The workspace session changed.')
  return draft
}

async function currentDecision(draft: RecoveryDraft, allowRejected = false) {
  const account = scope(draft.userId)
  const identity = reviewDecisionIdentity(draft)
  const current = await readDraft(draft.key)
  account.guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== identity.body) {
    throw new Error('This decision changed or was discarded. Reopen Recovery drafts.')
  }
  if (!allowRejected && current.payload.outcome !== 'pending') throw new Error('This decision was rejected. Export or discard it; no new decision will be sent automatically.')
  return { ...account, identity }
}

export async function inspectReviewDecision(draft: RecoveryDraft): Promise<SynixReviewAction> {
  const { guard } = await currentDecision(draft, true)
  const action = await apiRequest<SynixReviewAction>(`/synix/review-actions/${draft.entityId}`, undefined, 'Proposal recovery check')
  guard()
  if (action.id !== draft.entityId || action.vault_id !== draft.vaultId || !action.revision) throw new Error('The original proposal is unavailable. It will not be recreated.')
  return action
}

export async function submitReviewDecision(draft: RecoveryDraft, isCurrentScope: () => boolean = () => true) {
  const { guard, current, identity } = await currentDecision(draft)
  const check = () => { guard(); if (!isCurrentScope()) throw new Error('The workspace session changed.') }
  check()
  let action: SynixReviewAction
  try {
    action = await apiRequest<SynixReviewAction>(`/synix/review-actions/${draft.entityId}/decision`,
      { method: 'POST', body: identity.body }, 'Synix proposal decision')
    check()
  } catch (failure) {
    check()
    if (failure instanceof BrowserRequestError && [400, 409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, () => current() && isCurrentScope())
    }
    throw failure
  }
  if (action.id !== draft.entityId || action.vault_id !== draft.vaultId || action.status !== identity.decision
    || !action.revision || (identity.decision === 'accepted' && !action.created_entity_id)) {
    throw new Error('The proposal acknowledgment could not be verified. Keep the same decision for retry.')
  }
  check()
  if (identity.decision === 'accepted') invalidateBrowserEntities()
  let cleanupWarning: string | null = null
  try {
    check()
    if (!await removeDraft(draft.key, draft.generation)) cleanupWarning = 'The decision was saved, but a newer retry record remains in Recovery drafts.'
  } catch {
    check()
    cleanupWarning = 'The decision was saved, but its retry record could not be cleared. Review Recovery drafts.'
  }
  check()
  return { action, cleanupWarning }
}
