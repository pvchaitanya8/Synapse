import { LexoRank } from 'lexorank'
import type { QuestCollection } from '../types/workspace'
import { generateInitialRank, generateRankAfter } from '../utils/lexorank'
import type { BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue } from './recoveryMerge'

export type CollectionFormIdentity = { id: string; createdAt: string; orderingIndex: string }
export type CollectionFormRecord = { name: string; identity: CollectionFormIdentity; baseline: QuestCollection | null }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:]+$/
function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) }

export function newCollectionFormIdentity(lastRank?: string): CollectionFormIdentity {
  let orderingIndex = generateInitialRank()
  if (lastRank) {
    try { orderingIndex = generateRankAfter(lastRank) } catch { /* Preserve legacy rows; new records use a valid rank. */ }
  }
  return { id: crypto.randomUUID(), createdAt: new Date().toISOString(), orderingIndex }
}

export function collectionRenameRecord(collection: QuestCollection): CollectionFormRecord {
  return { name: collection.name, baseline: structuredClone(collection),
    identity: { id: collection.id, createdAt: collection.created_at, orderingIndex: collection.ordering_index } }
}

/** Unsubmitted names remain raw strings, not server mutations or resurrection requests. */
export function readCollectionForm(draft: RecoveryDraft): CollectionFormRecord {
  const { name, identity } = draft.payload
  const baseline = draft.baseline
  if (draft.workflow !== 'collection_form' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'quest_collection' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.operationId || draft.pendingOperationId || typeof name !== 'string' || !record(identity)
    || identity.id !== draft.entityId || typeof identity.createdAt !== 'string' || !Number.isFinite(Date.parse(identity.createdAt))
    || typeof identity.orderingIndex !== 'string' || !identity.orderingIndex
    || Object.keys(identity).some(key => !['id', 'createdAt', 'orderingIndex'].includes(key))
    || Object.keys(draft.payload).some(key => !['name', 'identity'].includes(key))
    || (baseline !== null && (!record(baseline) || baseline.id !== draft.entityId || baseline.vault_id !== draft.vaultId
      || baseline.is_deleted !== false || typeof baseline.name !== 'string'
      || typeof baseline.hlc_timestamp !== 'string' || !hlc.test(baseline.hlc_timestamp)
      || baseline.hlc_timestamp !== draft.baseRevision || baseline.created_at !== identity.createdAt
      || baseline.ordering_index !== identity.orderingIndex
      || typeof baseline.updated_at !== 'string' || !Number.isFinite(Date.parse(baseline.updated_at))
      || !['icon_emoji', 'color'].every(key => baseline[key] === null || typeof baseline[key] === 'string')))
    || (baseline === null && draft.baseRevision !== null)) {
    throw new Error('This collection form cannot be edited by this version. Export it to preserve its values.')
  }
  if (baseline === null) {
    try {
      if (identity.orderingIndex.length > 128 || LexoRank.parse(identity.orderingIndex).toString() !== identity.orderingIndex) throw new Error()
    } catch { throw new Error('This new collection has an invalid ordering value. Export its form instead.') }
  }
  return structuredClone({ name, identity, baseline }) as unknown as CollectionFormRecord
}

export async function keepCollectionForm(options: {
  lease: BrowserDraftLease; vaultId: string; editorId: string; values: CollectionFormRecord
  previous?: RecoveryDraft | null; isCurrent: () => boolean
}): Promise<RecoveryDraft> {
  const { lease, vaultId, editorId, values, previous, isCurrent } = options
  const current = () => lease.isCurrent() && isCurrent()
  if (!current()) throw new Error('The workspace session changed.')
  const key = draftKey(lease.userId, vaultId, 'quest_collection', values.identity.id, editorId)
  const draft: RecoveryDraft = {
    key, workflow: 'collection_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
    userId: lease.userId, vaultId, entityType: 'quest_collection', entityId: values.identity.id,
    title: values.name.trim() || values.baseline?.name || 'New collection', savedAt: new Date().toISOString(),
    baseline: values.baseline ? { ...values.baseline } : null, baseRevision: values.baseline?.hlc_timestamp ?? null,
    payload: { name: values.name, identity: { ...values.identity } },
  }
  readCollectionForm(draft)
  if (previous) {
    const original = readCollectionForm(previous)
    if (previous.key !== key || previous.userId !== lease.userId || previous.vaultId !== vaultId
      || previous.editorId !== editorId || !equalRecoveryValue(original.identity, values.identity)
      || !equalRecoveryValue(original.baseline, values.baseline)) {
      throw new Error('Reopen the original collection form before keeping new changes.')
    }
  }
  await saveDraft(draft, previous?.generation ?? null, current, lease.writer)
  if (!current()) throw new Error('The workspace session changed.')
  return draft
}

export class CollectionFormCheckpoint extends DraftCheckpoint<CollectionFormRecord> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null = null,
    editorId = previous?.editorId ?? `collection-form-${crypto.randomUUID()}`) {
    super(lease, previous, (values, retained, current) => keepCollectionForm({ lease, vaultId, editorId,
      values, previous: retained, isCurrent: current }))
  }
}
