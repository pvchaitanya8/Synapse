import { create } from 'zustand'
import { invoke } from '../platform/invoke'
import { beginBrowserLogout } from '../platform/browserSession'
import { acknowledgeBrowserLogout, pendingBrowserLogout, updateBrowserLogoutFeedback, type BrowserLogoutIntent } from '../platform/browserLogoutIntent'
import { clearDrafts, closeDraftDatabase } from '../platform/drafts'
import { isDesktop } from '../platform/runtime'
import { playSignature } from '../utils/soundEngine'

type AuthUser = {
  id: string
  email: string
  name: string
}

type StartGoogleOAuthResponse = {
  state_token?: string
  stateToken?: string
}

type PollGoogleOAuthResponse = {
  status: 'pending' | 'complete' | 'expired' | 'failed'
  user?: AuthUser
  error?: string
}
const nativeSignInStatuses = ['starting', 'waiting', 'protecting', 'checking_session', 'complete', 'recovery_required', 'cancelling', 'retired_preserved', 'cancelled'] as const
export type NativeSignIn = { operation: string; status: typeof nativeSignInStatuses[number]; running: boolean }
function signInView(value: unknown): NativeSignIn {
  if (!value || typeof value !== 'object' || !('operation' in value) || typeof value.operation !== 'string'
    || !('status' in value) || !nativeSignInStatuses.some(status => status === value.status)
    || !('running' in value) || typeof value.running !== 'boolean' || Object.keys(value).length !== 3
    || !value.operation || value.operation.length > 128 || /[^A-Za-z0-9_-]/.test(value.operation)) throw new Error('The protected sign-in state could not be checked.')
  const status = nativeSignInStatuses.find(status => status === value.status)
  if (!status) throw new Error('The protected sign-in state could not be checked.')
  return { operation: value.operation, status, running: value.running }
}

const nativeCredentialStatuses = ['clear', 'services_pending', 'sign_in_pending', 'legacy_review', 'compatibility_blocked', 'protection_unavailable',
  'storage_blocked', 'invalid_record', 'owner_unproven', 'refresh_uncertain', 'persistence_blocked'] as const
type NativeCredentialStatus = typeof nativeCredentialStatuses[number]
export type NativeCredentialIssue = Exclude<NativeCredentialStatus, 'clear' | 'services_pending'> | 'session_unavailable'
async function nativeCredentialStatus(): Promise<NativeCredentialStatus> {
  const value: unknown = await invoke('get_native_credential_status')
  return nativeCredentialStatuses.find(status => status === value) ?? 'storage_blocked'
}

type AuthState = {
  isAuthenticated: boolean
  user: AuthUser | null
  isAuthLoading: boolean
  isLocked: boolean
  failedAttempts: number
  nativeLogoutPending: boolean
  nativeCredentialIssue: NativeCredentialIssue | null
  isRecoveringCredentials: boolean
  nativeCredentialAction: 'check' | 'protect' | null
  nativeSignIn: NativeSignIn | null
  isObservingNativeSignIn: boolean
  nativeSignInAction: 'check' | 'recover' | 'cancel' | 'reopen' | null
  checkNativeSignInProgress: () => Promise<void>
  recoverNativeSignIn: () => Promise<void>
  cancelNativeSignIn: () => Promise<void>
  reopenNativeSignIn: () => Promise<void>
  retryCredentialRecovery: () => Promise<void>
  protectLegacyCredentials: () => Promise<void>
  isSigningOut: boolean
  logoutError: string | null
  checkAuthOnLaunch: () => Promise<void>
  startGoogleOAuth: () => Promise<void>
  logout: () => Promise<void>
  setLocked: () => void
  setUnlocked: () => void
  incrementFailedAttempts: () => void
  resetFailedAttempts: () => void
  skipLoginLocalDev: () => void
}

let browserLogoutWork: Promise<void> | null = null
let nativeLogoutWork: Promise<void> | null = null
let authAttempt = 0

// Renderer publication guard only. Native authorization remains authoritative.
export function captureAuthPublicationFence(): () => boolean {
  const attempt = authAttempt
  const captured = useAuthStore.getState()
  return () => {
    const current = useAuthStore.getState()
    return attempt === authAttempt && current.user?.id === captured.user?.id
      && current.isAuthenticated === captured.isAuthenticated
      && !current.isSigningOut && !current.nativeLogoutPending && !current.nativeCredentialIssue
  }
}

