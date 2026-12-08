import type { BrowserDraftLease } from './browserSession'
import { CollectionFormCheckpoint, type CollectionFormRecord } from './collectionFormRecovery'
import { useUnsubmittedFormCheckpoint } from './useUnsubmittedFormCheckpoint'

const create = (lease: BrowserDraftLease, vaultId: string, editorId: string) =>
  new CollectionFormCheckpoint(lease, vaultId, null, editorId)

export function useCollectionFormCheckpoint(vaultId: string | null, values: CollectionFormRecord | null,
  composing: boolean, frozen: boolean, dirty: boolean, onLeave: () => void) {
  return useUnsubmittedFormCheckpoint({ vaultId, values, composing, frozen, dirty, onLeave, create,
    entityId: values?.identity.id, prefix: 'collection-form', label: values?.baseline ? 'Collection rename' : 'New collection' })
}
