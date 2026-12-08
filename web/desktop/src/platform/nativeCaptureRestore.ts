import { invoke } from './invoke'
import { isDesktop } from './runtime'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { syncInstant } from '../utils/syncTimestamp'
import { nativeCaptureSnapshot, type NativeCaptureRecord } from './nativeCaptureRecord'
import type { CaptureItem } from '../types/workspace'
import { equalRecoveryValue } from './recoveryMerge'
import type { NativeCaptureRestoreCloudComparison } from './nativeCaptureRestoreReview'
import type { NativeRestoreResolutionRequest, NativeRestoreResolutionReceipt, NativeRestoreDeviceCopy, NativeRestoreCopyPage, NativeRestoreCopyCursor } from './nativeCaptureRestoreResolution'

export interface NativeCaptureRestoreOperation {
  schema_version: 1
  operation_id: string
  baseline: NativeCaptureRecord
  restored: NativeCaptureRecord
}
export interface NativeCaptureRestoreRef {
  vault_id: string
  operation_id: string
  request_hash: string
}
export interface NativeCaptureRestoreRecovery {
  reference: NativeCaptureRestoreRef
  capture_id: string
  request_json: string
  request: NativeCaptureRestoreOperation | null
  locally_committed: boolean
  state: 'prepared' | 'queued' | 'synced' | 'needs_review' | 'read_only' | 'discarded' | 'resolved'
  reason: string | null
}
export interface NativeCaptureRestoreCursor {
  user_id: string
  vault_id: string
  search: string
  saved_at: string
  operation_id: string
}
export interface NativeCaptureRestoreProjection {
  entry: NativeCaptureRestoreRecovery
  capture: NativeCaptureRecord | null
}
export interface NativeCaptureRestoreSummary {
  reference: NativeCaptureRestoreRef
  capture_id: string
  title: string
  saved_at: string
  state: NativeCaptureRestoreRecovery['state']
  reason: string | null
}
export interface NativeCaptureRestorePage {
  user_id: string
  vault_id: string
  search: string
  entries: NativeCaptureRestoreSummary[]
  next_cursor: NativeCaptureRestoreCursor | null
}

export function inspectNativeCaptureRestore(entry: NativeCaptureRestoreRecovery, expected: NativeCaptureRestoreRef, userId: string): NativeCaptureRestoreRecovery {
  if (!equalRecoveryValue(entry.reference,expected) || !/^[a-f0-9]{64}$/.test(expected.request_hash)
    || !['prepared','queued','synced','needs_review','read_only','discarded','resolved'].includes(entry.state)) {
    throw new Error('The restore record does not match this selection.')
  }
  const raw: unknown=JSON.parse(entry.request_json)
  if (!raw || typeof raw!=='object' || Array.isArray(raw) || !('operation_id' in raw) || raw.operation_id!==expected.operation_id) {
    throw new Error('The original restore request is unreadable.')
  }
  for (const name of ['baseline','restored']) {
    const record:unknown=Reflect.get(raw,name)
    if (!record || typeof record!=='object' || Array.isArray(record) || Reflect.get(record,'user_id')!==userId
      || Reflect.get(record,'vault_id')!==expected.vault_id || Reflect.get(record,'id')!==entry.capture_id) {
      throw new Error('The restore request belongs to another account or vault.')
    }
  }
  if (entry.request && !equalRecoveryValue(raw,entry.request)) throw new Error('The decoded restore request changed.')
  if (['prepared','discarded'].includes(entry.state) && (!entry.request || entry.locally_committed)
    || ['queued','synced','needs_review','resolved'].includes(entry.state) && (!entry.request || !entry.locally_committed)
    || entry.state==='read_only' && entry.request) throw new Error('The restore acknowledgment cannot be verified.')
  return entry
}

/** Planning is local only. A retained checkpoint must precede an explicit submission. */
export function buildNativeCaptureRestore(input: CaptureItem, options: {
  timestamp: string
  nextRevision: (base: string) => string
  newId?: () => string
}): Readonly<NativeCaptureRestoreOperation> {
  const baseline = nativeCaptureSnapshot(input)
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!baseline.is_deleted || !baseline.vault_id
    || ![baseline.id, baseline.user_id, baseline.vault_id].every(id => uuid.test(id))) {
    throw new Error('Review a deleted Capture in its original cloud vault before restoring.')
  }
  const operationId = (options.newId ?? (() => crypto.randomUUID()))()
  if (!uuid.test(operationId) || [baseline.id, baseline.user_id, baseline.vault_id].includes(operationId)) {
    throw new Error('The Capture restore identity is invalid or collided.')
  }
  const revision = options.nextRevision(baseline.hlc_timestamp)
  const hlc = /^\d{13}:\d{6}:[^:\s]+$/
  if (!hlc.test(baseline.hlc_timestamp) || !hlc.test(revision) || revision <= baseline.hlc_timestamp) {
    throw new Error('Restore requires a newer valid sync revision.')
  }
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(options.timestamp)) throw new Error('The restore timestamp must include a timezone.')
  syncInstant(options.timestamp)
  return Object.freeze({ schema_version: 1, operation_id: operationId,
    baseline: Object.freeze(baseline), restored: Object.freeze({ ...baseline, is_deleted: false,
      reminder_at: null, hlc_timestamp: revision, updated_at: options.timestamp }) })
}

