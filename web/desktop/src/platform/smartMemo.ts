import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { invalidateBrowserEntities } from './browserRepository'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { ConnectedQuestion } from './synixConnected'

export type MemoFields =
  | { type: 'create_page'; title: string; body: string }
  | { type: 'create_quest'; title: string; description?: string | null; notes?: string | null;
      priority: 'none' | 'low' | 'medium' | 'high' | 'urgent'; due_date?: string | null; category?: string | null }
  | { type: 'create_calendar_event'; title: string; description?: string | null; location?: string | null; start_time: string; end_time: string }

type MemoPayloads = {
  [K in MemoFields['type']]: { type: K; payload: Omit<Extract<MemoFields, { type: K }>, 'type'> }
}
export type MemoProposal = { number: number; action: MemoPayloads[MemoFields['type']]
  & { label: string; rationale: string; confidence: number } }

export function editableMemoFields(proposal: MemoProposal): MemoFields {
  const action = proposal.action
  switch (action.type) {
    case 'create_page': return { ...action.payload, type: action.type }
    case 'create_quest': return { ...action.payload, type: action.type }
    case 'create_calendar_event': return { ...action.payload, type: action.type }
  }
}
export type MemoAnswer = { operation_id: string; memo_source: { id: string; title: string; revision: string; excerpt: string };
  memo_proposals: MemoProposal[]; expires_at: string }
export type MemoDecision = 'approve' | 'dismiss'
export type MemoReviewRequest = { original_question: ConnectedQuestion; fields: MemoFields; decision: MemoDecision }
export type MemoPreview = { turn_id: string; number: number; source_id: string; fields: MemoFields; decision: MemoDecision;
  expires_at: string; review_digest: string }
export type MemoItemReceipt = { turn_id: string; number: number; source_id: string; decision_id: string;
  decision: MemoDecision; entity_id: string | null; entity_type: 'page' | 'quest' | 'calendar_event' }
export type MemoSourceReceipt = { capture_id: string; revision: string; archived?: boolean; operation_id?: string }
export type ArchivedMemo = { capture_id: string; title: string; revision: string; archived_at: string }

type MemoSubmission =
  | { kind: 'source'; input: { operation_id: string; title: string; body: string; authored_here: true } }
  | { kind: 'item'; number: number; input: MemoReviewRequest & { decision_id: string; review_digest: string } }
  | { kind: 'source-choice'; input: { operation_id: string; original_question: ConnectedQuestion; choice: 'keep' | 'archive' } }
  | { kind: 'restore'; captureId: string; input: { operation_id: string; expected_revision: string } }

export const smartMemoWorkflow = 'smart_memo_operation'
const root = (vault: string) => '/vaults/' + encodeURIComponent(vault) + '/smart-memo'
const turn = (vault: string, id: string) => root(vault) + '/turns/' + encodeURIComponent(id)
const item = (vault: string, id: string, number: number) => turn(vault, id) + '/items/' + number

export function previewMemoItem(vault: string, number: number, input: MemoReviewRequest, signal: AbortSignal) {
  return browserRequest<MemoPreview>(item(vault, input.original_question.operation_id, number) + '/preview',
    { method: 'POST', signal, body: JSON.stringify(input), cache: 'no-store' })
}

export function listMemoReceipts(vault: string, original: ConnectedQuestion, signal: AbortSignal) {
  return browserRequest<MemoItemReceipt[]>(turn(vault, original.operation_id) + '/items/receipts',
    { method: 'POST', signal, body: JSON.stringify(original), cache: 'no-store' })
}

export function listArchivedMemos(vault: string, signal: AbortSignal) {
  return browserRequest<ArchivedMemo[]>(root(vault) + '/sources/archived', { signal, cache: 'no-store' })
}

export function memoOperationId(submission: MemoSubmission) {
  return submission.kind === 'item' ? submission.input.decision_id : submission.input.operation_id
}

