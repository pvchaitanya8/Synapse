import { buildNativeCaptureRestore, type NativeCaptureRestoreRecovery, type NativeCaptureRestoreSummary } from '../platform/nativeCaptureRestore'
import type { CaptureItem } from '../types/workspace'
import type { NativeCaptureRestoreCloudComparison } from '../platform/nativeCaptureRestoreReview'

export const restoreCapture: CaptureItem = {
  id: '11111111-1111-4111-8111-111111111111', user_id: '22222222-2222-4222-8222-222222222222',
  vault_id: '33333333-3333-4333-8333-333333333333', title: 'Retained research capture', body: 'Exact notes <img src=x onerror=alert(1)>',
  source: 'manual', is_triaged: false, triaged_to_type: null, triaged_to_id: null, reminder_at: '2030-01-01T09:00:00Z',
  audio_url: null, audio_transcription: null, hlc_timestamp: '1790000000000:000001:qa', is_deleted: true,
  created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-02T00:00:00Z',
}
export const restoreRequest = buildNativeCaptureRestore(restoreCapture, { timestamp: '2026-10-15T00:00:00Z',
  nextRevision: () => '1790000000000:000002:qa', newId: () => '55555555-5555-4555-8555-555555555555' })
export const restoreReference = { vault_id: restoreCapture.vault_id!, operation_id: restoreRequest.operation_id, request_hash: 'a'.repeat(64) }
export const restoreSummary: NativeCaptureRestoreSummary = { reference: restoreReference, capture_id: restoreCapture.id,
  title: restoreCapture.title, saved_at: restoreRequest.restored.updated_at, state: 'prepared', reason: null }
export function restoreEntry(state: NativeCaptureRestoreRecovery['state'] = 'prepared'): NativeCaptureRestoreRecovery {
  const raw = state === 'read_only' ? { ...restoreRequest, schema_version: 2, future: ['Keep', 'Order'] } : restoreRequest
  return { reference: restoreReference, capture_id: restoreCapture.id, request_json: `\n${JSON.stringify(raw)}\n`,
    request: state === 'read_only' ? null : structuredClone(restoreRequest), state,
    locally_committed: ['queued', 'synced', 'needs_review', 'resolved'].includes(state), reason: null }
}

export function restoreCloudComparison(): NativeCaptureRestoreCloudComparison {
  return {local:{entry:restoreEntry('needs_review'),generation:'b'.repeat(64),device:{...restoreRequest.restored,
    body:'Later device note',is_deleted:0,future_order:[3,1,2]}},saved:{schema_version:1,
      operation_id:restoreReference.operation_id,vault_id:restoreReference.vault_id,capture_id:restoreCapture.id,
      state:'review',conflict:true,reason:null,capture:{...restoreRequest.baseline,body:'Current cloud note',
        hlc_timestamp:'1790000000000:000003:server',future_order:[1,3,2]}}}
}
