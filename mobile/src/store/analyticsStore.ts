import { create } from 'zustand'
import * as SecureStore from 'expo-secure-store'
import { mmkvCache } from '../cache/mmkvCache'

const ANALYTICS_URL = 'http://10.0.2.2:8000/api/v1/analytics/events'
const FLUSH_INTERVAL_MS = 30_000
const ACCESS_TOKEN_KEY = 'synapse_access_token'
const OPT_IN_CACHE_KEY = 'analytics:isOptedIn'

interface AnalyticsEventPayload {
  event_type: string
  properties?: string
  app_version: string
  platform: 'mobile'
}

interface AnalyticsState {
  isOptedIn: boolean
  pendingEvents: AnalyticsEventPayload[]
  setOptIn: (v: boolean) => void
  enqueue: (type: string, properties?: Record<string, unknown>) => void
  flush: () => Promise<void>
}

export const useAnalyticsStore = create<AnalyticsState>((set, get) => ({
  isOptedIn: mmkvCache.get<boolean>(OPT_IN_CACHE_KEY) ?? false,
  pendingEvents: [],

  setOptIn(v: boolean) {
    mmkvCache.set(OPT_IN_CACHE_KEY, v)
    set({ isOptedIn: v, pendingEvents: v ? get().pendingEvents : [] })
  },

  enqueue(type: string, properties?: Record<string, unknown>) {
    if (!get().isOptedIn) return
    const event: AnalyticsEventPayload = {
      event_type: type,
      properties: properties ? JSON.stringify(properties) : undefined,
      app_version: '0.0.0',
      platform: 'mobile',
    }
    set(s => ({ pendingEvents: [...s.pendingEvents, event] }))
  },

  async flush() {
    const { isOptedIn, pendingEvents } = get()
    if (!isOptedIn || pendingEvents.length === 0) return

    const batch = pendingEvents.slice(0, 50)
    set({ pendingEvents: [] })

    try {
      const token = await SecureStore.getItemAsync(ACCESS_TOKEN_KEY)
      if (!token) return
      await fetch(ANALYTICS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ events: batch }),
      })
    } catch {
      // Network failure or no auth — events dropped (analytics are non-critical)
    }
  },
}))

let _flushInterval: ReturnType<typeof setInterval> | null = null

export function startAnalyticsFlush(): void {
  if (_flushInterval !== null) return
  _flushInterval = setInterval(() => {
    void useAnalyticsStore.getState().flush()
  }, FLUSH_INTERVAL_MS)
}

export function stopAnalyticsFlush(): void {
  if (_flushInterval !== null) {
    clearInterval(_flushInterval)
    _flushInterval = null
  }
}
