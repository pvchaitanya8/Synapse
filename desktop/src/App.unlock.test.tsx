import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { useAuthStore } from './store/authStore'
import { useNotificationStore } from './store/notificationStore'
import { useOnboardingStore } from './store/onboardingStore'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (command: string) => command === 'is_crypto_initialized'),
}))

vi.mock('./hooks/useGlobalCapture', () => ({ useGlobalCapture: vi.fn() }))
vi.mock('./hooks/useGlobalShortcuts', () => ({ useGlobalShortcuts: vi.fn() }))
vi.mock('./hooks/useInactivityLock', () => ({ useInactivityLock: vi.fn() }))

vi.mock('./screens/LockScreen', () => ({
  default: ({ onUnlockSuccess }: { onUnlockSuccess: () => void }) => (
    <button type="button" onClick={onUnlockSuccess}>Unlock successfully</button>
  ),
}))
vi.mock('./screens/Dashboard', () => ({ default: () => <div>Dashboard mounted</div> }))
vi.mock('./components/UnlockAnimation', () => ({
  default: ({ onComplete }: { onComplete: () => void }) => (
    <button type="button" onClick={onComplete}>Complete unlock animation</button>
  ),
}))
vi.mock('./components/FeedbackWidget', () => ({ default: () => null }))
vi.mock('./components/QuickCaptureOverlay', () => ({ default: () => null }))
vi.mock('./components/KeyboardShortcutCheatsheet', () => ({ default: () => null }))
vi.mock('./components/CommandPalette', () => ({ default: () => null }))
vi.mock('./components/UpdateChecker', () => ({ default: () => null }))

describe('App unlock transition', () => {
  beforeEach(() => {
    useAuthStore.setState({
      isAuthenticated: true,
      user: { id: 'user-1', email: 'qa@example.test', name: 'QA User' },
      isAuthLoading: false,
      isLocked: true,
      failedAttempts: 0,
      checkAuthOnLaunch: vi.fn(async () => undefined),
      setUnlocked: () => useAuthStore.setState({ isLocked: false }),
    })
    useOnboardingStore.setState({
      isComplete: true,
      isLoading: false,
      checkCompletion: vi.fn(async () => undefined),
    })
    useNotificationStore.setState({
      fetchNotifications: vi.fn(async () => undefined),
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps the app locked until the transition finishes', async () => {
    render(
      <MemoryRouter initialEntries={['/lock']}>
        <App />
      </MemoryRouter>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Unlock successfully' }))

    expect(screen.getByRole('button', { name: 'Complete unlock animation' })).toBeInTheDocument()
    expect(screen.queryByText('Dashboard mounted')).not.toBeInTheDocument()
    expect(useAuthStore.getState().isLocked).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Complete unlock animation' }))

    await waitFor(() => {
      expect(screen.getByText('Dashboard mounted')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Complete unlock animation' })).not.toBeInTheDocument()
    })
    expect(useAuthStore.getState().isLocked).toBe(false)
  })
})