async function native<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) throw new Error('Native Capture restore is unavailable in the browser.')
  const guard = workspaceSessionGuard()
  const retained = structuredClone(args)
  guard()
  try {
    const result = await invoke<T>(command, retained)
    guard()
    return result
  } catch (failure) {
    guard()
    throw failure
  }
}

export function checkpointNativeCaptureRestore(payload: Readonly<NativeCaptureRestoreOperation>): Promise<NativeCaptureRestoreRecovery> {
  return native('checkpoint_native_capture_restore', { payload })
}
export function readNativeCaptureRestore(reference: NativeCaptureRestoreRef): Promise<NativeCaptureRestoreRecovery> {
  return native('read_native_capture_restore', { reference })
}
export function readNativeCaptureRestoreProjection(reference: NativeCaptureRestoreRef): Promise<NativeCaptureRestoreProjection> {
  return native('read_native_capture_restore_projection', { reference })
}
export function reviewNativeCaptureCloudRestore(reference: NativeCaptureRestoreRef): Promise<NativeCaptureRestoreCloudComparison> {
  return native('review_native_capture_cloud_restore', { reference })
}
export function currentNativeCapturesForRecovery(vaultId: string): Promise<NativeCaptureRecord[]> {
  return native('get_capture_items_for_recovery', { vaultId })
}
export function pendingNativeCaptureRestore(vaultId: string, captureId: string): Promise<NativeCaptureRestoreRecovery | null> {
  return native('pending_native_capture_restore', { vaultId, captureId })
}
export function submitNativeCaptureRestore(reference: NativeCaptureRestoreRef): Promise<NativeCaptureRestoreRecovery> {
  return native('submit_native_capture_restore', { reference })
}
export function discardNativeCaptureRestore(reference: NativeCaptureRestoreRef): Promise<NativeCaptureRestoreRecovery> {
  return native('discard_native_capture_restore', { reference })
}
export function listNativeCaptureRestores(vaultId: string, options: { search?: string;cursor?: NativeCaptureRestoreCursor|null;limit?:number } = {}): Promise<NativeCaptureRestorePage> {
  return native('list_native_capture_restores',{ vaultId,search:options.search ?? '',cursor:options.cursor ?? null,limit:options.limit ?? 25 })
}
export function checkpointNativeRestoreResolution(request: Readonly<NativeRestoreResolutionRequest>): Promise<NativeRestoreResolutionRequest> {
  return native('checkpoint_native_capture_restore_resolution', { request })
}
export function pendingNativeRestoreResolution(reference: NativeCaptureRestoreRef): Promise<NativeRestoreResolutionRequest|null> {
  return native('pending_native_capture_restore_resolution', { reference })
}
export function readNativeRestoreResolution(reference: NativeCaptureRestoreRef): Promise<NativeRestoreResolutionReceipt|null> {
  return native('read_native_capture_restore_resolution', { reference })
}
export function submitNativeRestoreResolution(request: Readonly<NativeRestoreResolutionRequest>): Promise<NativeRestoreResolutionReceipt> {
  return native('submit_native_capture_restore_resolution', { request })
}
export function discardNativeRestoreResolution(request: Readonly<NativeRestoreResolutionRequest>): Promise<void> {
  return native('discard_native_capture_restore_resolution', { request })
}
export function exportNativeRestoreDeviceCopy(vaultId: string, draftId: string): Promise<NativeRestoreDeviceCopy> {
  return native('export_native_capture_restore_device_copy', { vaultId, draftId })
}
export function listNativeRestoreDeviceCopies(vaultId: string, options: {search?:string;cursor?:NativeRestoreCopyCursor|null;limit?:number}={}): Promise<NativeRestoreCopyPage> {
  return native('list_native_capture_restore_device_copies', { vaultId, search:options.search??'', cursor:options.cursor??null, limit:options.limit??25 })
}
