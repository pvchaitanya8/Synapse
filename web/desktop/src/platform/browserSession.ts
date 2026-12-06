import { API_TIMEOUT_MS, SESSION_TIMEOUT_MS, withRequestDeadline, type RequestOptions } from './requestDeadline'
import { beginBrowserEntityWrite, beginTimeBlockSearchWrite, canChangeBrowserSearch, canChangeTimeBlockSearch } from './browserEntityChanges'
import { pendingBrowserLogout, stageBrowserLogout, type BrowserLogoutIntent } from './browserLogoutIntent'
import { retainBrowserDraftWriter, retireBrowserDraftKey, type BrowserDraftWritePermit } from './browserDraftKeyring'

export interface BrowserUser { id: string; name: string; email: string }
export interface BrowserSession {
  user: BrowserUser
  csrf_token: string
  onboarding_completed?: boolean
  protection?: 'setup' | 'locked' | 'ready'
  protection_epoch?: number
  expires_at?: string
}

let session: BrowserSession | null = null
let sessionRequest: Promise<BrowserSession | null> | null = null
let generation = 0
let expirationTimer: number | undefined
let expiredDraftOwner: { generation: number; userId: string; writeUntil: number } | null = null
const expiryListeners = new Set<(userId: string) => void>()
const CHANNEL = 'synapse-browser-session'
const activeRequests = new Set<AbortController>()
const DRAFT_SETTLEMENT_MS = 10_000
let lockSettlement: Promise<boolean> | null = null

export function announceBrowserLogout(userId: string): void {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(CHANNEL)
    channel.postMessage({ type: 'logout', userId })
    channel.close()
  } catch { /* The durable sign-out barrier has a storage-event fallback. */ }
}

export function watchBrowserLogout(onLogout: (userId: string) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined
  let channel: BroadcastChannel
  try { channel = new BroadcastChannel(CHANNEL) } catch { return () => undefined }
  channel.onmessage = event => {
    const value: unknown = event.data
    if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'logout' || !('userId' in value) || typeof value.userId !== 'string') return
    if (session?.user.id === value.userId || expiredDraftOwner?.userId === value.userId || (!session && sessionRequest !== null)) {
      clearBrowserSession()
      onLogout(value.userId)
    }
  }
  return () => channel.close()
}

const LOCK_PENDING = 'synapse-browser-lock-pending'
let volatileLockPending = false

export function browserLockPending(): boolean {
  try { return volatileLockPending || localStorage.getItem(LOCK_PENDING) === 'pending' }
  catch { return true }
}

export function acceptBrowserLockConfirmation(): void {
  volatileLockPending = false
  try { localStorage.removeItem(LOCK_PENDING) } catch { /* Storage failure keeps protection closed. */ }
}

function announceBrowserLock() {
  window.dispatchEvent(new Event('synapse-browser-lock'))
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(CHANNEL)
    channel.postMessage({ type: 'lock' })
    channel.close()
  } catch { /* The durable origin-scoped marker is checked upon resumption. */ }
}

export async function requestBrowserLock(): Promise<void> {
  const current = session ?? await loadBrowserSession()
  if (!current || pendingBrowserLogout()) throw new Error('Sign in before retrying App Lock.')
  volatileLockPending = true
  try { localStorage.setItem(LOCK_PENDING, 'pending') } catch { /* Close the current tab even in volatile storage. */ }
  announceBrowserLock()
  // The lock operation survives cancellation of ordinary protected requests.
  const response = await withRequestDeadline(signal => fetch('/api/v1/auth/web/protection/lock', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'X-CSRF-Token': current.csrf_token }, signal,
  }), SESSION_TIMEOUT_MS)
  if (!response.ok) throw new Error('App Lock has not been confirmed. Retry to verify the lock.')
  // A concurrent session read can still carry the old epoch. Keep the local
  // barrier until this tab sees locked authority through a fresh session read.
  announceBrowserLock()
}

