import { invoke } from './invoke'
import { isDesktop } from './runtime'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import type { Block, CaptureItem, Page, Quest } from '../types/workspace'
import { syncInstant } from '../utils/syncTimestamp'
import { nativeCaptureSnapshot } from './nativeCaptureRecord'

type NativeCapture = Omit<CaptureItem, 'kind'>
export type NativeCaptureTriageDestination =
  | { kind: 'page'; page: Page; block: Block }
  | { kind: 'quest'; quest: Quest }
export interface NativeCaptureTriageOperation {
  operation_id: string
  expected_revision: string
  capture: NativeCapture
  destination: NativeCaptureTriageDestination
}
export interface NativeCaptureTriageRecovery {
  schema_version: 1
  operation_id: string
  vault_id: string
  capture_id: string
  baseline: NativeCapture
  operation_json: string
  operation: NativeCaptureTriageOperation
  request_hash: string
  locally_committed: boolean
  state: 'prepared' | 'queued' | 'synced' | 'needs_review' | 'read_only' | 'discarded'
  reason: string | null
  /** Verified historical native acknowledgment, never inferred from a reason/state label. */
  resolution?: NativeCaptureResolutionReceipt | null
}
export interface NativeCaptureTriageProjection {
  entry: NativeCaptureTriageRecovery
  capture: NativeCapture | null
  page: Page | null
  block: Block | null
  quest: Quest | null
}
export interface NativeCaptureCloudReview {
  schema_version: 1
  operation_id: string
  vault_id: string
  capture_id: string
  state: 'review' | 'acknowledged' | 'unavailable'
  conflict: boolean
  reason: string | null
  capture: Readonly<Record<string, unknown>> | null
  page: Readonly<Record<string, unknown>> | null
  block: Readonly<Record<string, unknown>> | null
  quest: Readonly<Record<string, unknown>> | null
}
export interface NativeCaptureCloudComparison {
  local: NativeCaptureTriageProjection
  saved: NativeCaptureCloudReview
  local_generation: string
  /** Read-only planning metadata, not permission or a write acknowledgment. */
  retirement?: { can_prepare: boolean; reason: string | null; generation: string | null; pending_members: number }
}
export interface NativeCaptureFilingSummary {
  operation_id: string
  vault_id: string
  capture_id: string
  title: string
  saved_at: string
  state: NativeCaptureTriageRecovery['state']
  reason: string | null
  inspectable: boolean
  exportable: boolean
}
export interface NativeCaptureFilingPage {
  entries: NativeCaptureFilingSummary[]
  next_cursor: string | null
}
export interface NativeCaptureFilingExport {
  schema_version: 1
  operation_id: string
  vault_id: string
  capture_id: string
  baseline_json: string
  operation_json: string
}

export interface NativeCaptureDeviceDraftRequest {
  schema_version: 1
  draft_id: string
  generation: string
  vault_id: string
  operation_id: string
  source_generation: string
}
export interface NativeCaptureDeviceDraftReceipt {
  draft_id: string
  generation: string
  vault_id: string
  operation_id: string
  capture_id: string
  entity_type: 'page' | 'quest'
  entity_id: string
  title: string
  saved_at: string
  envelope_hash: string
  state: 'unchecked' | 'retained' | 'read_only' | 'discarded'
}
export interface NativeCaptureDeviceDraftExport {
  receipt: NativeCaptureDeviceDraftReceipt
  document_json: string
}
export interface NativeCaptureDeviceDraftCursor {
  vault_id: string
  saved_at: string
  draft_id: string
  search: string
}
export interface NativeCaptureDeviceDraftPage {
  entries: NativeCaptureDeviceDraftReceipt[]
  next_cursor: NativeCaptureDeviceDraftCursor | null
}

export interface NativeCaptureResolutionRequest {
  schema_version: 1
  resolution_id: string
  draft: NativeCaptureDeviceDraftRequest
  review_generation: string
}
export interface NativeCaptureDecisionRef {
  vault_id: string
  operation_id: string
  decision_id: string
  generation: string
}
export interface NativeCaptureFilingDecision {
  reference: NativeCaptureDecisionRef
  request_json: string
  request: NativeCaptureResolutionRequest | null
  state: 'pending' | 'acknowledged' | 'discarded' | 'read_only'
  blocker: string | null
  created_at: string
}
export interface NativeCaptureResolutionReceipt {
  operation_id: string
  resolution_id: string
  vault_id: string
  capture_id: string
  draft: NativeCaptureDeviceDraftReceipt
  completed_at: string
  state: 'device_resolved'
}

