import { invalidateBrowserEntities } from './browserRepository'
import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { isPendingDatabankFiling } from './capturePending'
import { draftKey, listDrafts, readDraft, saveDraft, type RecoveryDraft } from './drafts'
import { useCaptureStore } from '../store/captureStore'
import { useNotificationStore } from '../store/notificationStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CaptureItem } from '../types/workspace'

const workflow = 'capture_archive'

export async function keepCaptureArchive(source: CaptureItem, archived: boolean): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  const { vault_id: vault, user_id: user, id, hlc_timestamp: revision } = source
  const current = () => Boolean(lease?.isCurrent() && useWorkspaceStore.getState().activeVaultId === vault)
  if (!lease || user !== lease.userId || !vault || !current() || source.is_deleted || !revision
    || Boolean(source.archived_at) === archived) throw new Error('Reopen this Capture with protected drafts before changing Archive.')
  const key = draftKey(user, vault, workflow, id)
  const pending = (await listDrafts(user)).some(draft => draft.vaultId === vault && draft.operationId
    && ((draft.entityId === id && (draft.entityType === 'capture_item' || draft.workflow === workflow || draft.workflow === 'capture_tag'))
      || isPendingDatabankFiling(draft, id)))
  if (pending) throw new Error('Check the original Capture request in Recovery before changing Archive.')
  const draft: RecoveryDraft = { key, userId: user, vaultId: vault, entityId: id, entityType: workflow, workflow,
    title: archived ? 'Archive Capture' : 'Restore Capture from Archive', schemaVersion: 2, generation: crypto.randomUUID(),
    operationId: crypto.randomUUID(), baseRevision: revision, payload: { archived, expected_revision: revision },
    savedAt: new Date().toISOString() }
  await saveDraft(draft, null, current, lease.writer)
  return draft
}

type ArchiveReceipt = {
  operation_id: string
  vault_id: string
  capture_id: string
  revision: string
  expected_revision: string
  archived: boolean
}

export async function reconcileCaptureArchive(draft: RecoveryDraft, signal: AbortSignal, readOnly: boolean) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId)
    || !draft.generation || !draft.operationId || draft.schemaVersion !== 2) {
    throw new Error('Open the original protected Archive request.')
  }
  const current = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!current || current.generation !== draft.generation || current.operationId !== draft.operationId) {
    throw new Error('The protected Archive request changed. Reopen Recovery.')
  }
  const { archived, expected_revision } = current.payload
  if (typeof archived !== 'boolean' || typeof expected_revision !== 'string' || !expected_revision
    || expected_revision !== draft.baseRevision) throw new Error('The protected Archive choice could not be verified.')
  if (!readOnly && useWorkspaceStore.getState().activeVaultId !== draft.vaultId) {
    throw new Error('Open the original Vault before retrying this Archive request.')
  }
  const path = `/vaults/${encodeURIComponent(draft.vaultId)}/captures/${encodeURIComponent(draft.entityId)}/archive/${encodeURIComponent(draft.operationId)}`
  const receipt = await browserRequest<ArchiveReceipt>(path, readOnly ? { signal, cache: 'no-store' }
    : { signal, cache: 'no-store', method: 'PUT', body: JSON.stringify({ archived, expected_revision }) })
  guard(); signal.throwIfAborted()
  if (receipt.operation_id !== draft.operationId || receipt.vault_id !== draft.vaultId || receipt.capture_id !== draft.entityId
    || receipt.archived !== archived || receipt.expected_revision !== expected_revision || !receipt.revision) {
    throw new Error('The Archive acknowledgment did not match the original choice.')
  }
  invalidateBrowserEntities()
  return receipt
}

export async function refreshCaptureArchive() {
  await useCaptureStore.getState().loadCaptures()
  void useNotificationStore.getState().fetchNotifications().catch(() => undefined)
}
