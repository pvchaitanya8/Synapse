export interface UnsavedNavigationWork {
  generation: string
  label: string
  keep: () => Promise<void>
  pause?: (paused: boolean) => void
}

export interface RefreshDecision { id: string; kind: 'refresh' | 'leave' | 'lock' }

/** One navigation decision covers every editor currently mounted in the workspace. */
export class NavigationWork {
  private entries = new Map<string, UnsavedNavigationWork>()
  private current: UnsavedNavigationWork[] = []
  private listeners = new Set<() => void>()
  private keeping: Promise<void> | null = null
  private refresh: { decision: RefreshDecision; result: Promise<boolean>; resolve: (approved: boolean) => void } | null = null
  private refreshPrepared = false
  focusBeforePause: HTMLElement | null = null
  blocked = false

  snapshot = () => this.current
  refreshSnapshot = () => this.refresh?.decision ?? null
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  private publish() { this.current = [...this.entries.values()]; this.listeners.forEach(listener => listener()) }

  set(id: string, work: UnsavedNavigationWork) { this.entries.set(id, work); if (this.blocked) work.pause?.(true); this.publish() }
  block() {
    // Disabling an editor or making its modal inert can already clear its focus.
    if (!this.blocked) this.focusBeforePause = document.activeElement instanceof HTMLElement ? document.activeElement : null
    this.refreshPrepared = false; this.blocked = true; this.entries.forEach(work => work.pause?.(true))
  }
  resume() { this.refreshPrepared = false; this.blocked = false; this.entries.forEach(work => work.pause?.(false)) }
  remove(id: string, generation?: string) {
    if (!this.entries.has(id) || (generation !== undefined && this.entries.get(id)?.generation !== generation)) return
    this.entries.delete(id); this.publish()
  }

  requestRefresh(returnFocus?: HTMLElement): Promise<boolean> {
    return this.requestDecision('refresh', returnFocus)
  }

  requestLeave(returnFocus?: HTMLElement): Promise<boolean> {
    return this.requestDecision('leave', returnFocus)
  }

  requestLock(returnFocus?: HTMLElement): Promise<boolean> {
    return this.requestDecision('lock', returnFocus)
  }

  private requestDecision(kind: RefreshDecision['kind'], returnFocus?: HTMLElement): Promise<boolean> {
    if (this.refresh) {
      const pending = this.refresh.decision.kind
      if (pending !== kind && (pending === 'lock' || kind === 'lock')) return Promise.resolve(false)
      return this.refresh.result
    }
    // A route decision already owns the editor; refresh cannot silently replace it.
    if (this.blocked && !this.refreshPrepared) return Promise.resolve(false)
    if (!this.entries.size) { this.cancelPreparedRefresh(); return Promise.resolve(true) }
    let resolve!: (approved: boolean) => void
    const result = new Promise<boolean>(finish => { resolve = finish })
    this.refresh = { decision: { id: crypto.randomUUID(), kind }, result, resolve }
    this.block()
    if (returnFocus) this.focusBeforePause = returnFocus
    this.publish()
    return result
  }

  prepareRefresh() {
    if (this.blocked || !this.entries.size) return
    this.block()
    this.refreshPrepared = true
  }

  cancelPreparedRefresh() {
    if (this.refreshPrepared) this.resume()
  }

  finishRefresh(id: string, approved: boolean) {
    if (this.refresh?.decision.id !== id) return
    const pending = this.refresh
    this.refresh = null
    this.publish()
    pending.resolve(approved)
  }

  cancelRefresh() {
    if (this.refresh) this.finishRefresh(this.refresh.decision.id, false)
    this.cancelPreparedRefresh()
  }

  keep(): Promise<void> {
    if (this.keeping) return this.keeping
    const selected = [...this.entries]
    const run = async () => {
      for (const [, work] of selected) await work.keep()
      if (selected.some(([id, work]) => this.entries.has(id) && this.entries.get(id)?.generation !== work.generation)
        || [...this.entries.keys()].some(id => !selected.some(([selectedId]) => id === selectedId))) {
        throw new Error('Your changes changed while keeping the draft. Review them before leaving.')
      }
      for (const [id, work] of selected) this.remove(id, work.generation)
    }
    this.keeping = run().finally(() => { this.keeping = null })
    return this.keeping
  }
}
