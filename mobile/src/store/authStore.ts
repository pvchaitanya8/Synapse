import { create } from 'zustand'
import * as AuthSession from 'expo-auth-session'
import * as WebBrowser from 'expo-web-browser'
import * as SecureStore from 'expo-secure-store'
import axios from 'axios'
import { API_BASE_URL } from '../api/client'
import { unregisterPushToken } from '../notifications/setup'
import { mmkvCache } from '../cache/mmkvCache'

WebBrowser.maybeCompleteAuthSession()

// --- Configuration ---
const GOOGLE_CLIENT_ID = 'YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com' // From .env

type AuthUser = {
  id: string
  email: string
  name: string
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
}

// Token keys in SecureStore
const ACCESS_TOKEN_KEY = 'synapse_access_token'
const REFRESH_TOKEN_KEY = 'synapse_refresh_token'
const USER_KEY = 'synapse_user'

export async function getAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(ACCESS_TOKEN_KEY)
}

export async function getRefreshToken(): Promise<string | null> {
  return SecureStore.getItemAsync(REFRESH_TOKEN_KEY)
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
      const accessToken = await SecureStore.getItemAsync(ACCESS_TOKEN_KEY)
      const userJson = await SecureStore.getItemAsync(USER_KEY)
      if (accessToken && userJson) {
        const user = JSON.parse(userJson) as AuthUser
        set({
          isAuthenticated: true,
          user,
          isLocked: true,
        })
      } else {
        set({ isAuthenticated: false, user: null, isLocked: false })
      }
    } catch {
      set({ isAuthenticated: false, user: null, isLocked: false })
    } finally {
      set({ isAuthLoading: false })
    }
  },

  startGoogleOAuth: async () => {
    try {
      // Build the redirect URI using Expo's proxy
      const redirectUri = AuthSession.makeRedirectUri({ preferLocalhost: false })

      // Create the auth request
      const request = new AuthSession.AuthRequest({
        clientId: GOOGLE_CLIENT_ID,
        scopes: ['openid', 'email', 'profile'],
        redirectUri,
        responseType: AuthSession.ResponseType.Code,
        usePKCE: true,
      })

      // Prompt the user
      const result = await request.promptAsync({
        authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      })

      if (result.type !== 'success' || !result.params.code) {
        throw new Error('OAuth was cancelled or failed')
      }

      // Exchange the code via our backend
      const response = await axios.post(`${API_BASE_URL}/api/v1/auth/google/mobile`, {
        code: result.params.code,
        redirect_uri: redirectUri,
      })

      const data = response.data
      if (data.status !== 'complete' || !data.access_token || !data.user) {
        throw new Error('Backend auth exchange failed')
      }

      // Persist tokens securely
      await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, data.access_token)
      if (data.refresh_token) {
        await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, data.refresh_token)
      }
      await SecureStore.setItemAsync(USER_KEY, JSON.stringify(data.user))

      set({
        isAuthenticated: true,
        user: data.user,
        isLocked: false,
      })
    } catch (error) {
      set({ isAuthenticated: false, user: null })
      throw error
    }
  },

  logout: async () => {
    // Unregister push token before clearing auth
    const pushToken = mmkvCache.get<string>('push:token')
    if (pushToken) {
      await unregisterPushToken(pushToken)
      mmkvCache.delete('push:token')
    }

    await SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY)
    await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY)
    await SecureStore.deleteItemAsync(USER_KEY)
    set({
      isAuthenticated: false,
      user: null,
      isLocked: false,
    })
  },

  setLocked: () => set({ isLocked: true }),
  setUnlocked: () => set({ isLocked: false }),
  incrementFailedAttempts: () =>
    set((state) => ({ failedAttempts: state.failedAttempts + 1 })),
  resetFailedAttempts: () => set({ failedAttempts: 0 }),
}))
