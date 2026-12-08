export const LOGOUT_INTENT_KEY = 'synapse-pending-signout'
const CHANGED = 'synapse-signout-changed'
const CHANNEL = 'synapse-signout-intent'
// Separate channel objects in the same tab also receive BroadcastChannel messages.
const sourceId = crypto.randomUUID()
export interface BrowserLogoutIntent { generation: string; userId: string | null; durable: boolean }
let volatileIntent: BrowserLogoutIntent | null = null
let feedback = { busy: false, error: null as string | null }
export function browserLogoutFeedback() { return feedback }
export function updateBrowserLogoutFeedback(busy: boolean, error: string | null = null): void {
  feedback = { busy, error }
  announce()
}

// Only operation/account identifiers are persisted, never cookies, CSRF or content.
export function pendingBrowserLogout(): BrowserLogoutIntent | null {
  try {
    const raw = localStorage.getItem(LOGOUT_INTENT_KEY)
    if (!raw) return volatileIntent
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && 'generation' in value && typeof value.generation === 'string'
      && value.generation.length > 0 && 'userId' in value && typeof value.userId === 'string' && value.userId.length > 0) {
      return { generation: value.generation, userId: value.userId, durable: true }
    }
  } catch { /* An unreadable barrier cannot be treated as a completed logout. */ }
  return volatileIntent ?? { generation: 'unreadable', userId: null, durable: false }
}

function announce() {
  window.dispatchEvent(new Event(CHANGED))
  try {
    const channel = new BroadcastChannel(CHANNEL)
    channel.postMessage({ type: 'changed', sourceId })
    channel.close()
  } catch { /* Storage events and visibility checks remain available. */ }
}

export function stageBrowserLogout(userId: string): BrowserLogoutIntent {
  const previous = pendingBrowserLogout()
  if (previous?.userId && previous.userId !== userId) throw new Error('Finish the pending sign-out before changing accounts.')
  const intent: BrowserLogoutIntent = previous?.userId ? previous : { generation: crypto.randomUUID(), userId, durable: false }
  try {
    localStorage.setItem(LOGOUT_INTENT_KEY, JSON.stringify({ generation: intent.generation, userId }))
    intent.durable = true
  } catch { intent.durable = false }
  volatileIntent = intent
  feedback = { busy: true, error: null }
  announce()
  return intent
}

export function acknowledgeBrowserLogout(intent: BrowserLogoutIntent): void {
  if (pendingBrowserLogout()?.generation !== intent.generation) throw new Error('A newer sign-out is pending. Retry to verify it.')
  try { localStorage.removeItem(LOGOUT_INTENT_KEY) }
  catch { throw new Error('The server session is closed, but browser cleanup failed. Clear site data before using a shared device.') }
  volatileIntent = null
  feedback = { busy: false, error: null }
  announce()
}

export function watchBrowserLogoutIntent(onChange: (source: 'local' | 'other' | 'visible') => void): () => void {
  const local = () => onChange('local')
  const storage = (event: StorageEvent) => { if (event.key === LOGOUT_INTENT_KEY || event.key === null) onChange('other') }
  const visible = () => { if (!document.hidden) onChange('visible') }
  window.addEventListener(CHANGED, local)
  window.addEventListener('storage', storage)
  document.addEventListener('visibilitychange', visible)
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = event => {
      const value: unknown = event.data
      if (value && typeof value === 'object' && 'type' in value && value.type === 'changed'
        && (!('sourceId' in value) || value.sourceId !== sourceId)) onChange('other')
    }
  } catch { /* Storage events still synchronize tabs when broadcasting is blocked. */ }
  return () => {
    window.removeEventListener(CHANGED, local)
    window.removeEventListener('storage', storage)
    document.removeEventListener('visibilitychange', visible)
    channel?.close()
  }
}
