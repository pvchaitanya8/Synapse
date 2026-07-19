import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { invoke } from '@tauri-apps/api/core'

const FLUSH_INTERVAL_MS = 30_000
const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? '0.0.0'

interface AnalyticsEventPayload {
  event_type: string
  properties?: string
  app_version: string
  platform: 'desktop'
}

interface AnalyticsState {
  isOptedIn: boolean
  pendingEvents: AnalyticsEventPayload[]
  setOptIn: (v: boolean) => void
  enqueue: (type: string, properties?: Record<string, unknown>) => void
  flush: () => Promise<void>
}

export const useAnalyticsStore = create<AnalyticsState>()(
  persist(
    (set, get) => ({
      isOptedIn: false,
      pendingEvents: [],

      setOptIn(v: boolean) {
        set({ isOptedIn: v, pendingEvents: v ? get().pendingEvents : [] })
      },

      enqueue(type: string, properties?: Record<string, unknown>) {
        if (!get().isOptedIn) return
        const event: AnalyticsEventPayload = {
          event_type: type,
          properties: properties ? JSON.stringify(properties) : undefined,
          app_version: APP_VERSION,
          platform: 'desktop',
        }
        set(s => ({ pendingEvents: [...s.pendingEvents, event] }))
      },

      async flush() {
        const { isOptedIn, pendingEvents } = get()
        if (!isOptedIn || pendingEvents.length === 0) return

        const batch = pendingEvents.slice(0, 50)
        set({ pendingEvents: [] })

        try {
          await invoke('flush_analytics_events', { events: { events: batch } })
        } catch {
          // Network failure or no auth — events dropped (analytics are non-critical)
        }
      },
    }),
    {
      name: 'analytics-store',
      partialize: state => ({ isOptedIn: state.isOptedIn }),
    },
  ),
)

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