/** Explicit reviewed preparation; no storage, cloud content or approval side effects. */
export function buildNativeCaptureDecision(comparison: NativeCaptureCloudComparison, newId: () => string = () => crypto.randomUUID()): {
  payload: NativeCaptureResolutionRequest
  reference: NativeCaptureDecisionRef
} {
  const reviewed = structuredClone(comparison)
  const { entry } = reviewed.local
  const retirement = reviewed.retirement
  if (!retirement?.can_prepare || !retirement.generation) {
    throw new Error(retirement?.reason ?? 'This filing requires a compatible reviewed resolution before using the cloud version.')
  }
  if (!entry.locally_committed || entry.state !== 'needs_review' || reviewed.saved.state !== 'review'
    || reviewed.saved.operation_id !== entry.operation_id || reviewed.saved.vault_id !== entry.vault_id
    || reviewed.saved.capture_id !== entry.capture_id
    || !/^[\da-f]{64}$/i.test(reviewed.local_generation) || !/^[\da-f]{64}$/i.test(retirement.generation)) {
    throw new Error('The reviewed Capture comparison is no longer eligible. Reopen it before preparing a decision.')
  }
  const reserved = new Set([identity(entry.operation_id), identity(entry.vault_id), identity(entry.capture_id), identity(entry.baseline.user_id)])
  const target = entry.operation.destination
  reserved.add(identity(target.kind === 'page' ? target.page.id : target.quest.id))
  if (target.kind === 'page') reserved.add(identity(target.block.id))
  const next = () => {
    const id = identity(newId())
    if (reserved.has(id)) throw new Error('The Capture decision identities collided. Keep the original request and prepare again.')
    reserved.add(id)
    return id
  }
  const resolutionId = next(), generation = next(), draftId = next(), draftGeneration = next()
  return freeze({ payload: { schema_version: 1, resolution_id: resolutionId,
    draft: { schema_version: 1, draft_id: draftId, generation: draftGeneration, vault_id: entry.vault_id,
      operation_id: entry.operation_id, source_generation: reviewed.local_generation }, review_generation: retirement.generation },
    reference: { vault_id: entry.vault_id, operation_id: entry.operation_id, decision_id: resolutionId, generation } })
}

function identity(value: string): string {
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) {
    throw new Error('The Capture filing identity is invalid. Reopen the original Capture.')
  }
  return value
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

/** Preparation is not a write acknowledgment. Checkpoint before explicitly submitting its reference. */
export async function buildNativeCaptureTriage(baseline: CaptureItem, destination:
  | { kind: 'page'; folderId: string | null }
  | { kind: 'quest'; collectionId: string | null }, options: {
    timestamp: string
    nextRevision: (base: string) => string
    newId?: () => string
  }): Promise<NativeCaptureTriageOperation> {
  const reviewed = nativeCaptureSnapshot(baseline)
  const target = structuredClone(destination)
  if (!reviewed.vault_id || reviewed.is_deleted || reviewed.is_triaged
    || reviewed.triaged_to_id !== null || reviewed.triaged_to_type !== null) {
    throw new Error('File only an active, unfiled Capture in its original cloud vault.')
  }
  const vault = identity(reviewed.vault_id)
  const reserved = new Set([identity(reviewed.id), identity(reviewed.user_id), vault])
  const freshId = () => {
    const id = identity((options.newId ?? (() => crypto.randomUUID()))())
    if (reserved.has(id)) throw new Error('The Capture filing identities collided. Review and prepare again.')
    reserved.add(id)
    return id
  }
  const operationId = freshId(), targetId = freshId()
  const revision = options.nextRevision(reviewed.hlc_timestamp)
  if (!/^\d{13}:\d{6}:[^:\s]+$/.test(reviewed.hlc_timestamp)
    || !/^\d{13}:\d{6}:[^:\s]+$/.test(revision) || revision <= reviewed.hlc_timestamp) {
    throw new Error('Filing requires a newer valid sync revision.')
  }
  const timestamp = options.timestamp
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp)) {
    throw new Error('The Capture filing timestamp must include a timezone.')
  }
  syncInstant(timestamp)
  const capture: NativeCapture = { ...reviewed,
    is_triaged: true, triaged_to_type: target.kind, triaged_to_id: targetId, hlc_timestamp: revision, updated_at: timestamp }
  const title = reviewed.title.trim() || 'Untitled Capture'
  const common = { id: targetId, vault_id: vault, title, hlc_timestamp: revision, is_deleted: false,
    created_at: timestamp, updated_at: timestamp }
  let payload: NativeCaptureTriageDestination
  if (target.kind === 'page') {
    const page: Page = { ...common, folder_id: target.folderId === null ? null : identity(target.folderId), icon_emoji: null,
      cover_image_url: null, exclude_from_ai: false, is_pinned: false, word_count: reviewed.body.trim() ? reviewed.body.trim().split(/\s+/u).length : 0 }
    const blockId = freshId()
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(reviewed.body))
    const block: Block = { id: blockId, page_id: targetId, block_type: 'text', content: reviewed.body,
      content_hash: Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join(''),
      ordering_index: 'a0', properties: null, hlc_timestamp: revision, is_deleted: false, created_at: timestamp, updated_at: timestamp }
    payload = { kind: 'page', page, block }
  } else {
    const quest: Quest = { ...common, collection_id: target.collectionId === null ? null : identity(target.collectionId),
      description: reviewed.body, status: 'backlog', priority: 'none', start_date: null, due_date: null, category: null,
      icon_emoji: null, my_day_date: null, estimate_minutes: null, energy_level: null, completed_at: null,
      ordering_index: '0|hzzzzz:', is_pinned: false, is_starred: false, rrule: null, exclude_from_ai: false }
    payload = { kind: 'quest', quest }
  }
  return freeze({ operation_id: operationId, expected_revision: reviewed.hlc_timestamp, capture, destination: payload })
}

