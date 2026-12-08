import type { QuestCollection } from '../types/workspace'
import { browserDraftLease, browserRequest, browserSessionGuard, BrowserRequestError, type BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, handoffDraft, listDrafts, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { invalidateBrowserEntities } from './browserRepository'

export type MembershipState = 'detached' | 'edited' | 'moved' | 'trashed' | 'already_member'
export interface CollectionMemberReview {
  quest_id: string; title: string; status: string; revision: string; ordering_index: string
  current_collection_id: string | null; current_collection_name: string | null; state: MembershipState
}
export interface CollectionRestoreReview {
  collection: QuestCollection; deletion_batch_id: string | null; history: 'recorded' | 'legacy_unknown'
  memberships: CollectionMemberReview[]; next_cursor: string | null
}
export interface CollectionRestoreForm {
  collectionId: string; title: string; revision: string; deletionBatchId: string | null; selectedIds: string[]
}
export interface CollectionRestoreRequest {
  operation_id: string; expected_revision: string; deletion_batch_id: string | null
  memberships: Array<{ quest_id: string; expected_revision: string; expected_collection_id: string | null }>
}
interface Receipt { operation_id: string; collection_id: string; restored_revision: string; reattached_quest_ids: string[] }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]+$/
const states: MembershipState[] = ['detached', 'edited', 'moved', 'trashed', 'already_member']
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) }
function optionalUuid(value: unknown): value is string | null { return value === null || typeof value === 'string' && uuid.test(value) }
function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 1000 || value.some(item => typeof item !== 'string' || !uuid.test(item)) || new Set(value).size !== value.length) {
    throw new Error('Review up to 1,000 distinct task memberships per restore. Other tasks remain in their current locations.')
  }
  return value.map(item => String(item))
}
function leaseFor(draft?: RecoveryDraft) {
  const lease = browserDraftLease()
  if (!lease || !lease.isCurrent() || draft && draft.userId !== lease.userId) throw new Error('Open the account that owns this collection restore.')
  return lease
}
const root = (vaultId: string, id: string) => `/vaults/${encodeURIComponent(vaultId)}/quest-collection-restores/${encodeURIComponent(id)}`
function operationKey(userId: string, vaultId: string, id: string) { return draftKey(userId, vaultId, 'quest_collection', id, 'quest-collection-restore-operation') }

export function readCollectionRestoreForm(draft: RecoveryDraft): CollectionRestoreForm {
  const value = draft.payload
  if (draft.workflow !== 'quest_collection_restore_form' || draft.schemaVersion !== 2 || !draft.generation || !draft.editorId
    || draft.entityType !== 'quest_collection' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.operationId || draft.pendingOperationId || typeof value.title !== 'string' || typeof value.revision !== 'string'
    || !hlc.test(value.revision) || value.revision !== draft.baseRevision || !optionalUuid(value.deletionBatchId)
    || Object.keys(value).some(key => !['title', 'revision', 'deletionBatchId', 'selectedIds'].includes(key))) {
    throw new Error('This collection restore preview cannot be read. Export it from Recovery drafts instead of replaying it.')
  }
  return { collectionId: draft.entityId, title: value.title, revision: value.revision,
    deletionBatchId: value.deletionBatchId, selectedIds: ids(value.selectedIds) }
}

export class CollectionRestoreCheckpoint extends DraftCheckpoint<CollectionRestoreForm> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null, editorId: string) {
    super(lease, previous, async (value, retained, isCurrent) => {
      if (retained) readCollectionRestoreForm(retained)
      const draft: RecoveryDraft = { workflow: 'quest_collection_restore_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
        key: draftKey(lease.userId, vaultId, 'quest_collection', value.collectionId, editorId), userId: lease.userId,
        vaultId, entityType: 'quest_collection', entityId: value.collectionId, title: value.title,
        baseRevision: value.revision, baseline: null,
        payload: { title: value.title, revision: value.revision, deletionBatchId: value.deletionBatchId, selectedIds: [...value.selectedIds] },
        savedAt: new Date().toISOString() }
      readCollectionRestoreForm(draft)
      if (retained && (retained.key !== draft.key || retained.userId !== draft.userId || retained.vaultId !== vaultId || retained.entityId !== draft.entityId)) {
        throw new Error('Reopen the original collection restore preview before editing it.')
      }
      await saveDraft(draft, retained?.generation ?? null, () => lease.isCurrent() && isCurrent(), lease.writer)
      return draft
    })
  }
}

