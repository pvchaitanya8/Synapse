import type { NativeCaptureRestoreRef } from './nativeCaptureRestore'
import type { NativeCaptureRestoreCloudComparison } from './nativeCaptureRestoreReview'
import { equalRecoveryValue } from './recoveryMerge'

export interface NativeRestoreResolutionRequest {
  schema_version: 1
  resolution_id: string
  reference: NativeCaptureRestoreRef
  draft_id: string
  generation: string
  local_generation: string
  cloud_generation: string
}
export interface NativeRestoreResolutionReceipt {
  request: NativeRestoreResolutionRequest
  completed_at: string
  state: 'device_resolved'
}
export interface NativeRestoreDeviceCopy {
  draft_id: string; generation: string; document_json: string; document_hash: string
}
export interface NativeRestoreCopySummary {
  draft_id: string; generation: string; document_hash: string; operation_id: string
  capture_id: string; title: string; saved_at: string
}
export interface NativeRestoreCopyCursor {
  user_id: string; vault_id: string; search: string; saved_at: string; draft_id: string
}
export interface NativeRestoreCopyPage {
  user_id: string; vault_id: string; search: string; entries: NativeRestoreCopySummary[]
  next_cursor: NativeRestoreCopyCursor | null
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const hash = /^[a-f0-9]{64}$/
const keys = (value: object, expected: string[]) => equalRecoveryValue(Object.keys(value).sort(), expected.toSorted())
const instant = (value: string) => /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function inspectRestoreResolutionRequest(value: NativeRestoreResolutionRequest, reference: NativeCaptureRestoreRef): NativeRestoreResolutionRequest {
  if (!value || !keys(value, ['schema_version','resolution_id','reference','draft_id','generation','local_generation','cloud_generation'])
    || value.schema_version !== 1 || !equalRecoveryValue(value.reference, reference)
    || !keys(value.reference, ['vault_id','operation_id','request_hash'])
    || ![value.resolution_id,value.draft_id,value.generation,reference.vault_id,reference.operation_id].every(id => uuid.test(id))
    || new Set([value.resolution_id,value.draft_id,value.generation,reference.vault_id,reference.operation_id]).size !== 5
    || ![reference.request_hash,value.local_generation,value.cloud_generation].every(item => hash.test(item))) {
    throw new Error('The retained resolution does not match this restore. Keep the original request.')
  }
  return value
}

export function canResolveRestoreComparison(comparison: NativeCaptureRestoreCloudComparison): boolean {
  const plan = comparison.resolution
  return Boolean(plan && keys(plan, ['can_prepare','reason','local_generation','cloud_generation'])
    && plan.can_prepare === true && plan.reason === null && plan.local_generation === comparison.local.generation
    && hash.test(plan.local_generation) && hash.test(plan.cloud_generation)
    && comparison.local.entry.state === 'needs_review' && comparison.saved.state === 'review'
    && comparison.local.device && comparison.saved.capture)
}

export function buildRestoreResolution(comparison: NativeCaptureRestoreCloudComparison, userId: string, newId:()=>string = () => crypto.randomUUID()): Readonly<NativeRestoreResolutionRequest> {
  const plan = comparison.resolution
  if (!canResolveRestoreComparison(comparison) || !plan) {
    throw new Error('This comparison is read-only. Compare the current cloud version before making a decision.')
  }
  const request: NativeRestoreResolutionRequest = { schema_version: 1, resolution_id: newId(),
    reference: Object.freeze({ ...comparison.local.entry.reference }), draft_id: newId(), generation: newId(),
    local_generation: plan.local_generation, cloud_generation: plan.cloud_generation }
  inspectRestoreResolutionRequest(request, comparison.local.entry.reference)
  if ([request.resolution_id,request.draft_id,request.generation].some(id => [userId,comparison.local.entry.capture_id].includes(id))) {
    throw new Error('The resolution identity collided with its account or source.')
  }
  return Object.freeze(request)
}

export function inspectRestoreCopyPage(value: NativeRestoreCopyPage, userId: string, vaultId: string, search: string): NativeRestoreCopyPage {
  if (!value || value.user_id !== userId || value.vault_id !== vaultId || value.search !== search || !Array.isArray(value.entries)
    || value.entries.length > 100 || value.entries.some(row => !row || typeof row.title !== 'string'
      || ![row.draft_id,row.generation,row.operation_id,row.capture_id].every(id => uuid.test(id))
      || !hash.test(row.document_hash) || !instant(row.saved_at))
    || new Set(value.entries.map(row => row.draft_id)).size !== value.entries.length
    || value.next_cursor && (value.next_cursor.user_id !== userId || value.next_cursor.vault_id !== vaultId
      || value.next_cursor.search !== search || !uuid.test(value.next_cursor.draft_id) || !instant(value.next_cursor.saved_at))) {
    throw new Error('Device copies belong to another scope or cannot be verified.')
  }
  return value
}

export function inspectRestoreResolutionReceipt(value: NativeRestoreResolutionReceipt, reference: NativeCaptureRestoreRef,
  expected?: NativeRestoreResolutionRequest): NativeRestoreResolutionReceipt {
  if (!value || !keys(value, ['request','completed_at','state']) || value.state !== 'device_resolved' || !instant(value.completed_at)
    || expected && !equalRecoveryValue(expected, value.request)) throw new Error('The resolution acknowledgment changed. Keep the unchanged decision.')
  inspectRestoreResolutionRequest(value.request, reference)
  return value
}

/** The copy remains inspectable without replaying, or depending on, its original journal. */
export function inspectRestoreDeviceCopy(value: NativeRestoreDeviceCopy, summary: NativeRestoreCopySummary, userId: string, vaultId: string) {
  if (value.draft_id !== summary.draft_id || value.generation !== summary.generation || value.document_hash !== summary.document_hash
    || !hash.test(value.document_hash) || !uuid.test(value.draft_id) || !uuid.test(value.generation)) {
    throw new Error('The device copy changed. Refresh its list before exporting.')
  }
  const document: unknown = JSON.parse(value.document_json)
  if (!record(document) || document.user_id !== userId || document.vault_id !== vaultId || document.draft_id !== value.draft_id
    || document.generation !== value.generation || document.operation_id !== summary.operation_id || document.capture_id !== summary.capture_id
    || document.saved_at !== summary.saved_at || !record(document.device) || document.device.id !== summary.capture_id
    || document.device.user_id !== userId || document.device.vault_id !== vaultId || typeof document.device.title !== 'string'
    || typeof document.device.body !== 'string' || document.device.title !== summary.title) {
    throw new Error('The preserved Capture belongs to another scope or cannot be verified.')
  }
  return { document, device: document.device, known: document.schema_version === 1 }
}