export function watchBrowserLock(onLock: () => void): () => void {
  const conceal = () => {
    volatileLockPending = true
    onLock()
  }
  window.addEventListener('synapse-browser-lock', conceal)
  const fromStorage = (event: StorageEvent) => { if (event.key === LOCK_PENDING && event.newValue === 'pending') conceal() }
  window.addEventListener('storage', fromStorage)
  let channel: BroadcastChannel | undefined
  try { if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL) } catch { /* Optional wake-up hint. */ }
  if (channel) channel.onmessage = event => {
    if (event.data?.type === 'lock') conceal()
  }
  return () => {
    window.removeEventListener('synapse-browser-lock', conceal)
    window.removeEventListener('storage', fromStorage)
    channel?.close()
  }
}

function invalidateSession(exempt?: AbortController, finishLocalWrites = false): Promise<boolean> {
  retireBrowserDraftKey()
  window.clearTimeout(expirationTimer)
  expirationTimer = undefined
  const previous = session
  expiredDraftOwner = finishLocalWrites && previous
    ? { generation, userId: previous.user.id, writeUntil: Date.now() + DRAFT_SETTLEMENT_MS } : null
  generation++; session = null; sessionRequest = null
  for (const controller of activeRequests) {
    if (controller !== exempt) controller.abort(new Error('The workspace session changed.'))
  }
  if (!finishLocalWrites || !previous) return Promise.resolve(true)
  const pending = [...expiryListeners].map(async listener => listener(previous.user.id))
  return Promise.allSettled(pending).then(results => results.every(result => result.status === 'fulfilled'))
}

export function clearBrowserSession() { invalidateSession() }
export function currentBrowserSession(): BrowserSession | null { return session }

/** Keep the locked surface immediate while admitted local ciphertext writes settle. */
export function retireBrowserSessionForLock(exempt?: AbortController): Promise<boolean> {
  if (lockSettlement) return lockSettlement
  if (!session && !sessionRequest) return Promise.resolve(true)
  const completed = limitDraftSettlement(invalidateSession(exempt, true)).finally(() => {
    if (lockSettlement === completed) lockSettlement = null
  })
  lockSettlement = completed
  return completed
}

function limitDraftSettlement(pending: Promise<boolean>): Promise<boolean> {
  let cutoff: number | undefined
  const timeout = new Promise<boolean>(resolve => { cutoff = window.setTimeout(() => resolve(false), DRAFT_SETTLEMENT_MS) })
  return Promise.race([pending, timeout]).finally(() => window.clearTimeout(cutoff))
}

function expireBrowserSession(exempt?: AbortController) {
  // Reauthentication can retire an expired writer immediately. Only a
  // same-session lock verification waits before publishing its locked epoch.
  const pending = limitDraftSettlement(invalidateSession(exempt, true))
  const retiredGeneration = generation
  window.dispatchEvent(new Event('synapse-session-expired'))
  void pending.then(saved => {
    if (!saved && retiredGeneration === generation && !session && !pendingBrowserLogout()) {
      window.dispatchEvent(new Event('synapse-browser-checkpoint-failed'))
    }
  })
}

export interface BrowserDraftLease {
  userId: string
  isCurrent: () => boolean
  isExpired: () => boolean
  writer?: BrowserDraftWritePermit
}

/** A local-only lease cannot authorize an API request or repopulate private UI. */
export function browserDraftLease(): BrowserDraftLease | null {
  const userId = session?.user.id
  const ownerGeneration = generation
  if (!userId || pendingBrowserLogout()) return null
  const isExpired = () => session === null && expiredDraftOwner?.generation === ownerGeneration
    && expiredDraftOwner.userId === userId && generation === ownerGeneration + 1 && !pendingBrowserLogout()
  const isCurrent = () => !pendingBrowserLogout()
    && ((generation === ownerGeneration && session?.user.id === userId) || isExpired())
  const mayFinishExpiredWrite = () => isExpired() && Date.now() < (expiredDraftOwner?.writeUntil ?? 0)
  return { userId, isExpired, isCurrent, writer: retainBrowserDraftWriter(userId, isCurrent, mayFinishExpiredWrite) }
}