export async function pendingCollectionRestore(vaultId: string, collectionId: string): Promise<RecoveryDraft | undefined> {
  const lease = leaseFor(), guard = browserSessionGuard()
  const pending = await readDraft(operationKey(lease.userId, vaultId, collectionId))
  guard()
  if (pending) {
    if (pending.userId !== lease.userId || pending.vaultId !== vaultId || pending.entityId !== collectionId) throw new Error('This original restore belongs to another context.')
    readCollectionRestoreOperation(pending); return pending
  }
  const drafts = await listDrafts(lease.userId)
  guard()
  return drafts.filter(draft => draft.workflow === 'quest_collection_restore_form' && draft.vaultId === vaultId && draft.entityId === collectionId)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0]
}

export async function loadCollectionRestore(vaultId: string, collectionId: string, signal: AbortSignal, after?: string, revision?: string) {
  const guard = browserSessionGuard(), query = new URLSearchParams()
  if (after) query.set('after', after)
  if (revision) query.set('expected_revision', revision)
  const result = await browserRequest<CollectionRestoreReview>(`${root(vaultId, collectionId)}/review?${query}`, { signal, cache: 'no-store' })
  guard()
  if (result.collection?.id !== collectionId || result.collection.vault_id !== vaultId || !result.collection.is_deleted
    || typeof result.collection.name !== 'string' || !hlc.test(result.collection.hlc_timestamp)
    || !optionalUuid(result.deletion_batch_id) || !optionalUuid(result.next_cursor)
    || !['recorded', 'legacy_unknown'].includes(result.history) || (result.history === 'recorded') !== (result.deletion_batch_id !== null)
    || !Array.isArray(result.memberships) || result.memberships.length > 100
    || new Set(result.memberships.map(row => row.quest_id)).size !== result.memberships.length
    || result.memberships.some(row => !uuid.test(row.quest_id) || !hlc.test(row.revision) || typeof row.title !== 'string'
      || typeof row.status !== 'string' || typeof row.ordering_index !== 'string' || !optionalUuid(row.current_collection_id)
      || row.current_collection_name !== null && typeof row.current_collection_name !== 'string' || !states.includes(row.state))
    || result.history === 'legacy_unknown' && result.memberships.length > 0) {
    throw new Error('The current collection review could not be verified. Nothing was restored.')
  }
  return result
}

export function collectionRestoreRequest(form: CollectionRestoreForm, review: CollectionRestoreReview): CollectionRestoreRequest {
  if (form.collectionId !== review.collection.id || form.deletionBatchId !== review.deletion_batch_id || form.revision !== review.collection.hlc_timestamp) {
    throw new Error('The collection changed. Review the current deletion before restoring.')
  }
  const rows = new Map(review.memberships.map(row => [row.quest_id, row]))
  return { operation_id: crypto.randomUUID(), expected_revision: review.collection.hlc_timestamp, deletion_batch_id: review.deletion_batch_id,
    memberships: ids(form.selectedIds).sort().map(id => {
      const row = rows.get(id)
      if (!row) throw new Error('Load and review every selected task, or remove its unavailable choice before restoring.')
      if (row.state === 'trashed' || row.state === 'already_member') throw new Error('A selected task cannot be moved by this restore. Refresh its review.')
      return { quest_id: id, expected_revision: row.revision, expected_collection_id: row.current_collection_id }
    }) }
}

export function readCollectionRestoreOperation(draft: RecoveryDraft): CollectionRestoreRequest {
  if (draft.workflow !== 'quest_collection_restore_operation' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'quest_collection' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || typeof draft.payload.body !== 'string' || !['pending', 'rejected'].includes(String(draft.payload.outcome))) {
    throw new Error('This original restore request cannot be verified. Export it from Recovery drafts.')
  }
  let value: unknown
  try { value = JSON.parse(draft.payload.body) } catch { throw new Error('This original restore request cannot be read. Export it from Recovery drafts.') }
  if (!record(value) || typeof value.operation_id !== 'string' || !uuid.test(value.operation_id) || value.operation_id !== draft.operationId
    || typeof value.expected_revision !== 'string' || !hlc.test(value.expected_revision) || value.expected_revision !== draft.baseRevision
    || !optionalUuid(value.deletion_batch_id) || !Array.isArray(value.memberships) || value.memberships.length > 1000
    || Object.keys(value).some(key => !['operation_id', 'expected_revision', 'deletion_batch_id', 'memberships'].includes(key))) {
    throw new Error('This original restore request is incomplete. Export it from Recovery drafts.')
  }
  const memberships = value.memberships.map(row => {
    if (!record(row) || typeof row.quest_id !== 'string' || !uuid.test(row.quest_id) || typeof row.expected_revision !== 'string'
      || !hlc.test(row.expected_revision) || !optionalUuid(row.expected_collection_id)
      || Object.keys(row).some(key => !['quest_id', 'expected_revision', 'expected_collection_id'].includes(key))) throw new Error('This original membership choice is incomplete.')
    return { quest_id: row.quest_id, expected_revision: row.expected_revision, expected_collection_id: row.expected_collection_id }
  })
  ids(memberships.map(row => row.quest_id))
  return { operation_id: value.operation_id, expected_revision: value.expected_revision, deletion_batch_id: value.deletion_batch_id, memberships }
}

