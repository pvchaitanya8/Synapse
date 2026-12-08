import type { CaptureItem } from '../types/workspace'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { nativeCaptureSnapshot } from './nativeCaptureRecord'
import { equalRecoveryValue } from './recoveryMerge'
import { buildNativeCaptureRestore, checkpointNativeCaptureRestore, inspectNativeCaptureRestore, pendingNativeCaptureRestore,
  readNativeCaptureRestore, readNativeCaptureRestoreProjection, submitNativeCaptureRestore } from './nativeCaptureRestore'
import type { NativeCaptureRestoreOperation, NativeCaptureRestoreProjection, NativeCaptureRestoreRecovery, NativeCaptureRestoreRef } from './nativeCaptureRestore'

type RestoreOptions = { timestamp: () => string; nextRevision: (base: string) => string; newId?: () => string }

/** One explicit approval owns its immutable request, including uncertain checkpoint replies. */
export class NativeCaptureRestoreAttempt {
  private readonly baseline
  private readonly guard = workspaceSessionGuard()
  private request: Readonly<NativeCaptureRestoreOperation> | null = null
  private reference: NativeCaptureRestoreRef | null = null
  private running: Promise<NativeCaptureRestoreProjection> | null = null
  private readonly options: RestoreOptions

  constructor(input: CaptureItem, options: RestoreOptions) {
    this.options = Object.freeze({ ...options })
    this.baseline = Object.freeze(nativeCaptureSnapshot(input))
    if (!this.baseline.vault_id || !this.baseline.is_deleted) throw new Error('Review a deleted Capture in its original cloud vault.')
  }

  submit(): Promise<NativeCaptureRestoreProjection> {
    if (this.running) return this.running
    this.running = this.execute().catch(failure => { this.guard(); throw failure }).finally(() => { this.running = null })
    return this.running
  }

  private verify(entry: NativeCaptureRestoreRecovery, expected: NativeCaptureRestoreRef): NativeCaptureRestoreRecovery {
    inspectNativeCaptureRestore(entry, expected, this.baseline.user_id)
    if (entry.capture_id !== this.baseline.id || !entry.request || !equalRecoveryValue(entry.request.baseline, this.baseline)
      || this.request && !equalRecoveryValue(entry.request, this.request)) {
      throw new Error('The retained restore differs from the reviewed Capture. Inspect its original request before continuing.')
    }
    return entry
  }

  private async execute(): Promise<NativeCaptureRestoreProjection> {
    this.guard()
    const vaultId = this.baseline.vault_id!
    if (!this.request) {
      const retained = await pendingNativeCaptureRestore(vaultId, this.baseline.id)
      this.guard()
      if (retained) {
        this.verify(retained, retained.reference)
        if (!['prepared', 'queued', 'synced'].includes(retained.state)) throw new Error('This restore needs inspection. Its original request remains retained.')
        this.request = Object.freeze(structuredClone(retained.request!))
        this.reference = structuredClone(retained.reference)
      } else {
        this.request = buildNativeCaptureRestore(this.baseline, { timestamp: this.options.timestamp(), nextRevision: this.options.nextRevision, newId: this.options.newId })
      }
    }
    if (!this.reference) {
      const checkpoint = await checkpointNativeCaptureRestore(this.request)
      this.guard()
      this.verify(checkpoint, checkpoint.reference)
      this.reference = structuredClone(checkpoint.reference)
    }
    const before = await readNativeCaptureRestore(this.reference)
    this.guard()
    this.verify(before, this.reference)
    if (!before.locally_committed) {
      if (before.state !== 'prepared') throw new Error('This restore is no longer an unsubmitted request. Review its retained history.')
      const acknowledgment = await submitNativeCaptureRestore(this.reference)
      this.guard()
      this.verify(acknowledgment, this.reference)
      if (!acknowledgment.locally_committed || !['queued', 'synced'].includes(acknowledgment.state)) {
        throw new Error('Restore has not been accepted for sync. Review its retained request.')
      }
    } else if (!['queued', 'synced'].includes(before.state)) throw new Error('This restore needs review. It will not be replayed.')

    const projection = await readNativeCaptureRestoreProjection(this.reference)
    this.guard()
    const entry = this.verify(projection.entry, this.reference), current = projection.capture
    if (!entry.locally_committed || !['queued', 'synced'].includes(entry.state)) throw new Error('The restore needs review before current content can be refreshed.')
    if (current && (current.id !== this.baseline.id || current.user_id !== this.baseline.user_id || current.vault_id !== vaultId
      || !/^\d{13}:\d{6}:[^:\s]+$/.test(current.hlc_timestamp))) throw new Error('The current Capture cannot be verified in this vault.')
    // A receipt is history. A later tombstone/absence is returned honestly, never replaced with request.restored.
    return projection
  }
}
