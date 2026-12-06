import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRight, RefreshCw, ShieldCheck } from './components/ui/icons'
import { browserLockPending, browserSessionGuard, clearBrowserSession, currentBrowserSession,
  loadBrowserSession, requestBrowserLock, retireBrowserSessionForLock, watchBrowserLock, watchBrowserLogout } from './platform/browserSession'
import { browserLogoutFeedback, pendingBrowserLogout, watchBrowserLogoutIntent } from './platform/browserLogoutIntent'
import { browserDraftStorageStatus, clearDrafts, closeDraftDatabase } from './platform/drafts'
import { browserDraftKeyReady } from './platform/browserDraftKeyring'
import { resetBrowserData } from './platform/resetBrowserData'
import { useAuthStore } from './store/authStore'
import { useSettingsStore } from './store/settingsStore'
import { SynapseMarkIcon } from './components/icons'
import BrowserOnboarding from './components/BrowserOnboarding'
import BrowserProtection from './components/BrowserProtection'
import BrowserDraftProtection from './components/BrowserDraftProtection'
import { Button } from './components/ui/Button'
import NavigationGuard from './components/NavigationGuard'

const ResearchWorkspace = lazy(() => import('./screens/ResearchWorkspace'))

export default function BrowserApp() {
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const locked = useAuthStore(state => state.isLocked)
  const user = useAuthStore(state => state.user)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lockPending, setLockPending] = useState(browserLockPending)
  const [needsProtectionSetup, setNeedsProtectionSetup] = useState(false)
  const [onboardingRequired, setOnboardingRequired] = useState(false)
  const [draftSettlementFailed, setDraftSettlementFailed] = useState(false)
  const [draftAccess, setDraftAccess] = useState<{ userId: string; stage: 'enroll' | 'unlock' | 'ready' | 'blocked' } | null>(null)
  const [pendingLogout, setPendingLogout] = useState(pendingBrowserLogout)
  const pendingLogoutGeneration = pendingLogout?.generation
  const [logoutFeedback, setLogoutFeedback] = useState(browserLogoutFeedback)
  const lifecycle = useRef({ mounted: false, sequence: 0 })
  const check = useCallback(async () => {
    const request = ++lifecycle.current.sequence
    const current = () => lifecycle.current.mounted && lifecycle.current.sequence === request && !pendingBrowserLogout()
    if (pendingBrowserLogout()) {
      clearBrowserSession()
      resetBrowserData()
      useAuthStore.setState({ user: null, isAuthenticated: false, isLocked: true, isAuthLoading: false })
      setOnboardingRequired(false)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const session = await loadBrowserSession()
      // Transport validation can finish before the entry screen receives its result.
      if (!current() || currentBrowserSession() !== session) return
      const pendingLock = browserLockPending()
      const eligible = session?.protection === 'ready' && !pendingLock
      const guard = browserSessionGuard()
      let access: typeof draftAccess = null
      if (session && eligible) {
        const userId = session.user.id
        try {
          const stage = browserDraftKeyReady(userId) ? 'ready' : await browserDraftStorageStatus(userId)
          access = { userId, stage }
        } catch {
          access = { userId, stage: 'blocked' }
        }
      }
      if (!current()) return
      guard()
      setDraftAccess(access)
      setLockPending(pendingLock)
      const previous = useAuthStore.getState()
      if (previous.user?.id !== session?.user.id || (!previous.isLocked && access?.stage !== 'ready')) resetBrowserData()
      useAuthStore.setState({ user: session?.user ?? null, isAuthenticated: Boolean(session), isLocked: pendingLock || session?.protection !== 'ready', isAuthLoading: false })
      setNeedsProtectionSetup(session?.protection === 'setup')
      setOnboardingRequired(session?.onboarding_completed === false)
    } catch (failure) {
      if (!current()) return
      clearBrowserSession()
      resetBrowserData()
      useAuthStore.setState({ user: null, isAuthenticated: false, isLocked: true, isAuthLoading: false })
      setError(failure instanceof Error ? failure.message : 'Could not check your session.')
    }
    finally { if (current()) setLoading(false) }
  }, [])
  useEffect(() => {
    const owner = lifecycle.current
    owner.mounted = true
    void check()
    const expired = () => {
      lifecycle.current.sequence++
      setLoading(false)
      resetBrowserData()
      setDraftAccess(null)
      useAuthStore.setState({ user: null, isAuthenticated: false, isLocked: true, isAuthLoading: false })
      setOnboardingRequired(false)
      setError('Your session expired. Sign in again to recover your work.')
    }
    window.addEventListener('synapse-session-expired', expired)
    const stopWatching = watchBrowserLogout(userId => {
      expired()
      setError('You signed out in another tab.')
      const request = lifecycle.current.sequence
      const current = () => lifecycle.current.mounted && lifecycle.current.sequence === request
      void clearDrafts(userId)
        .then(() => { if (current()) closeDraftDatabase() })
        .catch(() => { if (current()) setError('Signed out. Browser draft cleanup failed; clear site data before using a shared device.') })
    })
    const stopIntent = watchBrowserLogoutIntent(source => {
      const intent = pendingBrowserLogout()
      setPendingLogout(intent)
      setLogoutFeedback(browserLogoutFeedback())
      if (source === 'other') setError('You signed out in another tab.')
      else if (source === 'local' && !intent) setError(null)
      if (intent) {
        lifecycle.current.sequence++
        clearBrowserSession()
        resetBrowserData()
        setDraftAccess(null)
        useAuthStore.setState({ user: null, isAuthenticated: false, isLocked: true, isAuthLoading: false })
        setOnboardingRequired(false)
        setLoading(false)
      }
    })
    const conceal = () => {
      const sequence = ++lifecycle.current.sequence
      const settlement = retireBrowserSessionForLock()
      resetBrowserData()
      setDraftAccess(null)
      useAuthStore.setState({ isLocked: true })
      setLockPending(browserLockPending())
      return { sequence, settlement }
    }
    const hideWorkspace = () => {
      if (useAuthStore.getState().isAuthenticated) setLoading(true)
    }
    const checkProtection = () => {
      if (document.hidden) hideWorkspace()
      else if (useAuthStore.getState().isAuthenticated) void check()
    }
    const stopLock = watchBrowserLock(() => {
      const { sequence, settlement } = conceal()
      void settlement.then(saved => {
        if (!owner.mounted || sequence !== owner.sequence) return
        if (!saved) setDraftSettlementFailed(true)
        checkProtection()
      })
    })
    const authorityChanged = () => {
      resetBrowserData()
      setDraftAccess(null)
      useAuthStore.setState({ isLocked: true })
      checkProtection()
    }
    window.addEventListener('synapse-browser-authority-changed', authorityChanged)
    document.addEventListener('visibilitychange', checkProtection)
    window.addEventListener('pageshow', checkProtection)
    window.addEventListener('pagehide', hideWorkspace)
    const cleanupFailed = () => setError('Signed out. Browser draft cleanup failed; clear site data before using a shared device.')
    const checkpointFailed = () => setDraftSettlementFailed(true)
    window.addEventListener('synapse-draft-cleanup-failed', cleanupFailed)
    window.addEventListener('synapse-browser-checkpoint-failed', checkpointFailed)
    return () => {
      owner.mounted = false; owner.sequence++
      stopLock()
      window.removeEventListener('synapse-browser-authority-changed', authorityChanged)
      document.removeEventListener('visibilitychange', checkProtection)
      window.removeEventListener('pageshow', checkProtection)
      window.removeEventListener('synapse-browser-checkpoint-failed', checkpointFailed)
      window.removeEventListener('pagehide', hideWorkspace)
      window.removeEventListener('synapse-session-expired', expired); window.removeEventListener('synapse-draft-cleanup-failed', cleanupFailed); stopWatching(); stopIntent()
    }
  }, [check])
  useEffect(() => {
    if (pendingLogoutGeneration) {
      document.title = 'Sign out - Synapse'
      document.getElementById('signout-title')?.focus()
    }
  }, [pendingLogoutGeneration])
  const draftStage = draftAccess?.userId === user?.id ? draftAccess?.stage : undefined
  const workspaceOpen = authenticated && !locked && !onboardingRequired && draftStage === 'ready'
  useEffect(() => {
    if (!workspaceOpen || pendingLogoutGeneration) return
    const { refreshBrowserMode, retireBrowserMode } = useSettingsStore.getState()
    let request: AbortController | undefined
    const refresh = () => {
      request?.abort()
      if (document.visibilityState !== 'visible') return
      request = new AbortController()
      void refreshBrowserMode(request.signal).catch(() => undefined)
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      request?.abort()
      document.removeEventListener('visibilitychange', refresh)
      retireBrowserMode()
    }
  }, [pendingLogoutGeneration, user?.id, workspaceOpen])
  if (pendingLogout) return <main className="research-login">
    <div className="research-wordmark"><SynapseMarkIcon size={26} /><span>Synapse</span></div>
    <section aria-labelledby="signout-title">
      <ShieldCheck size={32} className="research-login-icon" aria-hidden="true" />
      <h1 id="signout-title" tabIndex={-1}>Finish signing out</h1>
      <p>Your workspace is closed on this browser. Server sign-out still needs confirmation.</p>
      {!pendingLogout.durable && <div className="research-error" role="alert">Browser storage is unavailable. Do not reload or use a shared device until sign-out is verified; clear site data if needed.</div>}
      {logoutFeedback.error && <div className="research-error" role="alert">{logoutFeedback.error}</div>}
      <Button aria-busy={logoutFeedback.busy} disabled={logoutFeedback.busy || !pendingLogout.userId} style={{ minWidth: 160, minHeight: 44 }}
        onClick={() => void useAuthStore.getState().logout().catch(() => undefined)}>
        {logoutFeedback.busy ? 'Signing out...' : 'Retry sign out'}
      </Button>
    </section>
    <footer>Sign-out retries never reopen private content.</footer>
  </main>
  if (authenticated && !locked && user && (draftStage === 'enroll' || draftStage === 'unlock')) {
    return <>
      {loading && <main className="sapphire sapphire-access-status" role="status">Checking browser protection...</main>}
      <div hidden={loading} inert={loading}>
        <BrowserDraftProtection key={user.id + draftStage} userId={user.id} action={draftStage}
          onReady={() => void check()} onRetry={() => void check()} />
      </div>
    </>
  }
  if (loading && !workspaceOpen) return <main className="sapphire sapphire-access-status" role="status"><SynapseMarkIcon size={28} aria-hidden />Opening your workspace...</main>
  if (authenticated && lockPending) return <main className="research-login">
    <section>
      <h1>Confirm App Lock</h1>
      <p>Your workspace is hidden. Synapse is waiting for the server to confirm the lock.</p>
      {draftSettlementFailed && <p role="alert">Some pending edits could not be confirmed saved. Check Recovery after unlocking.</p>}
      <Button onClick={() => void requestBrowserLock().catch(() => setError('App Lock has not been confirmed.'))}>Retry lock</Button>
      {error && <p role="alert">{error}</p>}
    </section>
  </main>
  if (authenticated && locked) return <BrowserProtection setup={needsProtectionSetup} draftSettlementFailed={draftSettlementFailed}
    onReady={() => { setDraftSettlementFailed(false); void check() }} />
  if (authenticated && draftStage !== 'ready') return <main className="research-login">
    <section>
      <h1>Browser drafts are unavailable</h1>
      <p role="alert">Could not verify this browser’s draft protection. Existing drafts were kept.</p>
      <Button onClick={() => void check()}>Check browser protection</Button>
    </section>
  </main>
  if (authenticated && !locked && onboardingRequired) return <BrowserOnboarding name={user?.name} onComplete={() => setOnboardingRequired(false)} />
  if (workspaceOpen) return <>
    {loading && <main className="sapphire sapphire-access-status" role="status"><SynapseMarkIcon size={28} aria-hidden />Checking workspace access...</main>}
    <div hidden={loading} inert={loading}>
      <NavigationGuard><Suspense fallback={<main className="sapphire sapphire-access-status" role="status"><SynapseMarkIcon size={28} aria-hidden />Loading workspace...</main>}><ResearchWorkspace /></Suspense></NavigationGuard>
    </div>
  </>
  return <main className="research-login">
    <div className="research-wordmark"><SynapseMarkIcon size={26} /><span>Synapse</span></div>
    <section>
      <ShieldCheck size={32} className="research-login-icon" aria-hidden="true" />
      <h1>A place for your thinking.</h1>
      <p>Open your notes, ideas, and plans in one connected workspace.</p>
      <a className="research-primary" href="/api/v1/auth/web/login">Continue with Google <ArrowRight size={18} /></a>
      {(error || new URLSearchParams(window.location.search).has('signin')) && <div className="research-error" role="alert">{error ?? 'Sign-in did not complete. Please try again.'}</div>}
      {draftSettlementFailed && <p role="status">Some pending edits could not be confirmed saved. Sign in again to check Recovery.</p>}
      {error && <button type="button" className="research-quiet" onClick={() => void check()}><RefreshCw size={16} /> Check connection</button>}
    </section>
    <footer>Your cloud workspace. Local vaults stay on your desktop.</footer>
  </main>
}