async function observeNativeSignIn(view: NativeSignIn, attempt: number, set: (update: Partial<AuthState>) => void): Promise<void> {
  let current = view
  const operation = view.operation
  set({ isObservingNativeSignIn: true })
  try {
    // Native owns the authorization deadline. Observer loss never cancels or
    // replays its request; an explicit read-only progress check can reconnect.
    while (attempt === authAttempt) {
      if (current.operation !== operation) throw new Error('The sign-in operation changed.')
      set({ nativeSignIn: current })
      if (current.status === 'complete' && !current.running) {
        const user = await invoke<AuthUser | null>('get_native_google_oauth_user', { operation })
        if (attempt !== authAttempt) return
        if (!user) throw new Error('The installed session could not be opened. Use the protection check.')
        set({ isAuthenticated: true, user, isLocked: true, nativeCredentialIssue: null, nativeSignIn: null })
        return
      }
      if (!current.running) {
        if (current.status === 'cancelled') set({ nativeCredentialIssue: null, nativeSignIn: null, logoutError: null })
        else set({ nativeCredentialIssue: 'sign_in_pending' })
        return
      }
      await new Promise<void>(resolve => window.setTimeout(resolve, 1000))
      if (attempt !== authAttempt) return
      current = signInView(await invoke('poll_google_oauth', { operation }))
    }
  } finally { if (attempt === authAttempt) set({ isObservingNativeSignIn: false }) }
}

async function finishNativeLogout(retainedSignIn: () => void): Promise<void> {
  const native = invoke('logout')
  const cleanup = import('../platform/resetBrowserData').then(({ resetBrowserData }) => resetBrowserData())
  const results = await Promise.allSettled([native, cleanup])
  // A completed local suspension is not completed broker cancellation. Only
  // the native status can classify that retained state, and failed renderer
  // cleanup must keep its own retry barrier regardless of native progress.
  if (results[0].status === 'rejected' && results[1].status === 'fulfilled') {
    try { if (await nativeCredentialStatus() === 'sign_in_pending') retainedSignIn() } catch { /* Keep the pending barrier. */ }
  }
  const failure = results.find(result => result.status === 'rejected')
  if (failure?.status === 'rejected') throw failure.reason
}

async function finishBrowserLogout(intent: BrowserLogoutIntent, verify: () => Promise<void>): Promise<void> {
  const cleanup = (async () => {
    const { resetBrowserData } = await import('../platform/resetBrowserData')
    resetBrowserData()
    if (intent.userId) {
      try { await clearDrafts(intent.userId); await closeDraftDatabase() }
      catch { throw new Error('Browser draft cleanup failed. Retry sign-out or clear site data before using a shared device.') }
    }
  })()
  // Always attempt revocation, even if local cleanup fails. Both must finish before
  // another sign-in is offered; a rejected Promise must not abandon its sibling.
  const results = await Promise.allSettled([verify(), cleanup])
  const failure = results.find(result => result.status === 'rejected')
  if (failure?.status === 'rejected') throw failure.reason
  acknowledgeBrowserLogout(intent)
}

