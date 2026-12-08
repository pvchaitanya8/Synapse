import { inspectNativeCaptureRestore, type NativeCaptureRestoreRecovery, type NativeCaptureRestoreRef } from './nativeCaptureRestore'
import { equalRecoveryValue } from './recoveryMerge'

export interface NativeCaptureRestoreCloudComparison {
  local: { entry:NativeCaptureRestoreRecovery; device:Record<string,unknown>|null; generation:string }
  saved: { schema_version:1;operation_id:string;vault_id:string;capture_id:string;
    state:'review'|'acknowledged'|'unavailable';conflict:boolean;reason:string|null;capture:Record<string,unknown>|null }
  resolution?: { can_prepare:boolean;reason:string|null;local_generation:string;cloud_generation:string }
}

/** Whole read-only values survive unfamiliar fields; no comparison is a mutation license. */
export function inspectNativeCaptureRestoreCloudComparison(value: NativeCaptureRestoreCloudComparison,
  original: NativeCaptureRestoreRecovery, reference: NativeCaptureRestoreRef, userId:string): NativeCaptureRestoreCloudComparison {
  const {local,saved}=value
  const entry=inspectNativeCaptureRestore(local.entry,reference,userId)
  if (!entry.locally_committed || !entry.request || !['queued','synced','needs_review'].includes(entry.state)
    || entry.request_json!==original.request_json || !equalRecoveryValue(entry.request,original.request)
    || !/^[a-f0-9]{64}$/.test(local.generation) || saved.schema_version!==1
    || saved.operation_id!==reference.operation_id || saved.vault_id!==reference.vault_id
    || saved.capture_id!==entry.capture_id || typeof saved.conflict!=='boolean') throw new Error('Cloud restore comparison does not match the original request.')
  for (const row of [local.device,saved.capture]) {
    if (row!==null && (typeof row!=='object' || Array.isArray(row) || row.id!==entry.capture_id || row.user_id!==userId
      || row.vault_id!==reference.vault_id || typeof row.title!=='string' || typeof row.body!=='string'
      || typeof row.hlc_timestamp!=='string' || !/^\d{13}:\d{6}:[^:\s]+$/.test(row.hlc_timestamp))) {
      throw new Error('A compared Capture belongs to another scope or cannot be verified.')
    }
  }
  const row=saved.capture, hasReason=typeof saved.reason==='string' && Boolean(saved.reason.trim())
  if (row && typeof row.is_deleted!=='boolean') throw new Error('The cloud Capture lifecycle cannot be verified.')
  const valid = saved.state==='acknowledged' ? !saved.conflict && (row ? saved.reason===null : hasReason)
    : saved.state==='review' ? row && saved.reason===null && saved.conflict===(!row.is_deleted || row.hlc_timestamp!==entry.request.baseline.hlc_timestamp)
      : saved.state==='unavailable' && row===null && saved.conflict && hasReason
  if (!valid) throw new Error('Cloud restore comparison state cannot be verified.')
  return value
}
