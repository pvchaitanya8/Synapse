import { browserRequest, browserSessionGuard, currentBrowserSession } from './browserSession'
import { invalidateBrowserEntities, nextBrowserRevision } from './browserRepository'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue } from './recoveryMerge'
import { buildPageRestoreOperation, readRestoreSnapshot, type PageRestoreOperation, type PageRestorePreview } from './pageRestoreOperation'

export type PageRestoreReview =
  | { state: 'acknowledged'; preview?: null; conflict?: false }
  | { state: 'unavailable'; reason: string; preview?: null }
  | { state: 'review'; preview: PageRestorePreview; conflict: boolean }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const operationFields = new Set(['schema_version', 'page_id', 'vault_id', 'source_version_id', 'source_snapshot', 'request'])
const versionFields = new Set(['id', 'page_id', 'version_number', 'title', 'content_snapshot', 'word_count', 'created_by', 'hlc_timestamp', 'is_deleted', 'created_at', 'updated_at', '_page_restore'])
const blockFields = new Set(['id', 'page_id', 'block_type', 'content', 'content_hash', 'ordering_index', 'properties', 'hlc_timestamp', 'is_deleted', 'created_at', 'updated_at'])
const metadataFields = new Set(['version', 'page_id', 'page_hlc', 'source_version_id', 'source_hlc', 'block_revisions'])

/** Unfamiliar drafts remain exportable, never guessed into an executable operation. */
export function readPageRestoreDraft(draft: RecoveryDraft): PageRestoreOperation {
  const value = draft.payload, request = value.request
  if (draft.workflow !== 'page_restore' || draft.entityType !== 'page' || draft.schemaVersion !== 2
    || !draft.generation || !draft.operationId || draft.pendingOperationId || draft.restore || draft.recovery
    || !draft.userId || !draft.vaultId || value.schema_version !== 1 || value.page_id !== draft.entityId
    || value.vault_id !== draft.vaultId || typeof value.source_version_id !== 'string'
    || typeof value.source_snapshot !== 'string' || Object.keys(value).some(key => !operationFields.has(key))
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'page_restore', draft.entityId)
    || !record(request) || request.atomic !== true || request.operation_id !== draft.operationId
    || Object.keys(request).some(key => !['atomic', 'operation_id', 'items'].includes(key))
    || !Array.isArray(request.items) || !request.items.length || request.items.length > 10001) {
    throw new Error('This restore request is read-only. Export it to preserve all fields.')
  }
  const root: unknown = request.items[0]
  if (!record(root) || !record(root.payload) || !record(root.payload._page_restore)
    || root.entity_type !== 'page_version' || root.operation !== 'RESTORE_PAGE' || root.expected_hlc !== null
    || root.payload.page_id !== draft.entityId || root.payload._page_restore.page_id !== draft.entityId
    || root.payload._page_restore.source_version_id !== value.source_version_id
    || root.payload._page_restore.page_hlc !== draft.baseRevision || root.payload._page_restore.version !== 1
    || Object.keys(root.payload).some(key => !versionFields.has(key))
    || Object.keys(root.payload._page_restore).some(key => !metadataFields.has(key))) {
    throw new Error('The original restore context is incomplete. Export this request.')
  }
  if (!readRestoreSnapshot(value.source_snapshot, draft.entityId).supported) throw new Error('The original snapshot is read-only. Export it before discarding.')
  const ids = new Set<string>()
  for (const item of request.items) {
    if (!record(item) || typeof item.id !== 'string' || !item.id || ids.has(item.id)
      || typeof item.entity_id !== 'string' || typeof item.hlc_timestamp !== 'string'
      || !/^\d{13}:\d{6}:[^:\s]+$/.test(item.hlc_timestamp)
      || !record(item.payload) || item.payload.id !== item.entity_id || item.payload.page_id !== draft.entityId
      || item !== root && Object.keys(item.payload).some(key => !blockFields.has(key))
      || item !== root && (item.entity_type !== 'block' || !['UPSERT', 'DELETE'].includes(String(item.operation)))
      || Object.keys(item).some(key => !['id', 'entity_type', 'entity_id', 'operation', 'expected_hlc', 'hlc_timestamp', 'payload'].includes(key))) {
      throw new Error('This restore request cannot be safely retried. Export the complete request.')
    }
    ids.add(item.id)
  }
  return structuredClone(value) as unknown as PageRestoreOperation
}

function ownership(userId?: string): () => void {
  const guard = browserSessionGuard(), owner = currentBrowserSession()?.user.id
  if (!owner || userId && userId !== owner) throw new Error('Sign in with the account that owns this restore.')
  return () => { guard(); if (currentBrowserSession()?.user.id !== owner) throw new Error('The workspace session changed.') }
}

async function retained(draft: RecoveryDraft, guard: () => void): Promise<PageRestoreOperation> {
  guard()
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || !equalRecoveryValue(stored, draft)) throw new Error('This restore record changed. Reopen Recovery drafts.')
  return readPageRestoreDraft(draft)
}

