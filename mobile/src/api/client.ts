import axios, { AxiosError, InternalAxiosRequestConfig } from 'axios'
import * as SecureStore from 'expo-secure-store'
import Constants from 'expo-constants'

export const DEFAULT_API_BASE_URL = 'https://backend-production-44ae.up.railway.app'
export const API_BASE_URL = Constants.expoConfig?.extra?.apiUrl ?? DEFAULT_API_BASE_URL

const ACCESS_TOKEN_KEY = 'synapse_access_token'
const REFRESH_TOKEN_KEY = 'synapse_refresh_token'

export const api = axios.create({
  baseURL: `${API_BASE_URL}/api/v1`,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
})

// --- Request Interceptor: Attach JWT ---
api.interceptors.request.use(
  async (config: InternalAxiosRequestConfig) => {
    const token = await SecureStore.getItemAsync(ACCESS_TOKEN_KEY)
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => Promise.reject(error),
)

// --- Response Interceptor: Auto-refresh on 401 ---
let isRefreshing = false
let refreshQueue: Array<{
  resolve: (token: string) => void
  reject: (error: unknown) => void
}> = []

function processQueue(error: unknown, token: string | null): void {
  for (const promise of refreshQueue) {
    if (error) {
      promise.reject(error)
    } else if (token) {
      promise.resolve(token)
    }
  }
  refreshQueue = []
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config
    if (!originalRequest || error.response?.status !== 401) {
      return Promise.reject(error)
    }

    // Prevent infinite loop — don't retry refresh endpoint itself
    if (originalRequest.url?.includes('/auth/refresh')) {
      return Promise.reject(error)
    }

    // If already refreshing, queue this request
    if (isRefreshing) {
      return new Promise<string>((resolve, reject) => {
        refreshQueue.push({ resolve, reject })
      }).then((token) => {
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${token}`
        }
        return api(originalRequest)
      })
    }

    isRefreshing = true

    try {
      const refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY)
      if (!refreshToken) {
        throw new Error('No refresh token')
      }

      const response = await axios.post(`${API_BASE_URL}/api/v1/auth/refresh`, {
        refresh_token: refreshToken,
      })

      const { access_token, refresh_token: newRefreshToken } = response.data
      await SecureStore.setItemAsync(ACCESS_TOKEN_KEY, access_token)
      await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, newRefreshToken)

      processQueue(null, access_token)

      if (originalRequest.headers) {
        originalRequest.headers.Authorization = `Bearer ${access_token}`
      }
      return api(originalRequest)
    } catch (refreshError) {
      processQueue(refreshError, null)
      // Force logout — clear tokens
      await SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY)
      await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY)
      await SecureStore.deleteItemAsync('synapse_user')
      return Promise.reject(refreshError)
    } finally {
      isRefreshing = false
    }
  },
)

// ============================================================
// HABITS
// ============================================================
export const habitApi = {
  list: () =>
    api.get('/habits').then((r) => r.data),

  create: (data: {
    name: string
    icon_emoji?: string
    vault_id?: string
    target_frequency?: string
    target_count?: number
    recurrence_rule?: string
    color?: string
  }) =>
    api.post('/habits', data).then((r) => r.data),

  update: (habitId: string, data: {
    name?: string
    icon_emoji?: string | null
    target_frequency?: string
    target_count?: number
    recurrence_rule?: string | null
    color?: string
  }) =>
    api.patch(`/habits/${habitId}`, data).then((r) => r.data),

  delete: (habitId: string) =>
    api.delete(`/habits/${habitId}`),

  complete: (habitId: string) =>
    api.post(`/habits/${habitId}/complete`).then((r) => r.data),

  getStreaks: (habitId: string) =>
    api.get(`/habits/${habitId}/streaks`).then((r) => r.data),
}

// ============================================================
// ONBOARDING
// ============================================================
export const onboardingApi = {
  getStatus: () =>
    api.get('/onboarding/status').then((r) => r.data),

  complete: () =>
    api.post('/onboarding/complete').then((r) => r.data),

  submitExitSurvey: (data: { reason: string; elaboration?: string }) =>
    api.post('/onboarding/exit-survey', data).then((r) => r.data),
}

// ============================================================
// NOTIFICATIONS
// ============================================================
export const notificationApi = {
  list: () =>
    api.get('/notifications').then((r) => r.data),

  markAsRead: (notificationId: string) =>
    api.patch(`/notifications/${notificationId}`, { is_read: true }).then((r) => r.data),

  dismiss: (notificationId: string) =>
    api.patch(`/notifications/${notificationId}`, { is_dismissed: true }).then((r) => r.data),

  dismissAll: () =>
    api.post('/notifications/dismiss-all').then((r) => r.data),

  markAllAsRead: () =>
    api.post('/notifications/mark-all-read').then((r) => r.data),
}

// ============================================================
// USER SETTINGS
// ============================================================
export const userSettingsApi = {
  get: () =>
    api.get('/users/settings').then((r) => r.data),

  update: (data: {
    sound_profile?: string
    sound_enabled?: boolean
    dnd_enabled?: boolean
  }) =>
    api.patch('/users/settings', data).then((r) => r.data),
}
