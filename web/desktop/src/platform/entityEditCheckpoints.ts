import type { BrowserDraftLease } from './browserSession'
import { DraftCheckpoint, type CheckpointState } from './draftCheckpoint'
import type { RecoveryDraft } from './drafts'

export interface CheckpointEdit { entityType: string; baseline: Record<string, unknown>; payload: Record<string, unknown> }
export interface TrackedEdit<T extends CheckpointEdit> { edit: T; generation: string }
type Entry<T extends CheckpointEdit> = { checkpoint: DraftCheckpoint<T>; generation: string; stop: () => void; error: string | null }

/** Shared local retention and generation-matched cleanup; writers validate entity scope. */
export class EntityEditCheckpoints<T extends CheckpointEdit> {
  private entries = new Map<string, Entry<T>>()
  private cleanup = new Set<Entry<T>>()
  private listeners = new Set<() => void>()
  private state: CheckpointState = { status: 'idle', error: null }
  private disposed = false
  private lease: BrowserDraftLease
  private label: string
  private write: (edit: T, previous: RecoveryDraft | null, current: () => boolean, ownerId: string) => Promise<RecoveryDraft>
  constructor(lease: BrowserDraftLease, label: string,
    write: (edit: T, previous: RecoveryDraft | null, current: () => boolean, ownerId: string) => Promise<RecoveryDraft>) {
    this.lease = lease; this.label = label; this.write = write
  }
  snapshot = () => this.state
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish = () => {
    if (this.disposed || !this.lease.isCurrent()) return
    const states = [...this.entries.values()].map(entry => entry.checkpoint.snapshot())
    const error = [...this.cleanup].find(entry => entry.error)?.error ?? states.find(state => state.error)?.error ?? null
    const status = error ? 'error' : this.cleanup.size || states.some(state => state.status === 'pending') ? 'pending'
      : states.some(state => state.status === 'kept') ? 'kept' : 'idle'
    this.state = { status, error }; this.listeners.forEach(listener => listener())
  }
  stage({ edit, generation }: TrackedEdit<T>): void {
    if (this.disposed || !this.lease.isCurrent()) return
    const key = `${edit.entityType}:${String(edit.payload.id)}`
    let entry = this.entries.get(key)
    if (!entry) {
      const ownerId = `edit-checkpoint-${crypto.randomUUID()}`
      const checkpoint = new DraftCheckpoint<T>(this.lease, null,
        (values, previous, current) => this.write(values, previous, current, ownerId))
      entry = { checkpoint, generation, stop: checkpoint.subscribe(this.publish), error: null }
      this.entries.set(key, entry)
    }
    entry.generation = generation
    entry.checkpoint.stage(edit, JSON.stringify(edit))
  }
  async keep(selected: TrackedEdit<T>[]): Promise<void> {
    for (const tracked of selected) {
      if (this.disposed || !this.lease.isCurrent()) throw new Error('The workspace session changed.')
      const key = `${tracked.edit.entityType}:${String(tracked.edit.payload.id)}`
      const current = this.entries.get(key)
      if (current && current.generation !== tracked.generation) throw new Error(`Your ${this.label} changed. Review the latest edits before leaving.`)
      this.stage(tracked)
      const entry = this.entries.get(key)
      if (!entry) throw new Error(`The ${this.label} editor changed.`)
      // Explicit Keep verifies storage even after an earlier automatic snapshot committed.
      entry.checkpoint.stage(tracked.edit, `${JSON.stringify(tracked.edit)}:${crypto.randomUUID()}`)
      await entry.checkpoint.flush(true)
      if (entry.generation !== tracked.generation) throw new Error(`Your ${this.label} changed. Review the latest edits before leaving.`)
    }
  }
  async acknowledge(type: T['entityType'], id: string, generation: string): Promise<void> {
    const key = `${type}:${id}`
    const entry = this.entries.get(key)
    if (this.disposed || !this.lease.isCurrent() || entry?.generation !== generation) return
    this.entries.delete(key); entry.checkpoint.seal()
    this.cleanup.add(entry); this.publish()
    await this.finishCleanup(entry)
  }
  retainedForSubmission(type: T['entityType'], id: string, generation: string): RecoveryDraft {
    const entry = this.entries.get(`${type}:${id}`)
    if (this.disposed || !this.lease.isCurrent() || entry?.generation !== generation
      || entry.checkpoint.snapshot().status !== 'kept' || !entry.checkpoint.retained) {
      throw new Error(`Your ${this.label} changed. Keep the latest edits before saving.`)
    }
    return structuredClone(entry.checkpoint.retained)
  }
  private async finishCleanup(entry: Entry<T>): Promise<void> {
    try {
      await entry.checkpoint.discard(true)
      this.cleanup.delete(entry); entry.stop(); entry.checkpoint.dispose()
    } catch (failure) { entry.error = failure instanceof Error ? failure.message : 'Could not remove the saved local checkpoint.' }
    this.publish()
  }
  async retry(): Promise<void> {
    for (const entry of this.cleanup) {
      if (this.disposed || !this.lease.isCurrent()) return
      entry.error = null; this.publish(); await this.finishCleanup(entry)
    }
    for (const entry of this.entries.values()) {
      if (this.disposed || !this.lease.isCurrent()) return
      try { await entry.checkpoint.flush(true) } catch { /* Inline checkpoint status owns the failure. */ }
    }
  }
  dispose(): void {
    this.disposed = true; this.listeners.clear()
    for (const entry of [...this.entries.values(), ...this.cleanup]) { entry.stop(); entry.checkpoint.dispose() }
    this.entries.clear(); this.cleanup.clear()
  }
}
