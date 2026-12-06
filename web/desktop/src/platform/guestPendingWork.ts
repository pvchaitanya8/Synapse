/** Content-free state for pending-work review in participating guest tabs. */
export type PendingState = 'clear' | 'draft' | 'uncertain'
type GuestTab = { state: PendingState; updatedAt: number }

export type GuestPendingReview = { pending: number; unknown: number; storageUnavailable: boolean }
const base = 'synapse-demo-pending:'
const freshForMs = 15_000

function prefix(scope: string) { return base + scope + ':' }

export function rememberGuestTab(scope: string, tab: string, state: PendingState): boolean {
  try {
    const entry: GuestTab = { state, updatedAt: Date.now() }
    localStorage.setItem(prefix(scope) + tab, JSON.stringify(entry))
    return true
  } catch { return false }
}

export function readGuestPendingWork(scope: string, acknowledgments: Map<string, PendingState>): GuestPendingReview {
  const result = { pending: 0, unknown: 0, storageUnavailable: false }
  for (const state of acknowledgments.values()) if (state !== 'clear') result.pending++
  try {
    const start = prefix(scope)
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(start)) continue
      if (acknowledgments.has(key.slice(start.length))) continue
      const item = JSON.parse(localStorage.getItem(key) ?? 'null') as GuestTab | null
      if (!item || item.state !== 'clear' || Date.now() - item.updatedAt <= freshForMs) result.unknown++
    }
  } catch { result.storageUnavailable = true }
  return result
}

export function forgetGuestTab(scope: string, tab: string): void {
  try { localStorage.removeItem(prefix(scope) + tab) } catch { /* Review will report an unavailable or unreachable tab. */ }
}

export function clearGuestTabReview(scope: string): void {
  try {
    localStorage.removeItem(reviewKey(scope))
    setRetirementPending(scope, false)
    setGuestLockPending(scope, false)
    localStorage.removeItem('synapse-demo-protection-check:' + scope)
    const start = prefix(scope)
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key?.startsWith(start)) localStorage.removeItem(key)
    }
  } catch { /* The information contains no workspace content and is never used for authorization. */ }
}

function reviewKey(scope: string) { return 'synapse-demo-review:' + scope }

export function currentGuestReview(scope: string): string | undefined {
  try {
    const state = JSON.parse(localStorage.getItem(reviewKey(scope)) ?? 'null') as { id: string; until: number } | null
    return state && typeof state.id === 'string' && state.until > Date.now() ? state.id : undefined
  } catch { return undefined }
}

export function persistGuestReview(scope: string, id: string): void {
  try { localStorage.setItem(reviewKey(scope), JSON.stringify({ id, until: Date.now() + 120_000 })) }
  catch { /* Fallback peer acknowledgments and the unavailable-storage warning remain. */ }
}

export function releaseGuestReview(scope: string, id: string): void {
  try { if (currentGuestReview(scope) === id) localStorage.removeItem(reviewKey(scope)) } catch { /* The lease expires. */ }
}

export function setRetirementPending(scope: string, pending: boolean): void {
  try {
    const key = 'synapse-demo-retirement:' + scope
    if (pending) localStorage.setItem(key, 'pending')
    else localStorage.removeItem(key)
  } catch { /* Keep the current tab masked if the storage partition is unavailable. */ }
}

export function retirementPending(scope: string): boolean {
  try { return localStorage.getItem('synapse-demo-retirement:' + scope) === 'pending' }
  catch { return false }
}

export function setGuestLockPending(scope: string, pending: boolean): void {
  try {
    const key = 'synapse-demo-lock:' + scope
    if (pending) localStorage.setItem(key, 'pending')
    else localStorage.removeItem(key)
  } catch { /* Keep the local tab masked where the storage partition is unavailable. */ }
}

export function guestLockPending(scope: string): boolean {
  try { return localStorage.getItem('synapse-demo-lock:' + scope) === 'pending' }
  catch { return false }
}

export function canStoreGuestProtection(scope: string): boolean {
  try {
    const key = 'synapse-demo-protection-check:' + scope
    localStorage.setItem(key, '1')
    return localStorage.getItem(key) === '1'
  } catch { return false }
}
