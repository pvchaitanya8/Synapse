import { create } from 'zustand'

interface AnalyticsState {
  isOptedIn: boolean
  pendingEvents: unknown[]
  setOptIn: (value: boolean) => void
  enqueue: (type: string, properties?: Record<string, unknown>) => void
  flush: () => Promise<void>
}

// D013: legacy callers cannot enable collection, hydrate an old preference,
// inspect content properties, create timers, obtain credentials or upload.
export const useAnalyticsStore = create<AnalyticsState>(set => ({
  isOptedIn: false,
  pendingEvents: [],
  setOptIn: () => set({ isOptedIn: false, pendingEvents: [] }),
  enqueue: () => undefined,
  flush: async () => { set({ isOptedIn: false, pendingEvents: [] }) },
}))

export function startAnalyticsFlush(): void { /* Retired compatibility entry point. */ }
export function stopAnalyticsFlush(): void { /* No timer is created. */ }
