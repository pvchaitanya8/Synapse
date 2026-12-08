import { invoke } from './invoke'
import { isDesktop } from './runtime'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import type { PageRestoreOperation, PageRestorePreview } from './pageRestoreOperation'
import { buildPageRestoreOperation } from './pageRestoreOperation'
import type { Block, Page, PageVersion } from '../types/workspace'

/** Session-scoped native recovery. Validation and atomic cache reconciliation stay native. */
export interface NativePageRestoreRecovery {
  operation_id: string
  vault_id: string
  page_id: string
  created_at: string
  title: string | null
  operation_json: string
  operation: PageRestoreOperation | null
  state: 'queued' | 'synced' | 'needs_review' | 'read_only' | 'acknowledged' | 'discarded' | 'renewed'
  reason: string | null
  local_generation: string
  resolution_blocker: string | null
  replacement_operation_id: string | null
}

export type NativePageRestoreSavedReview =
  | { state: 'acknowledged'; preview: null; conflict: false; reason: null }
  | { state: 'unavailable'; preview: null; conflict: false; reason: string }
  | { state: 'review'; preview: PageRestorePreview; conflict: boolean; reason: null }

export interface NativePageRestoreReview {
  entry: NativePageRestoreRecovery
  saved: NativePageRestoreSavedReview
}

export interface NativePageRestoreSnapshot {
  entry: NativePageRestoreRecovery
  server_generation: string
  /** Read-only preparation, never permission to stage a replacement or discard its original. */
  renewal_preview: PageRestorePreview | null
  renewal_blocker: string | null
  saved: {
    schema_version: 1
    operation_id: string
    acknowledged: boolean
    page: Page
    blocks: Block[]
    block_revisions: Record<string, string>
    missing_block_ids: string[]
    versions: PageVersion[]
    missing_version_ids: string[]
    next_version_number: number
  }
}

export interface NativePageRestoreResolutionRequest {
  operation_id: string
  resolution_id: string
  vault_id: string
  mode: 'acknowledge' | 'discard'
  local_generation: string
  server_generation: string
}

export interface NativePageRestoreResolutionReceipt {
  operation_id: string
  vault_id: string
  page_id: string
  state: 'acknowledged' | 'discarded'
}

export interface NativePageRestoreRenewalRequest {
  decision: NativePageRestoreResolutionRequest & { mode: 'discard' }
  replacement: PageRestoreOperation
}

export interface NativePageRestoreRenewalReceipt {
  operation_id: string
  vault_id: string
  page_id: string
  state: 'queued' | 'synced' | 'needs_review' | 'acknowledged' | 'discarded' | 'renewed'
}

export type NativePageRestoreDecisionPayload =
  | { kind: 'resolution'; request: NativePageRestoreResolutionRequest }
  | { kind: 'renewal'; request: NativePageRestoreRenewalRequest }

export interface NativePageRestoreDecisionRef {
  vault_id: string
  operation_id: string
  decision_id: string
  generation: string
}

export interface NativePageRestoreDecision {
  reference: NativePageRestoreDecisionRef
  page_id: string
  request_json: string
  request: NativePageRestoreDecisionPayload | null
  state: 'pending' | 'acknowledged' | 'discarded' | 'read_only'
  blocker: string | null
  created_at: string
}

export type NativePageRestoreDecisionReceipt = NativePageRestoreRenewalReceipt

export interface NativePageRestoreRecoveryCursor {
  created_at: string
  operation_id: string
  scope: string
}
/** Navigation metadata is not a verified receipt, eligibility, or recoverability claim. */
export interface NativePageRestoreRecoverySummary {
  operation_id: string
  vault_id: string
  page_id: string
  created_at: string
  display_title: string | null
  title_truncated: boolean
}
export interface NativePageRestoreRecoveryPage {
  entries: NativePageRestoreRecoverySummary[]
  next_cursor: NativePageRestoreRecoveryCursor | null
}

