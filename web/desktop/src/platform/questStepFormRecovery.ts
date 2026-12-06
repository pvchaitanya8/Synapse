import { LexoRank } from 'lexorank'
import { generateInitialRank, generateRankAfter } from '../utils/lexorank'
import type { BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue } from './recoveryMerge'

export type QuestStepIdentity = { id: string; createdAt: string; orderingIndex: string }
export type QuestStepForm = { title: string; questId: string; identity: QuestStepIdentity }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function newQuestStepIdentity(lastRank?: string): QuestStepIdentity {
  return { id: crypto.randomUUID(), createdAt: new Date().toISOString(),
    orderingIndex: lastRank ? generateRankAfter(lastRank) : generateInitialRank() }
}

export function readQuestStepForm(draft: RecoveryDraft): QuestStepForm {
  const { title, questId, identity } = draft.payload
  if (draft.workflow !== 'quest_step_form' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'quest_subtask' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.baseline !== null || draft.baseRevision !== null || draft.operationId || draft.pendingOperationId
    || typeof title !== 'string' || typeof questId !== 'string' || !uuid.test(questId)
    || !record(identity) || identity.id !== draft.entityId || typeof identity.createdAt !== 'string'
    || !Number.isFinite(Date.parse(identity.createdAt)) || typeof identity.orderingIndex !== 'string'
    || identity.orderingIndex.length > 128 || Object.keys(identity).some(key => !['id', 'createdAt', 'orderingIndex'].includes(key))
    || Object.keys(draft.payload).some(key => !['title', 'questId', 'identity'].includes(key))) {
    throw new Error('This step form cannot be edited by this version. Export it to preserve its values.')
  }
  try { if (LexoRank.parse(identity.orderingIndex).toString() !== identity.orderingIndex) throw new Error() }
  catch { throw new Error('This step form has an invalid ordering value. Export it instead.') }
  return structuredClone({ title, questId, identity }) as QuestStepForm
}

export async function keepQuestStepForm(options: {
  lease: BrowserDraftLease; vaultId: string; editorId: string; values: QuestStepForm
  previous?: RecoveryDraft | null; isCurrent: () => boolean
}): Promise<RecoveryDraft> {
  const { lease, vaultId, editorId, values, previous, isCurrent } = options
  const current = () => lease.isCurrent() && isCurrent()
  if (!current()) throw new Error('The workspace session changed.')
  const key = draftKey(lease.userId, vaultId, 'quest_subtask', values.identity.id, editorId)
  const draft: RecoveryDraft = { key, workflow: 'quest_step_form', schemaVersion: 2, generation: crypto.randomUUID(),
    editorId, userId: lease.userId, vaultId, entityType: 'quest_subtask', entityId: values.identity.id,
    title: values.title.trim() || 'New task step', savedAt: new Date().toISOString(), baseline: null, baseRevision: null,
    payload: structuredClone(values) }
  readQuestStepForm(draft)
  if (previous) {
    const original = readQuestStepForm(previous)
    if (previous.key !== key || previous.userId !== lease.userId || previous.vaultId !== vaultId
      || previous.editorId !== editorId || original.questId !== values.questId || !equalRecoveryValue(original.identity, values.identity)) {
      throw new Error('Reopen the original step form before keeping new changes.')
    }
  }
  await saveDraft(draft, previous?.generation ?? null, current, lease.writer)
  if (!current()) throw new Error('The workspace session changed.')
  return draft
}

export class QuestStepFormCheckpoint extends DraftCheckpoint<QuestStepForm> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null = null,
    editorId = previous?.editorId ?? `quest-step-form-${crypto.randomUUID()}`) {
    super(lease, previous, (values, retained, current) => keepQuestStepForm({ lease, vaultId, editorId,
      values, previous: retained, isCurrent: current }))
  }
}
