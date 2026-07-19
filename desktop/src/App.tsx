import { useCallback, useState, useEffect } from 'react'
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
import { useAuthStore } from './store/authStore'
import { useNotificationStore } from './store/notificationStore'
import { useThemeStore } from './store/themeStore'
import { useOnboardingStore } from './store/onboardingStore'
import { useInactivityLock } from './hooks/useInactivityLock'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import UpdateChecker from './components/UpdateChecker'

export default function App() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
  const isLocked = useAuthStore((state) => state.isLocked)
  const isAuthLoading = useAuthStore((state) => state.isAuthLoading)
  const checkAuthOnLaunch = useAuthStore((state) => state.checkAuthOnLaunch)
  const setUnlocked = useAuthStore((state) => state.setUnlocked)
  const fetchNotifications = useNotificationStore((state) => state.fetchNotifications)

  const isOnboardingComplete = useOnboardingStore((state) => state.isComplete)
  const isOnboardingLoading = useOnboardingStore((state) => state.isLoading)
  const checkOnboardingCompletion = useOnboardingStore((state) => state.checkCompletion)

  const [isCryptoInitialized, setIsCryptoInitialized] = useState<boolean | null>(null)
  const [showUnlockAnimation, setShowUnlockAnimation] = useState(false)
  const [isCheatsheetOpen, setIsCheatsheetOpen] = useState(false)
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false)

  const handleUnlockSuccess = useCallback(() => {
    setShowUnlockAnimation(true)
  }, [])

  const handleUnlockAnimationComplete = useCallback(() => {
    setUnlocked()
    window.requestAnimationFrame(() => {
      setShowUnlockAnimation(false)
    })
  }, [setUnlocked])

  useInactivityLock()

  useEffect(() => {
    const checkCrypto = async () => {
      try {
        const initialized = await invoke<boolean>('is_crypto_initialized')
        setIsCryptoInitialized(initialized)
      } catch {
        setIsCryptoInitialized(false)
      }
    }
    void checkCrypto()
  }, [])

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
    enabled: isAuthenticated && !isLocked && !isAuthLoading && !isCommandPaletteOpen && !isCheatsheetOpen,
    onOpenCommandPalette: () => setIsCommandPaletteOpen(true),
    onToggleCheatsheet: () => setIsCheatsheetOpen((prev) => !prev),
  })

  // Run auth bootstrap only once on app mount per step requirements.
   
  useEffect(() => {
    checkAuthOnLaunch()
  }, [checkAuthOnLaunch])

  // Re-evaluate crypto state when authentication changes.
  // When user logs out (e.g. account deletion), reset to null to force re-check.
  // When user logs in, re-poll the backend to get fresh state.
  useEffect(() => {
    if (isAuthenticated) {
      const checkCrypto = async () => {
        try {
          const initialized = await invoke<boolean>('is_crypto_initialized')
          setIsCryptoInitialized(initialized)
        } catch {
          setIsCryptoInitialized(false)
        }
      }
      void checkCrypto()
    } else {
      // User logged out — reset so next login forces re-evaluation
      let cancelled = false
      Promise.resolve().then(() => {
        if (!cancelled) setIsCryptoInitialized(null)
      })
      return () => {
        cancelled = true
      }
    }
  }, [isAuthenticated])

  // Check onboarding completion when authenticated
  useEffect(() => {
    if (isAuthenticated) {
      void checkOnboardingCompletion()
    }
  }, [checkOnboardingCompletion, isAuthenticated])

  if (isAuthLoading || isOnboardingLoading || (isAuthenticated && isCryptoInitialized === null)) {
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: 'radial-gradient(circle at top, color-mix(in srgb, var(--accent-blue-bright) 15%, transparent), var(--bg-base) 58%)' }}>
        <h1 className="animate-pulse text-3xl font-bold text-[var(--text-primary)]">◈ Synapse</h1>
      </div>
    )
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
            element={!isAuthenticated ? <LoginScreen /> : <Navigate to={isOnboardingComplete ? '/lock' : '/onboarding'} replace />}
          />
          <Route
            path="/onboarding"
            element={
              isAuthenticated && !isOnboardingComplete ? (
                <OnboardingScreen
                  onComplete={() => setIsCryptoInitialized(false)}
                  isCryptoInitialized={isCryptoInitialized === true}
                />
              ) : (
                <Navigate to={isAuthenticated ? (isCryptoInitialized ? '/lock' : '/setup-pin') : '/login'} replace />
              )
            }
          />
          <Route
            path="/setup-pin"
            element={
              isAuthenticated && !isCryptoInitialized && isOnboardingComplete ? (
                <PinSetupScreen onSetupComplete={() => setIsCryptoInitialized(true)} />
              ) : (
                <Navigate to={isAuthenticated ? (!isOnboardingComplete ? '/onboarding' : '/lock') : '/login'} replace />
              )
            }
          />
          <Route
            path="/lock"
            element={
              isAuthenticated && isCryptoInitialized && isLocked ? (
                <LockScreen onUnlockSuccess={handleUnlockSuccess} />
              ) : (
                <Navigate to={isAuthenticated ? (isCryptoInitialized ? '/dashboard' : '/setup-pin') : '/login'} replace />
              )
            }
          />
          <Route
            path="/dashboard"
            element={
              isAuthenticated && isCryptoInitialized && !isLocked ? (
                <Dashboard />
              ) : (
                <Navigate to={isAuthenticated ? (isCryptoInitialized ? '/lock' : '/setup-pin') : '/login'} replace />
              )
            }
          />
          <Route
            path="*"
            element={
              <Navigate
                to={
                  isAuthenticated
                    ? !isOnboardingComplete
                      ? '/onboarding'
                      : isCryptoInitialized
                        ? isLocked
                          ? '/lock'
                          : '/dashboard'
                        : '/setup-pin'
                    : '/login'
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
      {showUnlockAnimation && (
        <UnlockAnimation onComplete={handleUnlockAnimationComplete} />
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
