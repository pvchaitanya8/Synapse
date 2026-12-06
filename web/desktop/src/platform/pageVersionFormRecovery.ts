import { browserRequest, browserSessionGuard, currentBrowserSession, type BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, listDrafts, readDraft, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue, type RecoverySnapshot } from './recoveryMerge'

export type PageVersionIdentity = { id: string; createdAt: string }
export type PageVersionForm = { title: string; pageId: string; identity: PageVersionIdentity }
export type PageVersionFormReview = { form: PageVersionForm; page: RecoverySnapshot; pending?: RecoveryDraft }
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function newPageVersionIdentity(): PageVersionIdentity { return { id: crypto.randomUUID(), createdAt: new Date().toISOString() } }

/** Raw input is not a snapshot and cannot be sent through generic recovery. */
export function readPageVersionForm(draft: RecoveryDraft): PageVersionForm {
  const { title, pageId, identity } = draft.payload
  if (draft.workflow !== 'page_version_form' || draft.schemaVersion !== 2 || !draft.generation || !draft.editorId
    || draft.entityType !== 'page_version' || !draft.userId || !draft.vaultId || !draft.entityId
    || draft.operationId || draft.pendingOperationId || draft.baseline !== null || draft.baseRevision !== null
    || typeof title !== 'string' || typeof pageId !== 'string' || !pageId || !record(identity)
    || identity.id !== draft.entityId || typeof identity.createdAt !== 'string' || !Number.isFinite(Date.parse(identity.createdAt))
    || Object.keys(identity).some(key => !['id', 'createdAt'].includes(key))
    || Object.keys(draft.payload).some(key => !['title', 'pageId', 'identity'].includes(key))
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'page_version', draft.entityId, draft.editorId)) {
    throw new Error('This version form cannot be resumed by this version. Export it to preserve its values.')
  }
  return structuredClone({ title, pageId, identity }) as PageVersionForm
}

export class PageVersionFormCheckpoint extends DraftCheckpoint<PageVersionForm> {
  constructor(lease: BrowserDraftLease, vaultId: string, editorId: string, previous: RecoveryDraft | null = null) {
    if (previous) {
      readPageVersionForm(previous)
      if (previous.userId !== lease.userId || previous.vaultId !== vaultId || previous.editorId !== editorId) throw new Error('Open the original version form before editing.')
    }
    super(lease, previous, async (values, retained, current) => {
      const draft: RecoveryDraft = { workflow: 'page_version_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
        key: draftKey(lease.userId, vaultId, 'page_version', values.identity.id, editorId), userId: lease.userId, vaultId,
        entityType: 'page_version', entityId: values.identity.id, title: values.title.trim().slice(0, 100) || 'New page version',
        baseline: null, baseRevision: null, payload: structuredClone(values), savedAt: new Date().toISOString() }
      readPageVersionForm(draft)
      if (retained) {
        const original = readPageVersionForm(retained)
        if (retained.key !== draft.key || original.pageId !== values.pageId || !equalRecoveryValue(original.identity, values.identity)) {
          throw new Error('Keep this version form in its original Page and identity.')
        }
      }
      await saveDraft(draft, retained?.generation ?? null, current, lease.writer)
      if (!current()) throw new Error('The workspace session changed.')
      return draft
    })
  }
}

export async function inspectPageVersionForm(draft: RecoveryDraft): Promise<PageVersionFormReview> {
  const form = readPageVersionForm(draft), guard = browserSessionGuard()
  if (currentBrowserSession()?.user.id !== draft.userId) throw new Error('Sign in with the account that owns this version form.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || !equalRecoveryValue(stored, draft)) throw new Error('This version form changed. Reopen Recovery drafts.')
  const page = await browserRequest<RecoverySnapshot>(`/recovery/page/${encodeURIComponent(form.pageId)}`)
  guard()
  if (page.state !== 'available' || !page.entity || page.entity.id !== form.pageId || page.entity.vault_id !== draft.vaultId
    || page.entity.is_deleted !== false || !page.revision || page.entity.hlc_timestamp !== page.revision) {
    throw new Error(page.state === 'deleted' ? 'The original Page is in Trash. Restore it there before resuming this title.' : 'The original Page is unavailable. Export or discard this title.')
  }
  const drafts = await listDrafts(draft.userId)
  guard()
  const pending = drafts.find(item => item.key !== draft.key && item.entityType === 'page_version' && item.entityId === draft.entityId
    && item.vaultId === draft.vaultId && Boolean(item.operationId || item.pendingOperationId))
  return { form, page, pending }
}