export function watchBrowserSessionExpiry(listener: (userId: string) => void): () => void {
  expiryListeners.add(listener)
  return () => { expiryListeners.delete(listener) }
}

export function browserSessionGuard(): () => void {
  const requestGeneration = generation
  return () => {
    if (requestGeneration !== generation || pendingBrowserLogout()) throw new Error('The workspace session changed.')
  }
}

export function browserDraftAuthority(accountId: string) {
  const assertGeneration = browserSessionGuard()
  const assertCurrent = () => {
    assertGeneration()
    if (!session || session.user.id !== accountId || session.protection !== 'ready'
      || !Number.isSafeInteger(session.protection_epoch) || browserLockPending()
      || !(Date.parse(session.expires_at ?? '') > Date.now())) {
      throw new Error('An unlocked, current browser session is required to open drafts.')
    }
  }
  return {
    assertCurrent,
    async verify() {
      assertCurrent()
      await loadBrowserSession()
      assertCurrent()
    },
  }
}

function scheduleBrowserExpiration(value: BrowserSession) {
  window.clearTimeout(expirationTimer)
  const expiration = Date.parse(value.expires_at ?? '')
  if (!Number.isFinite(expiration)) return
  expirationTimer = window.setTimeout(() => {
    if (session !== value) return
    if (Date.now() < expiration) scheduleBrowserExpiration(value)
    else {
      expireBrowserSession()
    }
  }, Math.min(Math.max(0, expiration - Date.now()), 2_147_483_647))
}

export class BrowserRequestError extends Error {
  readonly status: number
  constructor(message: string, status: number) { super(message); this.name = 'BrowserRequestError'; this.status = status }
}

async function sessionOperation<T>(
  operation: (signal: AbortSignal, owner: AbortController) => Promise<T>,
  options: RequestOptions = {},
): Promise<T> {
  const owner = new AbortController()
  activeRequests.add(owner)
  try {
    return await withRequestDeadline(signal => operation(signal, owner), options.timeoutMs, [options.signal, owner.signal])
  } finally { activeRequests.delete(owner) }
}

export async function loadBrowserSession(): Promise<BrowserSession | null> {
  if (lockSettlement) await lockSettlement
  if (pendingBrowserLogout()) throw new Error('Finish signing out before opening a workspace.')
  if (sessionRequest) return sessionRequest
  const requestGeneration = generation
  const hadSession = session !== null
  sessionRequest = sessionOperation(async (signal, owner) => {
    const response = await fetch('/api/v1/auth/web/session', { credentials: 'same-origin', cache: 'no-store', signal })
    signal.throwIfAborted()
    if (requestGeneration !== generation || pendingBrowserLogout()) throw new Error('The workspace session changed.')
    if (response.status === 401) {
      if (hadSession) expireBrowserSession(owner)
      else invalidateSession(owner)
      return null
    }
    if (!response.ok) throw new Error('Could not check your session. Retry when the connection is available.')
    const value = await response.json() as BrowserSession
    signal.throwIfAborted()
    if (requestGeneration !== generation || pendingBrowserLogout()) throw new Error('The workspace session changed.')
    if (!value.user?.id || typeof value.csrf_token !== 'string') throw new Error('The server returned an invalid session.')
    const authorityChanged = session !== null && (session.user.id !== value.user.id || session.csrf_token !== value.csrf_token
      || session.protection !== value.protection || session.protection_epoch !== value.protection_epoch)
    const observedLock = session?.protection === 'ready' && value.protection === 'locked'
      && session.user.id === value.user.id && session.csrf_token === value.csrf_token
    if (observedLock) {
      const settlement = retireBrowserSessionForLock(owner)
      const retiredGeneration = generation
      window.dispatchEvent(new Event('synapse-browser-authority-changed'))
      const saved = await settlement
      signal.throwIfAborted()
      if (generation !== retiredGeneration || pendingBrowserLogout()) throw new Error('The workspace session changed.')
      if (!saved) window.dispatchEvent(new Event('synapse-browser-checkpoint-failed'))
    } else if (authorityChanged) invalidateSession(owner)
    expiredDraftOwner = null
    session = value
    if (value.protection === 'locked' || value.protection === 'setup') acceptBrowserLockConfirmation()
    scheduleBrowserExpiration(value)
    if (authorityChanged && !observedLock) window.dispatchEvent(new Event('synapse-browser-authority-changed'))
    return value
  }, { timeoutMs: SESSION_TIMEOUT_MS })
  try { return await sessionRequest } finally { if (requestGeneration === generation) sessionRequest = null }
}

