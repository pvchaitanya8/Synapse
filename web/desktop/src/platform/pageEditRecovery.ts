import { browserSessionGuard, currentBrowserSession, type BrowserDraftLease } from './browserSession'
import { draftKey, readDraft, saveDraft, saveDraftBatch, type RecoveryDraft } from './drafts'

export interface PendingPageEdit {
  entityType: 'page' | 'block'
  baseline: Record<string, unknown>
  payload: Record<string, unknown>
}
const editorId = `navigation-${crypto.randomUUID()}`

function pageDraft(userId: string, vaultId: string, pageId: string, ownerId: string,
  edit: PendingPageEdit, previous?: RecoveryDraft | null): RecoveryDraft {
  const { payload, baseline, entityType } = structuredClone(edit)
  if (typeof payload.id !== 'string' || payload.id !== baseline.id) throw new Error('The draft identity changed.')
  if (entityType === 'page' && (payload.vault_id !== vaultId || baseline.vault_id !== vaultId)) throw new Error('The draft belongs to another vault.')
  if ((entityType === 'page' && payload.id !== pageId)
    || (entityType === 'block' && (payload.page_id !== pageId || baseline.page_id !== pageId))) throw new Error('The draft belongs to another page.')
  if (payload.is_deleted || baseline.is_deleted) throw new Error('Use the restore workflow for deleted content.')
  const key = draftKey(userId, vaultId, entityType, payload.id, ownerId)
  if (previous && (previous.key !== key || previous.userId !== userId || previous.vaultId !== vaultId)) throw new Error('The draft identity changed.')
  if (previous?.workflow || previous?.operationId || previous?.pendingOperationId) throw new Error('Review the pending save before replacing this draft.')
  const original = previous?.baseline ?? baseline
  return {
    key, schemaVersion: 2, generation: crypto.randomUUID(), editorId: ownerId,
    userId, vaultId, entityType, entityId: payload.id,
    title: typeof payload.title === 'string' && payload.title.trim() ? payload.title : 'Page content',
    payload, baseline: original, baseRevision: typeof original.hlc_timestamp === 'string' ? original.hlc_timestamp : null,
    savedAt: new Date().toISOString(),
  }
}

/** The expiry lease permits this IndexedDB write only; it never authorizes a repository. */
export async function checkpointPageEdit(lease: BrowserDraftLease, vaultId: string, pageId: string,
  ownerId: string, edit: PendingPageEdit, previous: RecoveryDraft | null, isCurrent: () => boolean): Promise<RecoveryDraft> {
  const draft = pageDraft(lease.userId, vaultId, pageId, ownerId, edit, previous)
  await saveDraft(draft, previous?.generation ?? null, () => lease.isCurrent() && isCurrent(), lease.writer)
  return draft
}

/** Keep unsent values locally; approval and exact server revisions belong to Recovery. */
export async function keepPageEdits(vaultId: string, pageId: string, edits: PendingPageEdit[]): Promise<void> {
  const session = currentBrowserSession()
  if (!session) throw new Error('The workspace session changed.')
  const guard = browserSessionGuard()
  const selected = structuredClone(edits)
  const updates: Array<{ draft: RecoveryDraft; expectedGeneration: string | null }> = []
  for (const edit of selected) {
    const initial = pageDraft(session.user.id, vaultId, pageId, editorId, edit)
    const previous = await readDraft(initial.key)
    guard()
    updates.push({ expectedGeneration: previous?.generation ?? null,
      draft: pageDraft(session.user.id, vaultId, pageId, editorId, edit, previous) })
  }
  guard()
  await saveDraftBatch(updates, () => {
    try { guard(); return currentBrowserSession()?.user.id === session.user.id } catch { return false }
  })
  guard()
}
