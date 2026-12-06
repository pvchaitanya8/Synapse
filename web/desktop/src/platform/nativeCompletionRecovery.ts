import { invoke } from './invoke'
import type { Quest, QuestReminder } from '../types/workspace'
import type { NativeQuestCompletion } from './nativeQuestCompletion'
import type { CompletionAcknowledgment } from './questCompletion'

export interface NativeCompletionRecovery {
  operation_id: string
  baseline: Quest | null
  original_reminders: QuestReminder[] | null
  operation: NativeQuestCompletion
  failure: string | null
  prepared_body: string | null
  local_generation: string
  submitted_payloads: Record<string, unknown>[]
}
export interface NativeCompletionReview {
  entry: NativeCompletionRecovery
  snapshot: { quests: Quest[]; reminders: QuestReminder[]; acknowledgment: CompletionAcknowledgment | null; editable_fields: string[] }
}
export const listNativeCompletionRecovery = (vaultId: string) => invoke<NativeCompletionRecovery[]>('list_native_completion_recovery', { vaultId })
export const reviewNativeCompletionRecovery = (vaultId: string, operationId: string) => invoke<NativeCompletionReview>('review_native_completion_recovery', { vaultId, operationId })
export const prepareNativeCompletionRecovery = (vaultId: string, entry: NativeCompletionRecovery, body: string) => invoke<string>('prepare_native_completion_recovery', { vaultId, operationId: entry.operation_id, generation: entry.local_generation, body })
export const submitNativeCompletionRecovery = (vaultId: string, operationId: string) => invoke<void>('submit_native_completion_recovery', { vaultId, operationId })
export const finishNativeCompletionRecovery = (vaultId: string, entry: NativeCompletionRecovery, discard: boolean) => invoke<void>('finish_native_completion_recovery', { vaultId, operationId: entry.operation_id, generation: entry.local_generation, discard })
