import { create } from 'zustand'
import { invoke } from '@tauri-apps/api/core'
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

type AuthState = {
  isAuthenticated: boolean
  user: AuthUser | null
  isAuthLoading: boolean
  isLocked: boolean
  failedAttempts: number
  checkAuthOnLaunch: () => Promise<void>
  startGoogleOAuth: () => Promise<void>
  logout: () => Promise<void>
  setLocked: () => void
  setUnlocked: () => void
  incrementFailedAttempts: () => void
  resetFailedAttempts: () => void
  skipLoginLocalDev: () => void
}

export const useAuthStore = create<AuthState>((set) => ({
  isAuthenticated: false,
  user: null,
  isAuthLoading: true,
  isLocked: true,
  failedAttempts: 0,
  checkAuthOnLaunch: async () => {
    set({ isAuthLoading: true })
    try {
      const data = await invoke<AuthUser | null>('get_auth_state')
      if (!data) {
        set({
          isAuthenticated: false,
          user: null,
          isLocked: true,
        })
        return
      }

      // Validate that the stored session is actually usable by
      // attempting a token refresh. If the backend is unreachable or
      // the refresh token is expired, force re-login.
      try {
        await invoke('validate_auth_session')
      } catch {
        // Token validation failed — stale tokens from a previous session.
        // Clear them and force LoginScreen.
        try { await invoke('logout') } catch { /* best-effort cleanup */ }
        set({
          isAuthenticated: false,
          user: null,
          isLocked: true,
        })
        return
      }

      set({
        isAuthenticated: true,
        user: data,
        isLocked: true,
      })
    } catch {
      set({
        isAuthenticated: false,
        user: null,
        isLocked: true,
      })
    } finally {
      set({ isAuthLoading: false })
    }
  },
  startGoogleOAuth: async () => {
    const startResponse = await invoke<StartGoogleOAuthResponse>(
      'start_google_oauth',
    )
    const stateToken = startResponse.state_token ?? startResponse.stateToken
    if (!stateToken) {
      throw new Error('Missing OAuth state token')
    }

    const pollIntervalMs = 2000
    const maxDurationMs = 120000
    const deadline = Date.now() + maxDurationMs

    while (Date.now() < deadline) {
      const pollResponse = await invoke<PollGoogleOAuthResponse>(
        'poll_google_oauth',
        { stateToken },
      )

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
    }

    set({
      isAuthenticated: false,
      user: null,
    })
    throw new Error('Authentication expired')
  },
  logout: async () => {
    await invoke('logout')
    set({
      isAuthenticated: false,
      user: null,
      isLocked: true,
    })
  },
  setLocked: () => { playSignature(1, 'app_locked'); set({ isLocked: true }) },
  setUnlocked: () => { playSignature(2, 'app_unlocked'); set({ isLocked: false }) },
  incrementFailedAttempts: () =>
    set((state) => ({ failedAttempts: state.failedAttempts + 1 })),
  resetFailedAttempts: () => set({ failedAttempts: 0 }),
  skipLoginLocalDev: () => {
    set({
      isAuthenticated: true,
      isAuthLoading: false,
      user: { id: 'local-dev-user', email: 'dev@local.host', name: 'Local Tester' },
      isLocked: false,
    })
  },
}))