export async function stageCollectionRestore(raw: RecoveryDraft, review: CollectionRestoreReview) {
  const lease = leaseFor(raw), form = readCollectionRestoreForm(raw), body = collectionRestoreRequest(form, review)
  const operation: RecoveryDraft = { ...raw, key: operationKey(lease.userId, raw.vaultId, raw.entityId),
    workflow: 'quest_collection_restore_operation', editorId: undefined, generation: crypto.randomUUID(),
    operationId: body.operation_id, payload: { body: JSON.stringify(body), outcome: 'pending' }, savedAt: new Date().toISOString() }
  readCollectionRestoreOperation(operation)
  await handoffDraft(raw, operation, lease.isCurrent)
  browserSessionGuard()()
  return operation
}

export async function submitCollectionRestore(draft: RecoveryDraft) {
  const lease = leaseFor(draft), guard = browserSessionGuard(), body = readCollectionRestoreOperation(draft)
  if (draft.key !== operationKey(lease.userId, draft.vaultId, draft.entityId) || draft.payload.outcome !== 'pending') throw new Error('Review the changed collection before submitting a new restore.')
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body || current.payload.outcome !== 'pending') {
    throw new Error('A newer restore record exists. Reopen Recovery drafts before continuing.')
  }
  let receipt: Receipt
  try {
    receipt = await browserRequest<Receipt>(root(draft.vaultId, draft.entityId), { method: 'POST', body: String(draft.payload.body) })
    guard()
  } catch (error) {
    guard()
    if (error instanceof BrowserRequestError && [409, 422].includes(error.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, lease.isCurrent, lease.writer)
    }
    throw error
  }
  if (receipt.operation_id !== body.operation_id || receipt.collection_id !== draft.entityId || !hlc.test(receipt.restored_revision)
    || !Array.isArray(receipt.reattached_quest_ids) || receipt.reattached_quest_ids.length !== body.memberships.length
    || new Set(receipt.reattached_quest_ids).size !== body.memberships.length
    || receipt.reattached_quest_ids.some(id => !body.memberships.some(row => row.quest_id === id))) {
    throw new Error('The acknowledgment could not be verified. Check this same original restore before changing its choices.')
  }
  // Retire both the five-second snapshot and reads started before this commit.
  // Refreshes must observe the acknowledged memberships, never the old Trash.
  invalidateBrowserEntities()
  let cleanupWarning: string | null = null
  try {
    if (!await removeDraft(draft.key, draft.generation)) cleanupWarning = 'The restore was acknowledged, but a newer recovery record remains. Reopen Recovery drafts.'
    guard()
  } catch { guard(); cleanupWarning = 'The restore was acknowledged, but its recovery record could not be cleared. Checking it again uses the same original request.' }
  return { receipt, cleanupWarning }
}

export async function reopenRejectedCollectionRestore(draft: RecoveryDraft): Promise<RecoveryDraft> {
  const lease = leaseFor(draft), guard = browserSessionGuard(), body = readCollectionRestoreOperation(draft)
  if (draft.payload.outcome !== 'rejected') throw new Error('Check the original restore before changing its choices.')
  const editorId = `collection-restore-${crypto.randomUUID()}`
  const next: RecoveryDraft = { ...draft, workflow: 'quest_collection_restore_form', operationId: undefined,
    key: draftKey(lease.userId, draft.vaultId, 'quest_collection', draft.entityId, editorId),
    editorId, generation: crypto.randomUUID(),
    payload: { title: draft.title, revision: body.expected_revision, deletionBatchId: body.deletion_batch_id, selectedIds: body.memberships.map(row => row.quest_id) } }
  readCollectionRestoreForm(next)
  await handoffDraft(draft, next, lease.isCurrent)
  guard()
  return next
}