/** Explicit reviewed preparation only. The caller must checkpoint before submit. */
export async function prepareNativePageRestoreRenewal(
  snapshot: NativePageRestoreSnapshot,
  options: Parameters<typeof buildPageRestoreOperation>[1],
): Promise<NativePageRestoreRenewalRequest> {
  if (!isDesktop()) throw new Error('Native restore recovery is unavailable in the browser.')
  const guard = workspaceSessionGuard()
  guard()
  const reviewed = structuredClone(snapshot)
  const { entry, renewal_preview: preview } = reviewed
  const original = entry.operation
  if (!original || !preview || reviewed.renewal_blocker || entry.resolution_blocker
    || entry.state !== 'needs_review' || reviewed.saved.acknowledged) {
    throw new Error(reviewed.renewal_blocker || entry.resolution_blocker || 'This restore is not eligible for reviewed renewal.')
  }
  if (!/^[\da-f]{64}$/.test(entry.local_generation) || !/^[\da-f]{64}$/.test(reviewed.server_generation)
    || entry.operation_id !== original.request.operation_id || entry.vault_id !== original.vault_id
    || entry.page_id !== original.page_id || reviewed.saved.operation_id !== entry.operation_id
    || preview.page.id !== entry.page_id || preview.page.vault_id !== entry.vault_id
    || preview.source.id !== original.source_version_id || preview.source.content_snapshot !== original.source_snapshot) {
    throw new Error('The reviewed restore scope or source changed. Reopen the comparison.')
  }
  const replacement = await buildPageRestoreOperation(preview, options)
  guard()
  const resolutionId = (options.newId ?? (() => crypto.randomUUID()))()
  const fresh = [resolutionId, replacement.request.operation_id, replacement.request.items[0].entity_id,
    ...replacement.request.items.map(item => item.id)]
  const reserved = new Set([entry.operation_id, entry.vault_id, entry.page_id, original.source_version_id,
    original.request.items[0].entity_id, ...original.request.items.map(item => item.id),
    ...replacement.request.items.slice(1).map(item => item.entity_id)])
  if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(resolutionId)
    || new Set(fresh).size !== fresh.length || fresh.some(id => reserved.has(id))) {
    throw new Error('Renewal operation identities collided. Review and prepare again.')
  }
  return Object.freeze({ replacement, decision: Object.freeze({ operation_id: entry.operation_id,
    resolution_id: resolutionId, vault_id: entry.vault_id, mode: 'discard' as const,
    local_generation: entry.local_generation, server_generation: reviewed.server_generation }) })
}

async function nativeCall<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (!isDesktop()) throw new Error('Native restore recovery is unavailable in the browser.')
  const guard = workspaceSessionGuard()
  guard()
  const result = await invoke<T>(command, args)
  guard()
  return result
}

export const listNativePageRestoreRecovery = (vaultId: string, options: { search?: string; cursor?: NativePageRestoreRecoveryCursor | null; limit?: number } = {}) =>
  nativeCall<NativePageRestoreRecoveryPage>('list_native_page_restore_recovery', {
    vaultId, search: options.search ?? '', cursor: options.cursor ?? null, limit: options.limit ?? 25,
  })
export const readNativePageRestoreRecovery = (vaultId: string, operationId: string) =>
  nativeCall<NativePageRestoreRecovery>('read_native_page_restore_recovery', { vaultId, operationId })
export const reviewNativePageRestoreRecovery = (vaultId: string, operationId: string) =>
  nativeCall<NativePageRestoreReview>('review_native_page_restore_recovery', { vaultId, operationId })
export const snapshotNativePageRestoreRecovery = (vaultId: string, operationId: string) =>
  nativeCall<NativePageRestoreSnapshot>('snapshot_native_page_restore_recovery', { vaultId, operationId })
/** Save the reviewed decision locally before submission; this never queues entity writes. */
export const checkpointNativePageRestoreDecision = (payload: NativePageRestoreDecisionPayload, generation: string) =>
  nativeCall<NativePageRestoreDecision>('checkpoint_native_page_restore_decision', { payload, generation })
export const pendingNativePageRestoreDecision = (vaultId: string, operationId: string) =>
  nativeCall<NativePageRestoreDecision | null>('pending_native_page_restore_decision', { vaultId, operationId })
export const readNativePageRestoreDecision = (reference: NativePageRestoreDecisionRef) =>
  nativeCall<NativePageRestoreDecision>('read_native_page_restore_decision', { reference })
/** Explicit confirmed discard affects this preparation only, never its original sync group. */
export const discardNativePageRestoreDecision = (reference: NativePageRestoreDecisionRef) =>
  nativeCall<void>('discard_native_page_restore_decision', { reference })
/** Native loads the exact stored payload. Retry its reference; never rebuild after uncertainty. */
export const submitNativePageRestoreDecision = (reference: NativePageRestoreDecisionRef) =>
  nativeCall<NativePageRestoreDecisionReceipt>('submit_native_page_restore_decision', { reference })
