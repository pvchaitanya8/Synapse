import type { Quest } from '../types/workspace'
import { browserSessionGuard, currentBrowserSession, type BrowserDraftLease } from './browserSession'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'

export type QuestCaptureIdentity = { id: string; createdAt: string; reminderId: string; operationId: string }
export type QuestCaptureValues = {
  rawTitle: string; title: string; collectionId: string | null; category: string | null
  priority: Quest['priority']; dueDate: string | null; reminderAt: string | null
  rrule: string | null; myDayDate: string | null
}
export type QuestCaptureRecord = { form: QuestCaptureValues; identity: QuestCaptureIdentity }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) }
export function newQuestCaptureIdentity(): QuestCaptureIdentity {
  return { id: crypto.randomUUID(), createdAt: new Date().toISOString(), reminderId: crypto.randomUUID(), operationId: crypto.randomUUID() }
}

/** Raw capture choices are not a sync payload and cannot be generically replayed. */
export function readQuestCapture(draft: RecoveryDraft): QuestCaptureRecord {
  const { form, identity } = draft.payload
  if (draft.workflow !== 'quest_capture' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'quest' || draft.baseRevision !== null || draft.baseline !== null
    || draft.operationId || draft.pendingOperationId || !record(form) || !record(identity)
    || identity.id !== draft.entityId || typeof identity.createdAt !== 'string' || !Number.isFinite(Date.parse(identity.createdAt))
    || !['id', 'reminderId', 'operationId'].every(key => typeof identity[key] === 'string' && uuid.test(identity[key]))
    || new Set([identity.id, identity.reminderId, identity.operationId]).size !== 3
    || Object.keys(identity).some(key => !['id', 'createdAt', 'reminderId', 'operationId'].includes(key))
    || typeof form.rawTitle !== 'string' || typeof form.title !== 'string'
    || !['none', 'low', 'medium', 'high', 'urgent'].includes(String(form.priority))
    || !['collectionId', 'category', 'dueDate', 'reminderAt', 'rrule', 'myDayDate'].every(key => form[key] === null || typeof form[key] === 'string')
    || Object.keys(form).some(key => !['rawTitle', 'title', 'collectionId', 'category', 'priority', 'dueDate', 'reminderAt', 'rrule', 'myDayDate'].includes(key))
    || Object.keys(draft.payload).some(key => !['form', 'identity'].includes(key))) {
    throw new Error('This task capture cannot be edited by this version. Export it to preserve its values.')
  }
  return structuredClone({ form, identity }) as unknown as QuestCaptureRecord
}

export async function keepQuestCapture(options: {
  userId: string; vaultId: string; editorId: string; values: QuestCaptureRecord
  previous?: RecoveryDraft | null; isCurrent: () => boolean; lease: BrowserDraftLease
}): Promise<RecoveryDraft> {
  const { userId, vaultId, editorId, values, previous, lease, isCurrent } = options
  const current = () => lease.userId === userId && lease.isCurrent() && isCurrent()
  if (!current()) throw new Error('The workspace session changed.')
  const draft: RecoveryDraft = {
    key: previous?.key ?? draftKey(userId, vaultId, 'quest', values.identity.id, editorId),
    workflow: 'quest_capture', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
    userId, vaultId, entityType: 'quest', entityId: values.identity.id,
    title: values.form.title.trim() || values.form.rawTitle.trim() || 'Untitled task capture',
    savedAt: new Date().toISOString(), baseline: null, baseRevision: null,
    payload: { form: structuredClone(values.form), identity: { ...values.identity } },
  }
  readQuestCapture(draft)
  if (previous && (previous.workflow !== 'quest_capture' || previous.userId !== userId
    || previous.vaultId !== vaultId || previous.entityId !== draft.entityId)) throw new Error('The draft belongs to another editor.')
  await saveDraft(draft, previous?.generation ?? null, current, lease.writer)
  if (!current()) throw new Error('The workspace session changed.')
  return draft
}

export function questCaptureSession(userId: string): () => void {
  const session = browserSessionGuard()
  return () => { session(); if (currentBrowserSession()?.user.id !== userId) throw new Error('The workspace session changed.') }
}