async function fetchAuthorized(path: string, options: RequestOptions, signal: AbortSignal, owner: AbortController): Promise<Response> {
  const url = new URL(path, window.location.origin)
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/v1/')) throw new Error('Browser API requests must use the workspace origin.')
  if (pendingBrowserLogout()) throw new Error('Finish signing out before opening a workspace.')
  const current = session ?? await loadBrowserSession()
  signal.throwIfAborted()
  if (!current) throw new Error('Not authenticated')
  if (browserLockPending() && !url.pathname.startsWith('/api/v1/auth/web/')) {
    throw new Error('App Lock is pending. Protected requests are paused.')
  }
  const requestGeneration = generation
  const headers = new Headers(options.headers)
  const writes = !['GET', 'HEAD', 'OPTIONS'].includes((options.method ?? 'GET').toUpperCase())
  if (writes) headers.set('X-CSRF-Token', current.csrf_token)
  const init = { ...options }
  delete init.timeoutMs
  const searchFence = canChangeTimeBlockSearch(url.pathname) ? beginTimeBlockSearchWrite
    : canChangeBrowserSearch(url.pathname) ? beginBrowserEntityWrite : undefined
  const settleWrite = writes ? searchFence?.(options.timeoutMs ?? API_TIMEOUT_MS) : undefined
  let response: Response
  try {
    response = await fetch(url, { ...init, signal, credentials: 'same-origin', headers })
  } finally {
    // A lost response can follow a committed change. Retire any reads
    // that started during this write as well as reads already in flight.
    settleWrite?.()
  }
  signal.throwIfAborted()
  if (requestGeneration !== generation || pendingBrowserLogout()) throw new Error('The workspace session changed.')
  if (response.status === 401) expireBrowserSession(owner)
  if (response.status === 423 && current.protection === 'ready') {
    void retireBrowserSessionForLock(owner)
    window.dispatchEvent(new Event('synapse-browser-lock'))
  }
  return response
}

  // Raw fetch bounds receipt of headers; JSON callers use browserRequest so that
  // the same deadline also covers a stalled response body.
  export async function browserFetch(path: string, options: RequestOptions = {}): Promise<Response> {
    return sessionOperation((signal, owner) => fetchAuthorized(path, options, signal, owner), options)
  }

