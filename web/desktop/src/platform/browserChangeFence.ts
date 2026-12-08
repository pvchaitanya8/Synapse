/** Same-origin invalidation for observed mutations. No entity or account data is shared. */
export function createBrowserChangeFence(eventKey: string) {
  const pendingPrefix = eventKey + ':pending:'
  const activeWrites = new Set<string>()
  let observedChange = ''

  function version(): string | null {
    if (activeWrites.size) return null
    try {
      const expired: string[] = []
      const now = Date.now()
      let pending = false
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key?.startsWith(pendingPrefix)) continue
        const deadline = Number(localStorage.getItem(key))
        if (deadline > now) pending = true
        else expired.push(key)
      }
      for (const key of expired) localStorage.removeItem(key)
      return pending ? null : observedChange + ':' + (localStorage.getItem(eventKey) ?? '')
    } catch { return observedChange }
  }

  function beginWrite(timeoutMs: number): () => void {
    const key = pendingPrefix + crypto.randomUUID()
    activeWrites.add(key)
    // A tab that closes before settling a write cannot suppress reads indefinitely.
    try { localStorage.setItem(key, String(Date.now() + timeoutMs + 1000)) } catch { /* Same-tab guard remains active. */ }
    announce()
    window.dispatchEvent(new Event(eventKey))
    return () => {
      if (!activeWrites.delete(key)) return
      // Advance the version before lifting the cross-tab in-flight barrier.
      announce()
      try { localStorage.removeItem(key) } catch { /* Its bounded deadline also retires the marker. */ }
      // Storage events are delivered to other tabs only.
      window.dispatchEvent(new Event(eventKey))
    }
  }

  /** Advisory invalidation carries no account or entity data and grants no authority. */
  function announce(): void {
    observedChange = crypto.randomUUID()
    try { localStorage.setItem(eventKey, observedChange) }
    catch {
      try {
        const channel = new BroadcastChannel(eventKey)
        channel.postMessage(null)
        channel.close()
      } catch { /* The originating tab still retires its results. */ }
    }
  }

  function watch(retire: () => void): () => void {
    const storage = (event: StorageEvent) => { if (event.key === eventKey || event.key?.startsWith(pendingPrefix)) retire() }
    window.addEventListener(eventKey, retire)
    window.addEventListener('storage', storage)
    let channel: BroadcastChannel | undefined
    try { channel = new BroadcastChannel(eventKey) } catch { /* Storage and local events still invalidate. */ }
    if (channel) channel.onmessage = () => {
      observedChange = crypto.randomUUID()
      retire()
    }
    return () => {
      window.removeEventListener(eventKey, retire)
      window.removeEventListener('storage', storage)
      channel?.close()
    }
  }

  return { version, beginWrite, watch }
}
