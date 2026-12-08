import type { BrowserDraftLease } from './browserSession'
import { QuestStepFormCheckpoint, type QuestStepForm } from './questStepFormRecovery'
import { useUnsubmittedFormCheckpoint } from './useUnsubmittedFormCheckpoint'

const create = (lease: BrowserDraftLease, vaultId: string, editorId: string) =>
  new QuestStepFormCheckpoint(lease, vaultId, null, editorId)

export function useQuestStepFormCheckpoint(vaultId: string | null, values: QuestStepForm | null,
  composing: boolean, frozen: boolean, dirty: boolean, onLeave: () => void) {
  return useUnsubmittedFormCheckpoint({ vaultId, values, composing, frozen, dirty, onLeave, create,
    entityId: values?.identity.id, prefix: 'quest-step-form', label: 'New task step' })
}
