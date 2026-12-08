import type { BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue } from './recoveryMerge'

export type QuestLinkIdentity = { id: string; createdAt: string }
export type QuestLinkTargetType = 'page' | 'canvas' | 'calendar_event' | 'q_card'
export type QuestLinkForm = { questId: string; identity: QuestLinkIdentity
  parent: { title: string; revision: string }
  target: { type: QuestLinkTargetType; id: string; title: string; revision: string } }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]+$/
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const revision = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && hlc.test(value)

export function newQuestLinkIdentity(): QuestLinkIdentity {
  return { id: crypto.randomUUID(), createdAt: new Date().toISOString() }
}

export function readQuestLinkForm(draft: RecoveryDraft): QuestLinkForm {
  const { questId, identity, parent, target } = draft.payload
  if (draft.workflow !== 'quest_link_form' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'quest_attachment' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.baseline !== null || draft.baseRevision !== null || draft.operationId || draft.pendingOperationId || draft.linkRevisions
    || typeof questId !== 'string' || !uuid.test(questId) || !record(identity) || identity.id !== draft.entityId
    || typeof identity.createdAt !== 'string' || !Number.isFinite(Date.parse(identity.createdAt))
    || Object.keys(identity).some(key => !['id', 'createdAt'].includes(key))
    || !record(parent) || typeof parent.title !== 'string' || !revision(parent.revision)
    || Object.keys(parent).some(key => !['title', 'revision'].includes(key))
    || !record(target) || typeof target.type !== 'string' || !['page', 'canvas', 'calendar_event', 'q_card'].includes(target.type)
    || typeof target.id !== 'string' || !uuid.test(target.id) || typeof target.title !== 'string' || !revision(target.revision)
    || Object.keys(target).some(key => !['type', 'id', 'title', 'revision'].includes(key))
    || Object.keys(draft.payload).some(key => !['questId', 'identity', 'parent', 'target'].includes(key))) {
    throw new Error('This link selection cannot be reviewed by this version. Export it to preserve its values.')
  }
  return structuredClone({ questId, identity, parent, target }) as QuestLinkForm
}

export async function keepQuestLinkForm(options: {
  lease: BrowserDraftLease; vaultId: string; editorId: string; values: QuestLinkForm
  previous?: RecoveryDraft | null; isCurrent: () => boolean
}): Promise<RecoveryDraft> {
  const { lease, vaultId, editorId, values, previous, isCurrent } = options
  const current = () => lease.isCurrent() && isCurrent()
  if (!current()) throw new Error('The workspace session changed.')
  const key = draftKey(lease.userId, vaultId, 'quest_attachment', values.identity.id, editorId)
  const draft: RecoveryDraft = { key, workflow: 'quest_link_form', schemaVersion: 2, generation: crypto.randomUUID(),
    editorId, userId: lease.userId, vaultId, entityType: 'quest_attachment', entityId: values.identity.id,
    title: values.target.title || 'New task link', savedAt: new Date().toISOString(), baseline: null, baseRevision: null,
    payload: structuredClone(values) }
  readQuestLinkForm(draft)
  if (previous) {
    const original = readQuestLinkForm(previous)
    if (previous.key !== key || previous.userId !== lease.userId || previous.vaultId !== vaultId
      || previous.editorId !== editorId || original.questId !== values.questId
      || !equalRecoveryValue(original.identity, values.identity) || !equalRecoveryValue(original.parent, values.parent)) {
      throw new Error('Reopen the original link selection before keeping changes.')
    }
  }
  await saveDraft(draft, previous?.generation ?? null, current, lease.writer)
  if (!current()) throw new Error('The workspace session changed.')
  return draft
}

export class QuestLinkFormCheckpoint extends DraftCheckpoint<QuestLinkForm> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null = null,
    editorId = previous?.editorId ?? `quest-link-form-${crypto.randomUUID()}`) {
    super(lease, previous, (values, retained, current) => keepQuestLinkForm({ lease, vaultId, editorId,
      values, previous: retained, isCurrent: current }))
  }
}