async function nativeCall<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) throw new Error('Native Capture filing recovery is unavailable in the browser.')
  const guard = workspaceSessionGuard()
  guard()
  const result = await invoke<T>(command, structuredClone(args))
  guard()
  return result
}

/** Writes the reviewed intent only, never source/destination entities or the sync queue. */
export const checkpointNativeCaptureTriage = (payload: NativeCaptureTriageOperation) =>
  nativeCall<NativeCaptureTriageRecovery>('checkpoint_native_capture_triage', { payload })
export const pendingNativeCaptureTriage = (vaultId: string, captureId: string) =>
  nativeCall<NativeCaptureTriageRecovery | null>('pending_native_capture_triage', { vaultId, captureId })
export const readNativeCaptureTriageRecovery = (vaultId: string, operationId: string) =>
  nativeCall<NativeCaptureTriageRecovery>('read_native_capture_triage_recovery', { vaultId, operationId })
export const readNativeCaptureTriageProjection = (vaultId: string, operationId: string) =>
  nativeCall<NativeCaptureTriageProjection>('read_native_capture_triage_projection', { vaultId, operationId })
/** Read-only comparison; never import cloud rows or settle the original local queue. */
export const reviewNativeCaptureCloudFiling = (vaultId: string, operationId: string) =>
  nativeCall<NativeCaptureCloudComparison>('review_native_capture_cloud_filing', { vaultId, operationId })
/** Explicit device-only retention. Reuse this immutable request after an uncertain response. */
export const retainNativeCaptureDeviceWork = (payload: NativeCaptureDeviceDraftRequest) =>
  nativeCall<NativeCaptureDeviceDraftReceipt>('retain_native_capture_device_work', { payload })
export const exportNativeCaptureDeviceWork = (vaultId: string, draftId: string) =>
  nativeCall<NativeCaptureDeviceDraftExport>('export_native_capture_device_work', { vaultId, draftId })
export const listNativeCaptureDeviceWork = (vaultId: string, options: { search?: string; cursor?: NativeCaptureDeviceDraftCursor | null; limit?: number } = {}) =>
  nativeCall<NativeCaptureDeviceDraftPage>('list_native_capture_device_work', { vaultId, search: options.search ?? '', cursor: options.cursor ?? null, limit: options.limit ?? 25 })
export const listNativeCaptureFilings = (vaultId: string, options: { search?: string; cursor?: string | null; limit?: number } = {}) =>
  nativeCall<NativeCaptureFilingPage>('list_native_capture_filings', { vaultId, search: options.search ?? '', cursor: options.cursor ?? null, limit: options.limit ?? 25 })
export const exportNativeCaptureFiling = (vaultId: string, operationId: string) =>
  nativeCall<NativeCaptureFilingExport>('export_native_capture_filing', { vaultId, operationId })
/** Local atomic commit is not a cloud acknowledgment or permission to resurrect cached entities. */
export const submitNativeCaptureTriage = (vaultId: string, operationId: string) =>
  nativeCall<NativeCaptureTriageRecovery>('submit_native_capture_triage', { vaultId, operationId })
/** After user confirmation only. Never discard an applied cohort or its destination entities. */
export const discardNativeCaptureTriagePreparation = (vaultId: string, operationId: string, requestHash: string) =>
  nativeCall<NativeCaptureTriageRecovery>('discard_native_capture_triage_preparation', { vaultId, operationId, requestHash })

/** Retain intent before submitting its reference; this does not replace content. */
export const checkpointNativeCaptureDecision = (payload: NativeCaptureResolutionRequest, generation: string) =>
  nativeCall<NativeCaptureFilingDecision>('checkpoint_native_capture_decision', { payload, generation })
export const pendingNativeCaptureDecision = (vaultId: string, operationId: string) =>
  nativeCall<NativeCaptureFilingDecision | null>('pending_native_capture_decision', { vaultId, operationId })
/** Also the verified exact-byte export read, including unsupported read-only requests. */
export const readNativeCaptureDecision = (reference: NativeCaptureDecisionRef) =>
  nativeCall<NativeCaptureFilingDecision>('read_native_capture_decision', { reference })
/** Native ownership fetches fresh authorized cloud values; never submit frontend saved rows. */
export const submitNativeCaptureDecision = (reference: NativeCaptureDecisionRef) =>
  nativeCall<NativeCaptureResolutionReceipt>('submit_native_capture_decision', { reference })
/** Explicit confirmation only; the original filing and independent edits remain retained. */
export const discardNativeCaptureDecision = (reference: NativeCaptureDecisionRef) =>
  nativeCall<NativeCaptureFilingDecision>('discard_native_capture_decision', { reference })
