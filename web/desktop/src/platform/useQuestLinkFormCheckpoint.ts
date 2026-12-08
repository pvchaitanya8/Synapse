import type { BrowserDraftLease } from './browserSession'
import { QuestLinkFormCheckpoint, type QuestLinkForm } from './questLinkFormRecovery'
import { useUnsubmittedFormCheckpoint } from './useUnsubmittedFormCheckpoint'

const create = (lease: BrowserDraftLease, vaultId: string, editorId: string) =>
  new QuestLinkFormCheckpoint(lease, vaultId, null, editorId)

export function useQuestLinkFormCheckpoint(vaultId: string | null, values: QuestLinkForm | null,
  frozen: boolean, onLeave: () => void) {
  return useUnsubmittedFormCheckpoint({ vaultId, values, composing: false, frozen, dirty: values !== null,
    onLeave, create, entityId: values?.identity.id, prefix: 'quest-link-form', label: 'Task link selection' })
}
