import { BrowserRequestError, browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import type { ConnectedQuestion } from './synixConnected'
import { useWorkspaceStore } from '../store/workspaceStore'

const workflow = 'synix_quest_decision'
export type QuestFields = { title: string; notes: string | null; description: string | null;
  priority: 'none' | 'low' | 'medium' | 'high' | 'urgent'; due_date: string | null; category: string | null }
export type QuestPreview = { turn_id: string; number: number; fields: QuestFields; source_id: string; source_revision: string;
  expires_at: string; digest: string }
type QuestDecision = { original_question: ConnectedQuestion; fields: QuestFields; decision_id: string;
  decision: 'approve' | 'dismiss'; review_digest: string }
export type QuestDecisionReceipt = { turn_id: string; number: number; decision_id: string;
  decision: QuestDecision['decision']; quest_id: string | null }

export function isUnrecordedSynixQuest(error: unknown) {
  return error instanceof BrowserRequestError && error.status === 404 && error.message === 'No receipt exists for this decision.'
}

function endpoint(vault: string, turn: string, number: number) {
  return `/vaults/${encodeURIComponent(vault)}/synix/connected-turns/${encodeURIComponent(turn)}/quest-proposals/${number}`
}

export async function previewSynixQuest(vault: string, original: ConnectedQuestion, number: number, fields: QuestFields,
  signal: AbortSignal): Promise<QuestPreview> {
  const result = await browserRequest<QuestPreview>(`${endpoint(vault, original.operation_id, number)}/preview`, {
    method: 'POST', signal, body: JSON.stringify({ original_question: original, fields }),
  })
  if (result.turn_id !== original.operation_id || result.number !== number ||
      !original.source_ids.includes(result.source_id) || result.fields.title !== fields.title) {
    throw new Error('The original proposal could not be verified.')
  }
  return result
}

export async function stageSynixQuest(vault: string, original: ConnectedQuestion, reviewed: QuestPreview,
  decision: QuestDecision['decision']): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  if (!lease?.isCurrent() || original.operation_id !== reviewed.turn_id || !original.source_ids.includes(reviewed.source_id)) {
    throw new Error('Reopen the exact protected proposal.')
  }
  const entityId = `${reviewed.turn_id}:${reviewed.number}`
  const payload: QuestDecision = {
    original_question: original, fields: reviewed.fields, decision_id: crypto.randomUUID(),
    decision, review_digest: reviewed.digest,
  }
  const draft: RecoveryDraft = {
    key: draftKey(lease.userId, vault, workflow, entityId), userId: lease.userId, vaultId: vault,
    entityType: workflow, entityId, workflow, operationId: payload.decision_id, baseRevision: reviewed.source_revision,
    generation: crypto.randomUUID(), schemaVersion: 2, title: 'Original Synix Quest decision',
    payload: { turn: reviewed.turn_id, number: reviewed.number, body: JSON.stringify(payload) }, savedAt: new Date().toISOString(),
  }
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  if (!lease.isCurrent()) throw new Error('The original decision is protected in Recovery.')
  return draft
}

export async function completeSynixQuest(draft: RecoveryDraft, signal: AbortSignal,
  checkOnly: boolean): Promise<QuestDecisionReceipt> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  const { turn, number, body } = draft.payload
  if (!lease?.isCurrent() || lease.userId !== draft.userId || draft.workflow !== workflow ||
      draft.entityType !== workflow || typeof turn !== 'string' || typeof number !== 'number' || typeof body !== 'string' ||
      draft.entityId !== `${turn}:${number}` || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId) ||
      ![1, 2].includes(number) || !draft.operationId || draft.schemaVersion !== 2 || !draft.generation) {
    throw new Error('Open the original protected Quest decision.')
  }
  const existing = await readDraft(draft.key)
  guard()
  if (!existing || existing.generation !== draft.generation || existing.operationId !== draft.operationId ||
      existing.payload.body !== body) throw new Error('The original decision changed. Reopen Recovery.')
  if (!checkOnly && useWorkspaceStore.getState().activeVaultId !== draft.vaultId) {
    throw new Error('Open the original Vault before retrying this Quest decision.')
  }
  const receipt = await browserRequest<QuestDecisionReceipt>(
    `${endpoint(draft.vaultId, turn, number)}/${checkOnly ? 'receipt' : 'decision'}`,
    { method: 'POST', signal, body },
  )
  guard()
  const original = JSON.parse(body) as QuestDecision
  if (receipt.turn_id !== turn || receipt.number !== number || receipt.decision_id !== draft.operationId ||
      receipt.decision !== original.decision || Boolean(receipt.quest_id) !== (original.decision === 'approve')) {
    throw new Error('The original decision receipt could not be verified.')
  }
  return receipt
}

export function clearSynixQuest(draft: RecoveryDraft) {
  return removeDraft(draft.key, draft.generation)
}
