import { useCallback, useState, useEffect, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Navigate, Route, Routes } from 'react-router-dom'
import PinSetupScreen from './screens/PinSetupScreen'
import OnboardingScreen from './screens/OnboardingScreen'
import FeedbackWidget from './components/FeedbackWidget'
import QuickCaptureOverlay from './components/QuickCaptureOverlay'
import { useGlobalCapture } from './hooks/useGlobalCapture'
import Dashboard from './screens/Dashboard'
import LoginScreen from './screens/LoginScreen'
import LockScreen from './screens/LockScreen'
import UnlockAnimation from './components/UnlockAnimation'
import KeyboardShortcutCheatsheet from './components/KeyboardShortcutCheatsheet'
import CommandPalette from './components/CommandPalette'
import { ErrorBoundary } from './components/ErrorBoundary'
import { captureAuthPublicationFence, useAuthStore } from './store/authStore'
import ProtectionRecoveryScreen from './screens/ProtectionRecoveryScreen'
import { NATIVE_PROTECTION_CHANGED, readNativeProtection, type NativeProtectionState } from './platform/nativeProtection'
import { useNotificationStore } from './store/notificationStore'
import { useThemeStore } from './store/themeStore'
import { useOnboardingStore } from './store/onboardingStore'
import { useInactivityLock } from './hooks/useInactivityLock'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import UpdateChecker from './components/UpdateChecker'