async function recoverNativeCredentials(command: 'retry_native_credential_recovery' | 'protect_native_legacy_credentials',
  get: () => AuthState, set: (update: Partial<AuthState>) => void): Promise<void> {
  if (!isDesktop() || get().isRecoveringCredentials || get().nativeLogoutPending || nativeLogoutWork) return
  if (command === 'protect_native_legacy_credentials' && get().nativeCredentialIssue !== 'legacy_review') return
  const attempt = ++authAttempt
  set({ isRecoveringCredentials: true, nativeCredentialAction: command === 'protect_native_legacy_credentials' ? 'protect' : 'check', logoutError: null })
  try {
    await invoke(command)
    if (attempt !== authAttempt) return
    await get().checkAuthOnLaunch()
  } catch {
    if (attempt !== authAttempt) return
    let status: NativeCredentialStatus
    try { status = await nativeCredentialStatus() } catch { status = 'storage_blocked' }
    if (attempt !== authAttempt) return
    set({ nativeLogoutPending: status === 'services_pending', nativeCredentialIssue:
      status === 'services_pending' ? null : status === 'clear' ? 'session_unavailable' : status,
      logoutError: 'Credentials remain preserved. Recovery has not completed.' })
  } finally { set({ isRecoveringCredentials: false, nativeCredentialAction: null }) }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  isAuthenticated: false,
  user: null,
  isAuthLoading: true,
  isLocked: true,
  failedAttempts: 0,
  nativeLogoutPending: false,
  nativeCredentialIssue: null,
  isRecoveringCredentials: false,
  nativeCredentialAction: null,
  nativeSignIn: null,
  isObservingNativeSignIn: false,
  nativeSignInAction: null,
  checkNativeSignInProgress: async () => {
    const operation = get().nativeSignIn?.operation
    if (!operation || get().isObservingNativeSignIn || get().nativeSignInAction) return
    const attempt = ++authAttempt
    set({ nativeSignInAction: 'check', logoutError: null })
    try {
      const view = signInView(await invoke('get_native_google_oauth_state'))
      if (attempt !== authAttempt) return
      if (view.operation !== operation) throw new Error('The sign-in operation changed.')
      set({ nativeSignInAction: null })
      await observeNativeSignIn(view, attempt, set)
    } catch { if (attempt === authAttempt) set({ logoutError: 'Progress could not be checked. Protected sign-in remains retained.' }) }
    finally { if (attempt === authAttempt) set({ nativeSignInAction: null }) }
  },
  recoverNativeSignIn: async () => {
    const view = get().nativeSignIn
    if (!view || get().nativeSignInAction || get().isObservingNativeSignIn) return
    if (view.running || view.status === 'complete') { await get().checkNativeSignInProgress(); return }
    const operation = view.operation
    const attempt = ++authAttempt
    set({ nativeSignInAction: 'recover', logoutError: null })
    try {
      const result = signInView(await invoke('recover_native_google_oauth', { operation }))
      if (attempt !== authAttempt) return
      if (result.operation !== operation) throw new Error('The sign-in operation changed.')
      set({ nativeSignInAction: null })
      await observeNativeSignIn(result, attempt, set)
    } catch { if (attempt === authAttempt) set({ logoutError: 'Sign-in remains preserved. The uncertain request has not been repeated.' }) }
    finally { if (attempt === authAttempt) set({ nativeSignInAction: null }) }
  },
  cancelNativeSignIn: async () => {
    const operation = get().nativeSignIn?.operation
    if (!operation || get().nativeSignInAction === 'cancel') return
    const attempt = ++authAttempt
    set({ isAuthenticated: false, user: null, isLocked: true, nativeCredentialIssue: 'sign_in_pending',
      nativeSignInAction: 'cancel', isObservingNativeSignIn: false, logoutError: null })
    try {
      const view = signInView(await invoke('cancel_native_google_oauth', { operation }))
      if (attempt !== authAttempt) return
      if (view.operation !== operation) throw new Error('The sign-in operation changed.')
      set({ nativeSignInAction: null })
      await observeNativeSignIn(view, attempt, set)
    } catch { if (attempt === authAttempt) set({ logoutError: 'Cancellation could not be confirmed. Protected sign-in evidence remains retained.' }) }
    finally { if (attempt === authAttempt) set({ nativeSignInAction: null }) }
  },
  reopenNativeSignIn: async () => {
    const operation = get().nativeSignIn?.operation
    if (!operation || get().nativeSignInAction) return
    const attempt = authAttempt
    set({ nativeSignInAction: 'reopen' })
    try { await invoke('reopen_native_google_oauth', { operation }) }
    catch { if (attempt === authAttempt && get().nativeSignIn?.operation === operation) set({ logoutError: 'The browser could not be opened. Your protected sign-in remains retained.' }) }
    finally { if (attempt === authAttempt && get().nativeSignIn?.operation === operation) set({ nativeSignInAction: null }) }
  },
  isSigningOut: false,
  logoutError: null,
  checkAuthOnLaunch: async () => {
    if (nativeLogoutWork) return
    const attempt = ++authAttempt
    const current = () => attempt === authAttempt
    set({ isAuthLoading: true })
    try {
      if (isDesktop()) {
        const pending = await invoke<boolean>('get_native_logout_state')
        if (!current()) return
        set({ nativeLogoutPending: pending, logoutError: null })
        if (pending) { set({ isAuthenticated: false, user: null, isLocked: true }); return }
        const status = await nativeCredentialStatus()
        if (!current()) return
        set({ nativeLogoutPending: status === 'services_pending', nativeCredentialIssue:
          status === 'clear' || status === 'services_pending' ? null : status })
        if (status !== 'clear') {
          set({ isAuthenticated: false, user: null, isLocked: true })
          if (status === 'sign_in_pending') {
            try {
              const value: unknown = await invoke('get_native_google_oauth_state')
              if (!current()) return
              if (value) { const view = signInView(value); set({ nativeSignIn: view }); void observeNativeSignIn(view, attempt, set).catch(() => {
                if (current()) set({ logoutError: 'Sign-in observation stopped. Protected evidence remains retained.' })
              }) }
            } catch { /* Retain the protected recovery barrier. */ }
          }
          return
        }
      }
      const data = await invoke<AuthUser | null>('get_auth_state')
      if (!current()) return
      if (!data) {
        set({
          isAuthenticated: false,
          user: null,
          isLocked: true,
        })
        return
      }

      // This native check assesses local expiry/refresh availability, not live
      // server authority. Unavailability must never automatically sign out.
      try {
        await invoke('validate_auth_session')
      } catch {
        if (!current()) return
        let status: NativeCredentialStatus = 'clear'
        if (isDesktop()) {
          try { status = await nativeCredentialStatus() } catch { status = 'storage_blocked' }
        }
        if (!current()) return
        set({ isAuthenticated: false, user: null, isLocked: true,
          ...(isDesktop() ? { nativeLogoutPending: status === 'services_pending', nativeCredentialIssue:
            status === 'services_pending' ? null : status === 'clear' ? 'session_unavailable' : status } : {}) })
        return
      }

      if (!current()) return
      set({
        isAuthenticated: true,
        user: data,
        isLocked: true,
      })
    } catch {
      if (!current()) return
      set({
        isAuthenticated: false,
        user: null,
        isLocked: true,
        ...(isDesktop() ? { nativeCredentialIssue: 'storage_blocked', logoutError: null } : {}),
      })
    } finally {
      if (current()) set({ isAuthLoading: false })
    }
  },
  retryCredentialRecovery: () => recoverNativeCredentials('retry_native_credential_recovery', get, set),
  protectLegacyCredentials: () => recoverNativeCredentials('protect_native_legacy_credentials', get, set),
  startGoogleOAuth: async () => {
    if (nativeLogoutWork || get().nativeLogoutPending || get().isSigningOut) throw new Error('Finish the pending sign-out before signing in.')
    if (get().nativeCredentialIssue || get().isRecoveringCredentials) throw new Error('Resolve credential recovery before signing in.')
    if (isDesktop()) {
      if (get().nativeSignIn?.running) throw new Error('A sign-in is already in progress.')
      const attempt = ++authAttempt
      set({ isAuthenticated: false, user: null, isLocked: true, nativeSignIn: null, isObservingNativeSignIn: false, nativeSignInAction: null, logoutError: null })
      try {
        const view = signInView(await invoke('start_google_oauth'))
        if (attempt !== authAttempt) return
        set({ nativeSignIn: view, nativeCredentialIssue: 'sign_in_pending' })
        await observeNativeSignIn(view, attempt, set)
      } catch {
        if (attempt !== authAttempt) return
        if (get().nativeSignIn) {
          set({ nativeCredentialIssue: 'sign_in_pending', logoutError: 'Sign-in did not complete. Check its preserved state before starting again.' })
        } else {
          let status: NativeCredentialStatus
          try { status = await nativeCredentialStatus() } catch { status = 'storage_blocked' }
          if (attempt !== authAttempt) return
          set({ nativeLogoutPending: status === 'services_pending', nativeCredentialIssue:
            status === 'clear' || status === 'services_pending' ? null : status })
          throw new Error('Sign-in could not start. Check device protection or try again.')
        }
      }
      return
    }
    const attempt = ++authAttempt
    const guard = () => { if (attempt !== authAttempt) throw new Error('This sign-in attempt is no longer active.') }
    const startResponse = await invoke<StartGoogleOAuthResponse>(
      'start_google_oauth',
    )
    guard()
    const stateToken = startResponse.state_token ?? startResponse.stateToken
    if (!stateToken) {
      throw new Error('Missing OAuth state token')
    }

    const pollIntervalMs = 2000
    const maxDurationMs = 120000
    const deadline = Date.now() + maxDurationMs

    while (Date.now() < deadline) {
      let pollResponse: PollGoogleOAuthResponse
      try { pollResponse = await invoke<PollGoogleOAuthResponse>('poll_google_oauth', { stateToken }) }
      catch (failure) {
        guard()
        if (isDesktop()) {
          let status: NativeCredentialStatus
          try { status = await nativeCredentialStatus() } catch { status = 'storage_blocked' }
          guard()
          if (status !== 'clear') set({ nativeLogoutPending: status === 'services_pending',
            nativeCredentialIssue: status === 'services_pending' ? null : status })
        }
        throw failure
      }
      guard()

      if (pollResponse.status === 'complete') {
        if (!pollResponse.user) {
          throw new Error('Authentication completed without user data')
        }
        set({
          isAuthenticated: true,
          user: pollResponse.user,
          isLocked: true,
        })
        return
      }

      if (pollResponse.status === 'expired') {
        set({
          isAuthenticated: false,
          user: null,
        })
        throw new Error('Authentication expired')
      }

      if (pollResponse.status === 'failed') {
        set({
          isAuthenticated: false,
          user: null,
        })
        throw new Error(pollResponse.error ?? 'Authentication failed')
      }

      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, pollIntervalMs)
      })
      guard()
    }

    set({
      isAuthenticated: false,
      user: null,
    })
    throw new Error('Authentication expired')
  },
  logout: async () => {
    if (isDesktop()) {
      if (nativeLogoutWork) return nativeLogoutWork
      const attempt = ++authAttempt
      set({ isAuthenticated: false, user: null, isLocked: true, isAuthLoading: false,
        nativeLogoutPending: true, isSigningOut: true, logoutError: null, failedAttempts: 0, nativeSignIn: null, isObservingNativeSignIn: false, nativeSignInAction: null })
      nativeLogoutWork = finishNativeLogout(() => {
        if (attempt === authAttempt) set({ nativeLogoutPending: false, nativeCredentialIssue: 'sign_in_pending' })
      })
      try {
        await nativeLogoutWork
        if (attempt === authAttempt) set({ nativeLogoutPending: false, nativeCredentialIssue: null, logoutError: null })
      } catch (failure) {
        if (attempt === authAttempt) set({ logoutError: typeof failure === 'string' ? failure : failure instanceof Error ? failure.message
          : 'Sign-out is unconfirmed. Retry before using a shared device.' })
        throw failure
      } finally { nativeLogoutWork = null; set({ isSigningOut: false }) }
      return
    } else {
      if (browserLogoutWork) return browserLogoutWork
      const userId = get().user?.id ?? pendingBrowserLogout()?.userId
      if (!userId) throw new Error('The pending sign-out cannot be identified. Clear site data before using a shared device.')
      const { intent, verify } = beginBrowserLogout(userId)
      authAttempt++
      set({ isAuthenticated: false, user: null, isLocked: true, isAuthLoading: false })
      browserLogoutWork = finishBrowserLogout(intent, verify)
      try { await browserLogoutWork }
      catch (failure) {
        updateBrowserLogoutFeedback(false, failure instanceof Error && !(failure instanceof TypeError)
          ? failure.message : 'Server sign-out is unconfirmed. Check your connection and retry.')
        throw failure
      } finally { browserLogoutWork = null }
      return
    }
  },
  setLocked: () => { playSignature(1, 'app_locked'); set({ isLocked: true }) },
  setUnlocked: () => {
    if (!get().isAuthenticated || get().nativeLogoutPending || get().nativeCredentialIssue || get().isSigningOut) return
    playSignature(2, 'app_unlocked'); set({ isLocked: false })
  },
  incrementFailedAttempts: () =>
    set((state) => ({ failedAttempts: state.failedAttempts + 1 })),
  resetFailedAttempts: () => set({ failedAttempts: 0 }),
  skipLoginLocalDev: () => {
    if (!import.meta.env.DEV || !isDesktop()) throw new Error('Local QA sign-in is unavailable in this build.')
    if (nativeLogoutWork || get().nativeLogoutPending || get().isSigningOut) throw new Error('Finish the pending sign-out before signing in.')
    if (get().nativeCredentialIssue || get().isRecoveringCredentials) throw new Error('Resolve credential recovery before signing in.')
    authAttempt++
    set({
      isAuthenticated: true,
      isAuthLoading: false,
      user: { id: 'local-dev-user', email: 'local-tester@example.test', name: 'Local Tester' },
      isLocked: false,
    })
  },
}))
