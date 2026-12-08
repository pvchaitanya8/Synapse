import { invalidateBrowserEntities } from './browserRepository'
import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { pendingCaptureArchive } from './capturePending'
import { draftKey, readDraft, saveDraft, type RecoveryDraft } from './drafts'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'

const workflow = 'capture_tag'
const inVault = (id: string) => useWorkspaceStore.getState().activeVaultId === id

export type CaptureTagChange =
  | { action: 'assign'; tag_id: string }
  | { action: 'remove'; link_id: string }
  | { action: 'create'; name: string; color: string }

function choiceFrom(value: unknown): CaptureTagChange {
  if (value && typeof value === 'object' && 'action' in value) {
    if (value.action === 'assign' && 'tag_id' in value && typeof value.tag_id === 'string') {
      return { action: 'assign', tag_id: value.tag_id }
    }
    if (value.action === 'remove' && 'link_id' in value && typeof value.link_id === 'string') {
      return { action: 'remove', link_id: value.link_id }
    }
    if (value.action === 'create' && 'name' in value && typeof value.name === 'string'
      && 'color' in value && typeof value.color === 'string') {
      return { action: 'create', name: value.name, color: value.color }
    }
  }
  throw new Error('The original Capture tag choice could not be verified.')
}

export async function keepCaptureTag(vaultId: string, captureId: string, change: CaptureTagChange,
  label: string, signal: AbortSignal): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  const current = () => Boolean(lease?.isCurrent() && inVault(vaultId) && !signal.aborted)
  if (!lease || !current()) throw new Error('Unlock protected drafts in the original Vault before changing tags.')
  const userId = lease.userId
  const key = draftKey(userId, vaultId, workflow, captureId)
  if (await readDraft(key) || await pendingCaptureArchive(userId, vaultId, captureId)) {
    throw new Error('Check the original Capture request in Recovery before changing tags.')
  }
  const draft: RecoveryDraft = { key, userId, vaultId, entityId: captureId, entityType: workflow, workflow,
    title: 'Capture tag change', schemaVersion: 2, generation: crypto.randomUUID(), operationId: crypto.randomUUID(),
    baseRevision: null, payload: { change, label }, savedAt: new Date().toISOString() }
  await saveDraft(draft, null, current, lease.writer)
  return draft
}

type Receipt = { operation_id: string; vault_id: string; capture_id: string; action: CaptureTagChange['action'] }

export async function reconcileCaptureTag(draft: RecoveryDraft, signal: AbortSignal, readOnly: boolean) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId)
    || !draft.generation || !draft.operationId || draft.schemaVersion !== 2) {
    throw new Error('Open the original protected tag request.')
  }
  const held = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!held || held.generation !== draft.generation || held.operationId !== draft.operationId) {
    throw new Error('The protected tag request changed. Reopen Recovery.')
  }
  const choice = choiceFrom(held.payload.change)
  const path = '/vaults/' + encodeURIComponent(draft.vaultId) + '/captures/' + encodeURIComponent(draft.entityId)
    + '/tags/' + encodeURIComponent(draft.operationId)
  if (readOnly) {
    const receipt = await browserRequest<Receipt>(path, { signal, cache: 'no-store' })
    if (receipt.operation_id !== draft.operationId || receipt.vault_id !== draft.vaultId
      || receipt.capture_id !== draft.entityId || receipt.action !== choice.action) {
      throw new Error('The acknowledgment did not match the original Capture tag request.')
    }
  } else {
    if (!inVault(draft.vaultId)) throw new Error('Open the original Vault before retrying this tag request.')
    await browserRequest<void>(path, { method: 'PUT', signal, cache: 'no-store', body: JSON.stringify(choice) })
  }
  guard(); signal.throwIfAborted()
  invalidateBrowserEntities()
}

export function captureTagReviewLabel(draft: RecoveryDraft): string {
  const label = typeof draft.payload.label === 'string' && draft.payload.label.trim() ? draft.payload.label : 'selected Vault tag'
  try {
    const action = choiceFrom(draft.payload.change).action
    return (action === 'create' ? 'Create and apply ' : action === 'assign' ? 'Apply ' : 'Remove ') + label
  } catch {
    return 'The protected tag choice is unavailable.'
  }
}

export async function refreshCaptureTags(vaultId: string, captureId: string) {
  if (!inVault(vaultId)) return
  const { loadTags, loadEntityTagsForEntity } = useTagStore.getState()
  await Promise.all([loadTags(vaultId), loadEntityTagsForEntity('q_card', captureId)])
}
