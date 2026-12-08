import { browserRequest, browserSessionGuard, currentBrowserSession } from './browserSession'
import { recoverBrowserDraft } from './browserRepository'
import { readDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue, type RecoverySnapshot } from './recoveryMerge'

export type PageVersionRecoveryReview = { page: RecoverySnapshot; version: RecoverySnapshot }
const fields = new Set(['id', 'page_id', 'title', 'content_snapshot', 'version_number', 'word_count', 'created_by', 'created_at', 'updated_at', 'hlc_timestamp', 'is_deleted'])

/** Only a submitted creation can be retried here; snapshots are never merged or recaptured. */
export function readSubmittedPageVersion(draft: RecoveryDraft): { title: string; pageId: string; snapshot: string } {
  const value = draft.payload
  if (draft.workflow || draft.entityType !== 'page_version' || draft.schemaVersion !== 2 || !draft.generation || !draft.editorId
    || !draft.operationId || draft.pendingOperationId || draft.baseRevision !== null || draft.baseline !== null
    || draft.retainedFields || draft.restore || draft.recovery || !draft.userId || !draft.vaultId
    || value.id !== draft.entityId || typeof value.page_id !== 'string' || !value.page_id
    || value.is_deleted !== false || typeof value.title !== 'string' || typeof value.content_snapshot !== 'string'
    || typeof value.hlc_timestamp !== 'string' || !/^\d{13}:\d{6}:.+$/.test(value.hlc_timestamp)
    || Object.keys(value).some(key => !fields.has(key))) {
    throw new Error('This snapshot request is read-only in this version. Export it to preserve the complete request.')
  }
  return { title: value.title, pageId: value.page_id, snapshot: value.content_snapshot }
}

export async function inspectSubmittedPageVersion(draft: RecoveryDraft): Promise<PageVersionRecoveryReview> {
  const value = readSubmittedPageVersion(draft), guard = browserSessionGuard()
  if (currentBrowserSession()?.user.id !== draft.userId) throw new Error('Sign in with the account that owns this snapshot.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || !equalRecoveryValue(stored, draft)) throw new Error('This snapshot request changed. Reopen Recovery drafts.')
  const page = await browserRequest<RecoverySnapshot>(`/recovery/page/${encodeURIComponent(value.pageId)}`)
  guard()
  if (page.state !== 'available' || !page.entity || page.entity.id !== value.pageId || page.entity.vault_id !== draft.vaultId
    || page.entity.is_deleted !== false || !page.revision || page.entity.hlc_timestamp !== page.revision) {
    throw new Error(page.state === 'deleted' ? 'The original Page is in Trash. Restore it before retrying this snapshot.' : 'The original Page is unavailable. Export or discard this request.')
  }
  const version = await browserRequest<RecoverySnapshot>(`/recovery/page_version/${encodeURIComponent(draft.entityId)}`)
  guard()
  if (version.state === 'deleted') throw new Error('This saved version was deleted. Recovery will not restore it.')
  if (!['missing', 'available'].includes(version.state)) throw new Error('The saved version could not be verified. Check access again before retrying.')
  if (version.state === 'available' && (!version.entity || version.entity.id !== draft.entityId || version.entity.page_id !== value.pageId || version.entity.is_deleted !== false)) {
    throw new Error('The saved snapshot does not match this original Page. Export or discard this request.')
  }
  return { page, version }
}

export async function retrySubmittedPageVersion(draft: RecoveryDraft): Promise<void> {
  const guard = browserSessionGuard()
  await inspectSubmittedPageVersion(draft)
  guard()
  await recoverBrowserDraft(draft)
  guard()
}
