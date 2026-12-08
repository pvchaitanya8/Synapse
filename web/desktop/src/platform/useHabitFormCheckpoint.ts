import type { BrowserDraftLease } from './browserSession'
import { useCallback, useRef } from 'react'
import type { RecoveryDraft } from './drafts'
import { HabitFormCheckpoint, type HabitFormRecord } from './habitFormRecovery'
import { useUnsubmittedFormCheckpoint } from './useUnsubmittedFormCheckpoint'

export function useHabitFormCheckpoint(vaultId: string | null, values: HabitFormRecord | null,
  composing: boolean, frozen: boolean, dirty: boolean, onLeave: () => void,
  recovered?: RecoveryDraft) {
  const seed = useRef(recovered)
  const create = useCallback((lease: BrowserDraftLease, vault: string, editorId: string) =>
    new HabitFormCheckpoint(lease, vault, seed.current ?? null, seed.current?.editorId ?? editorId), [])
  return useUnsubmittedFormCheckpoint({ vaultId, values, composing, frozen, dirty, onLeave, create, registerNavigation: !recovered,
    entityId: values?.identity.id, prefix: 'habit-form', label: values?.baseline ? 'Habit edit' : 'New habit' })
}