export async function stageMemoSubmission(vault: string, submission: MemoSubmission): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  if (!lease?.isCurrent() || lease.isExpired() || useWorkspaceStore.getState().activeVaultId !== vault) throw new Error('Open the original account before sending this request.')
  const id = memoOperationId(submission)
  const key = draftKey(lease.userId, vault, smartMemoWorkflow, id)
  const previous = await readDraft(key)
  if (previous) {
    if (previous.payload.request !== JSON.stringify(submission)) throw new Error('A different request already uses this operation.')
    return previous
  }
  const saved: RecoveryDraft = { key, userId: lease.userId, vaultId: vault, entityType: smartMemoWorkflow,
    entityId: id, operationId: id, generation: crypto.randomUUID(), workflow: smartMemoWorkflow, schemaVersion: 2,
    title: submission.kind === 'item' ? 'Original Smart Memo decision' : 'Original Smart Memo source change',
    baseRevision: null, payload: { request: JSON.stringify(submission) }, savedAt: new Date().toISOString() }
  await saveDraft(saved, null, lease.isCurrent, lease.writer)
  if (!lease.isCurrent() || lease.isExpired()) throw new Error('The request is retained in Recovery.')
  return saved
}

export async function reconcileMemoSubmission(draft: RecoveryDraft, signal: AbortSignal, readOnly = false) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || lease.isExpired() || draft.userId !== lease.userId || draft.workflow !== smartMemoWorkflow
    || draft.entityType !== smartMemoWorkflow || draft.schemaVersion !== 2 || !draft.generation
    || draft.key !== draftKey(lease.userId, draft.vaultId, smartMemoWorkflow, draft.entityId)
    || draft.operationId !== draft.entityId) throw new Error('Open the original protected Smart Memo request.')
  const current = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!current || current.generation !== draft.generation || typeof current.payload.request !== 'string'
    || current.payload.request !== draft.payload.request) throw new Error('The protected request changed. Reopen Recovery.')
  const submission = JSON.parse(current.payload.request) as MemoSubmission
  if (!['source', 'item', 'source-choice', 'restore'].includes(submission.kind) || memoOperationId(submission) !== draft.entityId) {
    throw new Error('The protected request identity changed.')
  }
  const base = root(draft.vaultId)
  let path: string
  switch (submission.kind) {
    case 'source': path = base + '/sources'; break
    case 'item': path = item(draft.vaultId, submission.input.original_question.operation_id, submission.number)
      + (readOnly ? '/receipt' : '/decision'); break
    case 'source-choice': path = turn(draft.vaultId, submission.input.original_question.operation_id) + '/source-choice'; break
    case 'restore': path = base + '/sources/' + encodeURIComponent(submission.captureId) + '/restore'; break
  }
  if (readOnly && submission.kind !== 'item') throw new Error('This source change needs an explicit exact retry.')
  // Recovery is account-wide. The read-only receipt endpoint verifies the original Vault.
  if (!readOnly && useWorkspaceStore.getState().activeVaultId !== draft.vaultId) {
    throw new Error('Open the original Vault before retrying this Smart Memo request.')
  }
  const response = await browserRequest<MemoSourceReceipt | MemoItemReceipt>(path,
    { method: 'POST', signal, body: JSON.stringify(submission.input), cache: 'no-store' })
  guard(); signal.throwIfAborted()
  if (submission.kind === 'item') {
    if (!('decision_id' in response) || response.decision_id !== submission.input.decision_id
      || response.turn_id !== submission.input.original_question.operation_id || response.number !== submission.number
      || response.source_id !== submission.input.original_question.source_ids[0]
      || response.decision !== submission.input.decision) throw new Error('The individual receipt could not be verified.')
  } else if (!('capture_id' in response) || !response.capture_id || !response.revision
    || (submission.kind === 'restore' && response.capture_id !== submission.captureId)
    || (submission.kind !== 'source' && response.operation_id !== submission.input.operation_id)) {
    throw new Error('The original source receipt could not be verified.')
  }
  invalidateBrowserEntities()
  const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
  guard(); signal.throwIfAborted()
  return { response, cleared }
}
