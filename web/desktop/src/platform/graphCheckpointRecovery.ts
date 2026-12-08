import { browserDraftLease, browserSessionGuard } from './browserSession'
import { checkGraphCheckpoint, saveGraphCheckpoint } from './connectedGraph'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'

const workflow = 'graph_checkpoint'

export async function keepGraphCheckpoint(vaultId: string): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  if (!lease?.isCurrent()) throw new Error('Open the original account before saving a Graph checkpoint.')
  const key = draftKey(lease.userId, vaultId, workflow, vaultId)
  if (await readDraft(key)) throw new Error('Check the previous Graph checkpoint in Recovery.')
  const draft: RecoveryDraft = { key, userId: lease.userId, vaultId, entityType: workflow, entityId: vaultId, workflow,
    operationId: crypto.randomUUID(), generation: crypto.randomUUID(), schemaVersion: 2, baseRevision: null,
    title: 'Original Graph checkpoint', payload: {}, savedAt: new Date().toISOString() }
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  return draft
}

export async function reconcileGraphCheckpoint(draft: RecoveryDraft, signal: AbortSignal, readOnly: boolean) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.entityId !== draft.vaultId || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.vaultId)
    || !draft.operationId || !draft.generation || draft.schemaVersion !== 2) throw new Error('Open the protected Graph checkpoint.')
  const current = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!current || current.generation !== draft.generation || current.operationId !== draft.operationId) {
    throw new Error('The protected checkpoint changed. Reopen Recovery.')
  }
  const send = readOnly ? checkGraphCheckpoint : saveGraphCheckpoint
  const receipt = await send(draft.vaultId, draft.operationId, signal)
  guard(); signal.throwIfAborted()
  if (receipt.id !== draft.operationId) throw new Error('The saved checkpoint acknowledgment could not be verified.')
  return receipt
}

export function clearGraphCheckpoint(draft: RecoveryDraft) {
  return removeDraft(draft.key, draft.generation)
}
