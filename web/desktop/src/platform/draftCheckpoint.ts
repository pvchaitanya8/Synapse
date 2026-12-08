import { readDraft, removeDraft, type RecoveryDraft } from './drafts'
import { watchBrowserSessionExpiry, type BrowserDraftLease } from './browserSession'

export type CheckpointState = { status: 'idle' | 'pending' | 'kept' | 'error'; error: string | null }

/** Serialized local snapshots. Automatic checkpoints never call a server repository. */
export class DraftCheckpoint<T> {
  private latest: { values: T; signature: string } | null = null
  private acknowledgedSignature: string | null = null
  private running: Promise<RecoveryDraft | null> | null = null
  private cancelled = false
  private sealed = false
  private discarding = false
  private preserveOnExpiry = false
  private state: CheckpointState = { status: 'idle', error: null }
  private listeners = new Set<() => void>()
  private stopExpiry: () => void
  private lease: BrowserDraftLease
  private write: (values: T, previous: RecoveryDraft | null, isCurrent: () => boolean) => Promise<RecoveryDraft>
  private isEmpty: (values: T) => boolean
  retained: RecoveryDraft | null

  constructor(lease: BrowserDraftLease, previous: RecoveryDraft | null,
    write: (values: T, previous: RecoveryDraft | null, isCurrent: () => boolean) => Promise<RecoveryDraft>,
    isEmpty: (values: T) => boolean = () => false) {
    this.lease = lease; this.write = write
    this.isEmpty = isEmpty
    this.retained = previous
    this.stopExpiry = watchBrowserSessionExpiry(userId => {
      if (userId !== lease.userId || this.cancelled) return
      this.preserveOnExpiry = true
      return this.flush(true).catch(() => this.flush(true))
    })
  }

  snapshot = () => this.state
  hasStaged = () => this.latest !== null
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish(status: CheckpointState['status'], error: string | null = null) {
    this.state = { status, error }; this.listeners.forEach(listener => listener())
  }
  private current = () => !this.cancelled && this.lease.isCurrent()

  stage(values: T, signature: string): void {
    if (!this.current() || this.lease.isExpired() || this.sealed || this.discarding || this.latest?.signature === signature) return
    this.latest = { values: structuredClone(values), signature }
    if (this.state.status === 'error') return
    this.publish('pending')
    void this.flush().catch(() => undefined)
  }

  flush(retry = false): Promise<RecoveryDraft | null> {
    if (this.running) return this.running
    if (!this.current()) return Promise.reject(new Error('The workspace session changed.'))
    if (this.state.status === 'error' && !retry) return Promise.reject(new Error(this.state.error ?? 'Draft storage is unavailable.'))
    const run = async () => {
      while (this.latest && this.latest.signature !== this.acknowledgedSignature && !this.discarding) {
        if (!this.current()) throw new Error('The workspace session changed.')
        const selected = this.latest
        this.publish('pending')
        if (this.isEmpty(selected.values)) {
          if (!this.lease.isExpired()) {
            if (this.retained && !await removeDraft(this.retained.key, this.retained.generation)) throw new Error('A newer draft remains. Reopen it before clearing.')
            this.retained = null
          }
        } else this.retained = await this.write(selected.values, this.retained, this.current)
        this.acknowledgedSignature = selected.signature
      }
      if (!this.current()) throw new Error('The workspace session changed.')
      this.publish(this.latest && !this.isEmpty(this.latest.values) && this.acknowledgedSignature === this.latest.signature ? 'kept' : 'idle')
      return this.retained
    }
    this.running = run().catch(failure => {
      if (this.current()) this.publish('error', failure instanceof Error ? failure.message : 'Could not keep a recovery draft. Keep this tab open.')
      throw failure
    }).finally(() => {
      this.running = null
      if (this.current() && !this.discarding && this.state.status === 'pending'
        && this.latest?.signature !== this.acknowledgedSignature) void this.flush().catch(() => undefined)
    })
    return this.running
  }

  seal() { this.sealed = true }

  transferred(draft: RecoveryDraft) {
    if (this.retained?.key !== draft.key || this.retained.generation !== draft.generation || !this.sealed) {
      throw new Error('A newer prompt remains. Review Recovery drafts.')
    }
    this.retained = null; this.latest = null; this.acknowledgedSignature = null
    this.publish('idle')
  }

  resume() {
    if (!this.current() || this.discarding) throw new Error('The workspace session changed.')
    this.sealed = false
  }

  async discard(acknowledged = false): Promise<void> {
    this.discarding = true
    try {
      // A failed snapshot does not prevent discarding an explicitly abandoned form.
      if (this.running) await this.running.catch(() => undefined)
      if (!this.current()) throw new Error('The workspace session changed.')
      if (this.retained && !await removeDraft(this.retained.key, this.retained.generation)
        && (!acknowledged || await readDraft(this.retained.key))) {
        throw new Error('A newer recovery draft remains. Review it before discarding.')
      }
      this.retained = null; this.latest = null; this.acknowledgedSignature = null
      this.sealed = true
      this.publish('idle')
    } finally { this.discarding = false }
  }

  dispose(): void {
    this.stopExpiry(); this.listeners.clear()
    // Expiry retires the UI immediately, but the pre-authorized local snapshot may finish.
    if (!this.preserveOnExpiry || !this.lease.isExpired()) this.cancelled = true
    else void this.flush().catch(() => undefined).finally(() => { this.cancelled = true; this.latest = null })
  }
}