export async function loadPageRestorePreview(pageId: string, versionId: string, vaultId: string): Promise<PageRestorePreview> {
  const guard = ownership()
  const preview = await browserRequest<PageRestorePreview>(`/pages/${encodeURIComponent(pageId)}/versions/${encodeURIComponent(versionId)}/restore-preview`)
  guard()
  if (preview.page.id !== pageId || preview.page.vault_id !== vaultId || preview.source.id !== versionId
    || preview.source.page_id !== pageId || preview.page.is_deleted || preview.source.is_deleted) {
    throw new Error('The original Page or version is unavailable. Check access before restoring.')
  }
  return preview
}

export async function pendingPageRestore(pageId: string, vaultId: string): Promise<RecoveryDraft | undefined> {
  const guard = ownership(), userId = currentBrowserSession()!.user.id
  const draft = await readDraft(draftKey(userId, vaultId, 'page_restore', pageId))
  guard()
  return draft
}

export async function inspectPageRestore(draft: RecoveryDraft): Promise<PageRestoreReview> {
  const guard = ownership(draft.userId), operation = await retained(draft, guard)
  const review = await browserRequest<PageRestoreReview>(`/pages/${encodeURIComponent(operation.page_id)}/versions/${encodeURIComponent(operation.source_version_id)}/restore-review`, {
    method: 'POST', body: JSON.stringify(operation.request),
  })
  guard()
  if (review.state === 'review' && (review.preview.page.id !== operation.page_id
    || review.preview.page.vault_id !== operation.vault_id || review.preview.source.id !== operation.source_version_id)) {
    throw new Error('The saved restore comparison belongs to another workspace.')
  }
  if (!['review', 'acknowledged', 'unavailable'].includes(review.state)) throw new Error('The restore acknowledgment could not be verified.')
  return review
}

export async function checkpointPageRestore(preview: PageRestorePreview, previous?: RecoveryDraft): Promise<RecoveryDraft> {
  const guard = ownership(previous?.userId), userId = currentBrowserSession()!.user.id
  if (previous) {
    const original = await retained(previous, guard), status = await inspectPageRestore(previous)
    guard()
    if (status.state !== 'review') throw new Error(status.state === 'acknowledged'
      ? 'This restore was already saved. Verify its acknowledgment before preparing another.' : status.reason)
    if (original.source_snapshot !== preview.source.content_snapshot || !equalRecoveryValue(status.preview, preview)) {
      throw new Error('The Page or selected source changed. Review the latest comparison before saving.')
    }
  }
  const operation = await buildPageRestoreOperation(preview, { nextRevision: nextBrowserRevision })
  guard()
  const draft: RecoveryDraft = {
    key: draftKey(userId, operation.vault_id, 'page_restore', operation.page_id),
    userId, vaultId: operation.vault_id, entityType: 'page', entityId: operation.page_id,
    workflow: 'page_restore', schemaVersion: 2, generation: crypto.randomUUID(),
    operationId: operation.request.operation_id, title: `${preview.page.title || 'Untitled'} - restore version ${preview.source.version_number}`,
    payload: { ...operation }, baseline: { page: structuredClone(preview.page), blocks: structuredClone(preview.blocks) },
    baseRevision: preview.page.hlc_timestamp, savedAt: new Date().toISOString(),
  }
  await saveDraft(draft, previous?.generation ?? null, () => { try { guard(); return true } catch { return false } })
  guard()
  return draft
}

const sending = new Map<string, Promise<void>>()

/** A saved acknowledgment cleans up only its generation; it never republishes the old blocks. */
export async function retryPageRestore(draft: RecoveryDraft): Promise<void> {
  const key = `${draft.userId}:${draft.key}:${draft.generation}`
  const existing = sending.get(key)
  if (existing) return existing
  const task = (async () => {
    const guard = ownership(draft.userId), operation = await retained(draft, guard)
    const status = await inspectPageRestore(draft)
    guard()
    if (status.state === 'unavailable') throw new Error(status.reason)
    if (status.state === 'review') {
      if (status.conflict || status.preview.source.content_snapshot !== operation.source_snapshot) {
        throw new Error('The saved Page changed. Review the updated comparison before restoring.')
      }
      const result = await browserRequest<{ status: string; accepted: number; rejected: unknown[] }>('/sync/push', { method: 'POST', body: JSON.stringify(operation.request) })
      guard()
      if (result.status !== 'ok' || result.accepted !== operation.request.items.length
        || !Array.isArray(result.rejected) || result.rejected.length !== 0) {
        throw new Error('The complete restore was not acknowledged. The original request remains in Recovery drafts.')
      }
    }
    guard()
    invalidateBrowserEntities()
    try { await removeDraft(draft.key, draft.generation) }
    catch { guard(); throw new Error('The restore was saved, but its local record could not be cleared. Verify the acknowledgment in Recovery drafts; do not create another restore.') }
    guard()
  })()
  sending.set(key, task)
  try { await task } finally { if (sending.get(key) === task) sending.delete(key) }
}
