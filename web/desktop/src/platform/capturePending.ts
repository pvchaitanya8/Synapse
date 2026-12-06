import { draftKey, readDraft, type RecoveryDraft } from './drafts'

export async function pendingCaptureArchive(userId: string, vaultId: string, captureId: string) {
  return Boolean(await readDraft(draftKey(userId, vaultId, 'capture_archive', captureId)))
}

export function isPendingDatabankFiling(draft: RecoveryDraft, captureId: string) {
  if (draft.workflow !== 'databank_operation' || draft.payload.kind !== 'record-capture'
    || draft.payload.outcome !== 'pending' || typeof draft.payload.body !== 'string') return false
  try {
    const original: unknown = JSON.parse(draft.payload.body)
    return Boolean(original && typeof original === 'object' && 'capture_id' in original && original.capture_id === captureId)
  } catch {
    return false
  }
}
