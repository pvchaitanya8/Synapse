import { invalidateBrowserEntities } from './browserRepository'
import { BrowserRequestError, browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'

const workflow = 'vault_tag'
const inVault = (id: string) => useWorkspaceStore.getState().activeVaultId === id
export const missingVaultTagReceipt = 'No receipt exists for this Vault tag change.'

export type VaultTagChange =
  | { action: 'create'; name: string; expected_revision: null }
  | { action: 'rename'; name: string; expected_revision: string }
  | { action: 'delete'; expected_revision: string }

function originalChoice(draft: RecoveryDraft): VaultTagChange {
  const value = draft.payload.change
  if (value && typeof value === 'object' && 'action' in value && 'expected_revision' in value
    && value.expected_revision === draft.baseRevision) {
    if (value.action === 'delete' && typeof value.expected_revision === 'string') {
      return { action: 'delete', expected_revision: value.expected_revision }
    }
    if ('name' in value && typeof value.name === 'string') {
      if (value.action === 'create' && value.expected_revision === null) {
        return { action: 'create', name: value.name, expected_revision: null }
      }
      if (value.action === 'rename' && typeof value.expected_revision === 'string') {
        return { action: 'rename', name: value.name, expected_revision: value.expected_revision }
      }
    }
  }
  throw new Error('The original Vault tag choice could not be verified.')
}

export async function keepVaultTag(vaultId: string, tagId: string, change: VaultTagChange,
  label: string, signal: AbortSignal): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  const current = () => Boolean(lease?.isCurrent() && inVault(vaultId) && !signal.aborted)
  if (!lease || !current()) throw new Error('Unlock protected drafts in the original Vault before changing tags.')
  const key = draftKey(lease.userId, vaultId, workflow, tagId)
  if (await readDraft(key)) throw new Error('Check the original tag change in Recovery before editing this tag.')
  const draft: RecoveryDraft = { key, userId: lease.userId, vaultId, entityId: tagId, entityType: workflow, workflow,
    title: 'Vault tag change', schemaVersion: 2, generation: crypto.randomUUID(), operationId: crypto.randomUUID(),
    baseRevision: change.expected_revision, payload: { change, label }, savedAt: new Date().toISOString() }
  await saveDraft(draft, null, current, lease.writer)
  return draft
}

type Receipt = { operation_id: string; vault_id: string; tag_id: string; action: VaultTagChange['action']; revision: string }

export async function reconcileVaultTag(draft: RecoveryDraft, signal: AbortSignal, readOnly: boolean) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId)
    || !draft.generation || !draft.operationId || draft.schemaVersion !== 2) {
    throw new Error('Open the original protected Vault tag request.')
  }
  const held = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!held || held.generation !== draft.generation || held.operationId !== draft.operationId) {
    throw new Error('The original tag change has changed. Reopen Recovery.')
  }
  const choice = originalChoice(held)
  if (!readOnly && !inVault(draft.vaultId)) throw new Error('Open the original Vault before retrying this tag change.')
  const path = '/vaults/' + encodeURIComponent(draft.vaultId) + '/tags/operations/' + encodeURIComponent(draft.operationId)
  const body = choice.action === 'create' ? choice : { ...choice, tag_id: draft.entityId }
  const receipt = await browserRequest<Receipt>(path, readOnly ? { signal, cache: 'no-store' }
    : { method: 'PUT', signal, cache: 'no-store', body: JSON.stringify(body) })
  guard(); signal.throwIfAborted()
  if (receipt.operation_id !== draft.operationId || receipt.vault_id !== draft.vaultId
    || (choice.action === 'create' ? typeof receipt.tag_id !== 'string' || !receipt.tag_id : receipt.tag_id !== draft.entityId)
    || receipt.action !== choice.action || typeof receipt.revision !== 'string' || !receipt.revision) {
    throw new Error('The acknowledgment did not match the original Vault tag request.')
  }
  invalidateBrowserEntities()
}

export async function submitVaultTag(draft: RecoveryDraft, signal: AbortSignal) {
  const guard = browserSessionGuard()
  try {
    await reconcileVaultTag(draft, signal, false)
  } catch (error) {
    // A validation or revision rejection can be corrected once the original
    // identity is confirmed absent. An ambiguous response keeps that identity.
    if (error instanceof BrowserRequestError && [404, 409, 422].includes(error.status)) {
      try {
        await reconcileVaultTag(draft, signal, true)
      } catch (check) {
        guard(); signal.throwIfAborted()
        if (check instanceof BrowserRequestError && check.status === 404 && check.message === missingVaultTagReceipt
          && await removeDraft(draft.key, draft.generation)) throw error
      }
    }
    signal.throwIfAborted()
    throw new Error('The tag change could not be confirmed. Check the original request in Recovery.')
  }
}

export function vaultTagReviewLabel(draft: RecoveryDraft): string {
  try {
    const choice = originalChoice(draft)
    const label = typeof draft.payload.label === 'string' && draft.payload.label.trim() ? draft.payload.label : 'selected tag'
    if (choice.action === 'delete') return 'Delete ' + label
    if (choice.action === 'rename') return 'Rename ' + label + ' to ' + choice.name
    return 'Create ' + choice.name
  } catch {
    return 'The protected Vault tag choice is unavailable.'
  }
}

export async function refreshVaultTagList(vaultId: string) {
  if (inVault(vaultId)) await useTagStore.getState().loadTags(vaultId)
}