export default function App() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
  const user = useAuthStore((state) => state.user)
  const isLocked = useAuthStore((state) => state.isLocked)
  const isAuthLoading = useAuthStore((state) => state.isAuthLoading)
  const checkAuthOnLaunch = useAuthStore((state) => state.checkAuthOnLaunch)
  const setUnlocked = useAuthStore((state) => state.setUnlocked)
  const fetchNotifications = useNotificationStore((state) => state.fetchNotifications)

  const isOnboardingComplete = useOnboardingStore((state) => state.isComplete)
  const isOnboardingLoading = useOnboardingStore((state) => state.isLoading)
  const checkOnboardingCompletion = useOnboardingStore((state) => state.checkCompletion)

  const [protection, setProtection] = useState<{ state: NativeProtectionState; current: () => boolean } | null>(null)
  const protectionRequest = useRef(0)
  const [unlockAnimation, setUnlockAnimation] = useState<number | null>(null)
  const unlockSequence = useRef(0)
  const unlockOwner = useRef<{ id: number; guard: () => void } | null>(null)
  const [protectionNotice, setProtectionNotice] = useState<{ text: string; current: () => boolean } | null>(null)
  const currentProtection = protection?.current() ? protection.state : null
  const isCryptoInitialized = currentProtection === null ? null : currentProtection.status === 'configured'
  const publishProtection = useCallback((state: NativeProtectionState) => {
    if ((state.status !== 'configured' || state.locked) && !useAuthStore.getState().isLocked) useAuthStore.getState().setLocked()
    setProtection({ state, current: captureAuthPublicationFence() })
  }, [])
  const refreshProtection = useCallback(async () => {
    const request = ++protectionRequest.current
    const current = captureAuthPublicationFence()
    unlockOwner.current = null
    setUnlockAnimation(null)
    setProtection(null)
    let state = await readNativeProtection()
    if (request !== protectionRequest.current || !current()) return
    if (state.status === 'blocked' || state.status === 'interrupted'
      || state.status === 'configured' && state.locked && !useAuthStore.getState().isLocked) {
      try { await invoke('lock_app') } catch { state = { status: 'blocked' } }
    }
    if (request !== protectionRequest.current || !current()) return
    publishProtection(state)
  }, [publishProtection])
  const [isCheatsheetOpen, setIsCheatsheetOpen] = useState(false)
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false)

  const handleUnlockSuccess = useCallback((guard: () => void) => {
    try { guard() } catch { return }
    const protectionGeneration = protectionRequest.current
    const id = ++unlockSequence.current
    unlockOwner.current = { id, guard: () => {
      if (protectionGeneration !== protectionRequest.current) throw new Error('Protection changed. Unlock again.')
      guard()
    } }
    setUnlockAnimation(id)
  }, [])

  const handleUnlockAnimationComplete = useCallback((id: number) => {
    const owner = unlockOwner.current
    if (!owner || owner.id !== id) return
    unlockOwner.current = null
    try {
      owner.guard()
    } catch {
      setUnlockAnimation(null)
      return
    }
    setUnlocked()
    setProtectionNotice(null)
    window.requestAnimationFrame(() => {
      if (unlockSequence.current === id) setUnlockAnimation(null)
    })
  }, [setUnlocked])

  useInactivityLock()

  useEffect(() => {
    const theme = useThemeStore.getState().theme
    document.documentElement.setAttribute('data-theme', theme)
  }, [])

  useGlobalCapture(isAuthenticated && !isLocked && !isAuthLoading && isCryptoInitialized === true)

  useEffect(() => {
    if (!isAuthenticated || isLocked || isAuthLoading || isCryptoInitialized !== true) {
      return undefined
    }

    void fetchNotifications()
    const intervalId = window.setInterval(() => {
      void fetchNotifications()
    }, 30000)

    return () => window.clearInterval(intervalId)
  }, [fetchNotifications, isAuthenticated, isAuthLoading, isCryptoInitialized, isLocked])

  useGlobalShortcuts({
    enabled: isAuthenticated && !isLocked && !isAuthLoading && isCryptoInitialized === true && !isCommandPaletteOpen && !isCheatsheetOpen,
    onOpenCommandPalette: () => setIsCommandPaletteOpen(true),
    onToggleCheatsheet: () => setIsCheatsheetOpen((prev) => !prev),
  })

  // Run auth bootstrap only once on app mount per step requirements.
   
  useEffect(() => {
    checkAuthOnLaunch()
  }, [checkAuthOnLaunch])

  // Typed protection belongs to the current account/read, including same-user
  // re-entry. An error is a recovery boundary, never permission for fresh setup.
  useEffect(() => {
    let cancelled = false
    const requestOwner = protectionRequest
    queueMicrotask(() => { if (!cancelled && isAuthenticated && !isAuthLoading) void refreshProtection() })
    const changed = (event: Event) => {
      if (!useAuthStore.getState().isAuthenticated) return
      const source: unknown = event instanceof CustomEvent ? event.detail : undefined
      if (source === 'pin-change' || source === 'pin-change-complete' || source === 'pin-setup') {
        setProtectionNotice({ current: captureAuthPublicationFence(), text: source === 'pin-change-complete'
          ? 'PIN changed. The workspace is locked. Unlock with the new PIN to continue.'
          : source === 'pin-change'
            ? 'The PIN change could not be confirmed. Keep both previous and new PINs. Use the PIN that opens saved protection; do not reset.'
            : 'PIN setup could not be confirmed. Keep the PIN you entered and check saved protection; do not reset.' })
      }
      void refreshProtection()
    }
    window.addEventListener(NATIVE_PROTECTION_CHANGED, changed)
    return () => { cancelled = true; requestOwner.current++; window.removeEventListener(NATIVE_PROTECTION_CHANGED, changed) }
  }, [isAuthenticated, isAuthLoading, user, refreshProtection])

  // Check onboarding completion when authenticated
  useEffect(() => {
    if (isAuthenticated && isCryptoInitialized === true && !isLocked) {
      void checkOnboardingCompletion()
    }
  }, [checkOnboardingCompletion, isAuthenticated, isCryptoInitialized, isLocked])

  if (isAuthenticated && currentProtection && (currentProtection.status === 'blocked' || currentProtection.status === 'interrupted')) {
    return <ProtectionRecoveryScreen state={currentProtection} onChecked={publishProtection} onSignOut={() => useAuthStore.getState().logout()} />
  }


  if (isAuthLoading || (!isLocked && isOnboardingLoading) || (isAuthenticated && isCryptoInitialized === null)) {
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: 'radial-gradient(circle at top, color-mix(in srgb, var(--accent-blue-bright) 15%, transparent), var(--bg-base) 58%)' }}>
        <h1 className="animate-pulse text-3xl font-bold text-[var(--text-primary)]">◈ Synapse</h1>
      </div>
    )
  }

  if (isAuthenticated && currentProtection?.status === 'uninitialized') {
    return <PinSetupScreen onSetupComplete={() => { void refreshProtection() }} />
  }

  return (
    <>
      {/* Skip-to-content link: visible only on focus for keyboard users */}
      <a
        href="#main-content"
        style={{
          position: 'fixed',
          top: '-100px',
          left: '16px',
          zIndex: 9999,
          padding: '8px 16px',
          backgroundColor: 'var(--accent-blue-bright)',
          color: 'var(--text-on-accent)',
          borderRadius: 'var(--radius-md)',
          fontFamily: 'var(--font-ui)',
          fontSize: '14px',
          fontWeight: 600,
          textDecoration: 'none',
          transition: 'top 150ms ease',
          outline: 'none',
        }}
        onClick={(e) => {
          e.preventDefault()
          const main = document.querySelector<HTMLElement>('[role="main"]')
          main?.focus()
        }}
        onFocus={(e) => { e.currentTarget.style.top = '16px' }}
        onBlur={(e) => { e.currentTarget.style.top = '-100px' }}
      >
        Skip to main content
      </a>

      <div id="app-content" style={{ outline: 'none' }}>
        <ErrorBoundary>
        <Routes>
          <Route
            path="/login"
            element={!isAuthenticated ? <LoginScreen /> : <Navigate to={isLocked ? '/lock' : isOnboardingComplete ? '/dashboard' : '/onboarding'} replace />}
          />
          <Route
            path="/onboarding"
            element={
              isAuthenticated && isCryptoInitialized && !isLocked && !isOnboardingComplete ? (
                <OnboardingScreen
                  onComplete={() => { void refreshProtection() }}
                  isCryptoInitialized={isCryptoInitialized === true}
                />
              ) : (
                <Navigate to={isAuthenticated ? (isCryptoInitialized ? (isLocked ? '/lock' : '/dashboard') : '/setup-pin') : '/login'} replace />
              )
            }
          />
          <Route
            path="/setup-pin"
            element={
              isAuthenticated && !isCryptoInitialized && isOnboardingComplete ? (
                <PinSetupScreen onSetupComplete={() => { void refreshProtection() }} />
              ) : (
                <Navigate to={isAuthenticated ? (!isOnboardingComplete ? '/onboarding' : '/lock') : '/login'} replace />
              )
            }
          />
          <Route
            path="/lock"
            element={
              isAuthenticated && isCryptoInitialized && isLocked ? (
                <LockScreen onUnlockSuccess={handleUnlockSuccess} onSignOut={() => useAuthStore.getState().logout()}
                  notice={protectionNotice?.current() ? protectionNotice.text : undefined} />
              ) : (
                <Navigate to={isAuthenticated ? (isCryptoInitialized ? (isOnboardingComplete ? '/dashboard' : '/onboarding') : '/setup-pin') : '/login'} replace />
              )
            }
          />
          <Route
            path="/dashboard"
            element={
              isAuthenticated && isCryptoInitialized && !isLocked && isOnboardingComplete ? (
                <Dashboard />
              ) : (
                <Navigate to={isAuthenticated ? (isCryptoInitialized ? (isLocked ? '/lock' : '/onboarding') : '/setup-pin') : '/login'} replace />
              )
            }
          />
          <Route
            path="*"
            element={
              <Navigate
                to={
                  !isAuthenticated ? '/login' : !isCryptoInitialized ? '/setup-pin'
                    : isLocked ? '/lock' : !isOnboardingComplete ? '/onboarding' : '/dashboard'
                }
                replace
              />
            }
          />
        </Routes>
        </ErrorBoundary>
      </div>

      <QuickCaptureOverlay />
      {isAuthenticated && !isLocked && <FeedbackWidget />}
      {unlockAnimation !== null && (
        <UnlockAnimation key={unlockAnimation} onComplete={() => handleUnlockAnimationComplete(unlockAnimation)} />
      )}
      <KeyboardShortcutCheatsheet
        isOpen={isCheatsheetOpen}
        onClose={() => setIsCheatsheetOpen(false)}
      />
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
      />
      <UpdateChecker />
    </>
  )
}