export async function browserDownload(path: string, size: number, options: RequestOptions): Promise<Blob> {
  const guard = browserSessionGuard()
  return sessionOperation(async (signal, owner) => {
    const response = await fetchAuthorized(path, options, signal, owner)
    if (!response.ok) {
      const error: { detail?: unknown } = await response.json().catch(() => ({}))
      throw new BrowserRequestError(typeof error.detail === 'string' ? error.detail : 'Could not download the file.', response.status)
    }
    if (!response.body || !Number.isSafeInteger(size) || size < 1 || size > 5 * 1024 * 1024
      || response.headers.get('Content-Type')?.split(';')[0] !== 'application/json'
      || response.headers.get('Content-Length') !== String(size)) {
      void response.body?.cancel().catch(() => undefined)
      throw new Error('The file did not match the reviewed export.')
    }
    const stream = response.body.getReader()
    const bytes = new Uint8Array(size)
    const cancelStream = () => { void stream.cancel().catch(() => undefined) }
    signal.addEventListener('abort', cancelStream, { once: true })
    let offset = 0
    let complete = false
    try {
      for (;;) {
        const part = await stream.read()
        signal.throwIfAborted()
        guard()
        if (part.done) {
          complete = true
          break
        }
        if (offset + part.value.byteLength > size) throw new Error('The file exceeded the reviewed size.')
        bytes.set(part.value, offset)
        offset += part.value.byteLength
      }
    } finally {
      signal.removeEventListener('abort', cancelStream)
      if (!complete) cancelStream()
      stream.releaseLock()
    }
    if (offset !== size || browserLockPending()) throw new Error('The file or workspace protection changed.')
    return new Blob([bytes], { type: 'application/json' })
  }, options)
}

  export async function browserRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return sessionOperation(async (signal, owner) => {
    const requestGeneration = generation
    const headers = new Headers(options.headers)
    if (options.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    const response = await fetchAuthorized(path.startsWith('/api/v1/') ? path : '/api/v1' + path, { ...options, headers }, signal, owner)
    if (!response.ok) {
      const body: { detail?: unknown } = await response.json().catch(() => ({}))
      signal.throwIfAborted()
      if (requestGeneration !== generation || pendingBrowserLogout()) throw new Error('The workspace session changed.')
      throw new BrowserRequestError(typeof body.detail === 'string' ? body.detail : `Request failed (${response.status}). Please retry.`, response.status)
    }
    const body = response.status === 204 ? undefined as T : await response.json() as T
    signal.throwIfAborted()
    if (requestGeneration !== generation || pendingBrowserLogout()) throw new Error('The workspace session changed.')
    return body
  }, options)
}

export function beginBrowserLogout(userId: string): { intent: BrowserLogoutIntent; verify: () => Promise<void> } {
  const initial = pendingBrowserLogout() ? null : session
  const intent = stageBrowserLogout(userId)
  invalidateSession()
  announceBrowserLogout(userId)
  return { intent, verify: () => verifyBrowserLogout(intent, initial) }
}

// This operation intentionally survives the private-request fence. It cannot install
// session data and only revokes the explicitly selected account's current cookie.
export async function verifyBrowserLogout(intent: BrowserLogoutIntent, initial: BrowserSession | null = null): Promise<void> {
  return withRequestDeadline(async signal => {
    const guard = () => {
      signal.throwIfAborted()
      if (pendingBrowserLogout()?.generation !== intent.generation) throw new Error('The sign-out request changed. Retry to verify it.')
    }
    guard()
    let current = initial
    if (!current) {
      const response = await fetch('/api/v1/auth/web/session', { credentials: 'same-origin', cache: 'no-store', signal })
      guard()
      if (response.status === 401) return
      if (!response.ok) throw new Error('Could not verify sign-out. Check your connection and retry.')
      current = await response.json() as BrowserSession
      guard()
    }
    if (!intent.userId || current.user?.id !== intent.userId || typeof current.csrf_token !== 'string' || !current.csrf_token) {
      throw new Error('A different or unverifiable account is signed in. No session was revoked. Clear site data before using a shared device.')
    }
    const response = await fetch('/api/v1/auth/web/logout', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'X-CSRF-Token': current.csrf_token },
    })
    guard()
    if (response.status === 401 || response.status === 204) return
    if (!response.ok) throw new Error('Could not verify sign-out. Check your connection and retry.')
    const body: unknown = await response.json()
    guard()
    if (!body || typeof body !== 'object' || !('status' in body) || body.status !== 'ok') {
      throw new Error('Sign-out was not acknowledged. Retry to check the server session.')
    }
  }, SESSION_TIMEOUT_MS)
}
