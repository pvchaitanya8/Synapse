import type { CaptureItem } from '../types/workspace'
import { browserSessionGuard, currentBrowserSession, type BrowserDraftLease } from './browserSession'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'

export interface CaptureFormValues {
  kind: 'text' | 'checklist'
  title: string
  body: string
  checklist: Array<{ id: string; text: string; done: boolean }>
  color: string
  categoryId?: string
  isPinned: boolean
  reminderAt: string
}
export interface CaptureFormRecord {
  form: CaptureFormValues
  baseline: CaptureItem | null
  identity: { id: string; createdAt: string }
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** Raw form values are not a sync payload. Never submit them through generic recovery. */
export function readCaptureForm(draft: RecoveryDraft): CaptureFormRecord {
  const { form, identity } = draft.payload
  if (draft.workflow !== 'capture_form' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'capture_item' || draft.operationId || draft.pendingOperationId
    || !record(form) || !record(identity) || identity.id !== draft.entityId
    || typeof identity.createdAt !== 'string' || !Number.isFinite(Date.parse(identity.createdAt))
    || !['text', 'checklist'].includes(String(form.kind))
    || typeof form.title !== 'string' || typeof form.body !== 'string'
    || typeof form.color !== 'string' || typeof form.isPinned !== 'boolean'
    || (form.categoryId !== undefined && (typeof form.categoryId !== 'string' || form.categoryId.length > 36))
    || typeof form.reminderAt !== 'string' || !Array.isArray(form.checklist)
    || !form.checklist.length || !form.checklist.every(item => record(item)
      && typeof item.id === 'string' && Boolean(item.id.trim()) && typeof item.text === 'string' && typeof item.done === 'boolean'
      && Object.keys(item).every(key => ['id', 'text', 'done'].includes(key)))
    || new Set(form.checklist.map(item => item.id)).size !== form.checklist.length
    || Object.keys(form).some(key => !['kind', 'title', 'body', 'checklist', 'color', 'categoryId', 'isPinned', 'reminderAt'].includes(key))
    || Object.keys(identity).some(key => !['id', 'createdAt'].includes(key))
    || Object.keys(draft.payload).some(key => !['form', 'identity'].includes(key))) {
    throw new Error('This form draft cannot be edited by this version. Export it to preserve its values.')
  }
  const baseline = draft.baseline
  if (baseline !== null && (!record(baseline) || baseline.id !== draft.entityId
    || baseline.vault_id !== draft.vaultId || baseline.user_id !== draft.userId
    || baseline.is_deleted || typeof baseline.hlc_timestamp !== 'string'
    || baseline.hlc_timestamp !== draft.baseRevision || typeof baseline.body !== 'string'
    || typeof baseline.title !== 'string'
    || (baseline.kind !== undefined && !['text', 'checklist'].includes(String(baseline.kind))))) {
    throw new Error('The original capture is not valid for recovery. Export the draft instead.')
  }
  if (baseline === null && draft.baseRevision !== null) throw new Error('The form draft has an invalid original revision.')
  // Runtime checks above preserve raw strings and ordered rows, including incomplete dates.
  return structuredClone({ form, identity, baseline }) as unknown as CaptureFormRecord
}

export async function keepCaptureForm(options: {
  userId: string; vaultId: string; editorId: string; values: CaptureFormRecord
  previous?: RecoveryDraft | null; isCurrent: () => boolean
  lease?: BrowserDraftLease
}): Promise<RecoveryDraft> {
  const { userId, vaultId, editorId, values, previous, isCurrent } = options
  const guard = browserSessionGuard()
  const current = () => {
    if (options.lease) return options.lease.userId === userId && options.lease.isCurrent() && isCurrent()
    try { guard(); return isCurrent() && currentBrowserSession()?.user.id === userId } catch { return false }
  }
  if (!current()) throw new Error('The workspace session changed.')
  const draft: RecoveryDraft = {
    key: previous?.key ?? draftKey(userId, vaultId, 'capture_item', values.identity.id, editorId),
    workflow: 'capture_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
    userId, vaultId, entityType: 'capture_item', entityId: values.identity.id,
    title: values.form.title.trim() || 'Untitled capture', savedAt: new Date().toISOString(),
    baseline: values.baseline ? { ...values.baseline } : null,
    baseRevision: values.baseline?.hlc_timestamp ?? null,
    payload: { form: structuredClone(values.form), identity: { ...values.identity } },
  }
  readCaptureForm(draft)
  if (previous && (previous.workflow !== 'capture_form' || previous.userId !== userId
    || previous.vaultId !== vaultId || previous.entityId !== draft.entityId)) {
    throw new Error('The draft belongs to another editor.')
  }
  await saveDraft(draft, previous?.generation ?? null, current, options.lease?.writer)
  if (!current()) throw new Error('The workspace session changed.')
  return draft
}
