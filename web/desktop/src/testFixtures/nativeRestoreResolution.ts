import { restoreCapture, restoreCloudComparison, restoreReference } from './nativeCaptureRestore'
import type { NativeRestoreResolutionRequest, NativeRestoreResolutionReceipt, NativeRestoreCopySummary, NativeRestoreDeviceCopy } from '../platform/nativeCaptureRestoreResolution'

export function reviewableRestoreComparison() {
  const value=restoreCloudComparison()
  delete value.local.device!.future_order
  delete value.saved.capture!.future_order
  value.resolution={can_prepare:true,reason:null,local_generation:value.local.generation,cloud_generation:'c'.repeat(64)}
  return value
}
export const resolutionRequest:NativeRestoreResolutionRequest={schema_version:1,
  resolution_id:'66666666-6666-4666-8666-666666666666',reference:{...restoreReference},draft_id:'77777777-7777-4777-8777-777777777777',
  generation:'88888888-8888-4888-8888-888888888888',local_generation:'b'.repeat(64),cloud_generation:'c'.repeat(64)}
export const resolutionReceipt=(request=resolutionRequest):NativeRestoreResolutionReceipt=>({request:structuredClone(request),state:'device_resolved',completed_at:'2026-10-15T01:00:00Z'})
export const restoreCopySummary:NativeRestoreCopySummary={draft_id:resolutionRequest.draft_id,generation:resolutionRequest.generation,
  document_hash:'d'.repeat(64),operation_id:restoreReference.operation_id,capture_id:restoreCapture.id,title:'Preserved research notes',saved_at:'2026-10-15T01:00:00Z'}
export function restoreDeviceCopy():NativeRestoreDeviceCopy {
  const summary=restoreCopySummary
  return {draft_id:summary.draft_id,generation:summary.generation,document_hash:summary.document_hash,document_json:JSON.stringify({
    schema_version:1,user_id:restoreCapture.user_id,vault_id:restoreReference.vault_id,draft_id:summary.draft_id,generation:summary.generation,
    operation_id:summary.operation_id,capture_id:summary.capture_id,saved_at:summary.saved_at,
    device:{...restoreCapture,title:summary.title,body:'Later device notes <img src=x onerror=alert(1)>',future_order:[3,1,2]},
    original_json:'Exact retained original',original_queue:[{opaque:'Keep queue bytes'}]})}
}
