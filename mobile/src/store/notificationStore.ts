import { create } from 'zustand'
import { api } from '../api/client'
import { mmkvCache } from '../cache/mmkvCache'

export type NotificationSourceModule = 'quests' | 'habits' | 'calendar' | 'q_cards' | 'system' | 'synix'
export type NotificationPriority = 'low' | 'normal' | 'high' | 'critical'
export type NotificationStatus = 'scheduled' | 'fired' | 'dismissed' | 'cancelled'

export interface NotificationPayload {
  title: string
  body: string
  action: 'open_entity'
  entity_type: 'quest' | 'habit' | 'calendar_event' | 'q_card' | 'page' | 'canvas'
}

export interface AppNotification {
  id: string
  vault_id: string
  source_module: NotificationSourceModule
  source_entity_id: string
  fire_at: string
  priority: NotificationPriority
  status: NotificationStatus
  payload: NotificationPayload
  is_read: boolean
  is_dismissed: boolean
  created_at: string
  updated_at: string
}

type NotificationState = {
  notifications: AppNotification[]
  unreadCount: number
  isLoading: boolean
  error: string | null
  loadNotifications: () => Promise<void>
  fetchNotifications: () => Promise<void>
  markAsRead: (notificationId: string) => Promise<void>
  markRead: (notificationId: string) => Promise<void>
  markAllAsRead: () => Promise<void>
  dismiss: (notificationId: string) => Promise<void>
  clearDismissible: () => Promise<void>
  clearAll: () => Promise<void>
}

function deriveState(notifications: AppNotification[]) {
  return {
    notifications,
    unreadCount: notifications.filter((n) => !n.is_read && !n.is_dismissed).length,
  }
}

export const useNotificationStore = create<NotificationState>((set, get) => {
  const cachedNotifications = mmkvCache.get<AppNotification[]>('notif:items') ?? []

  const fetchNotifications = async () => {
    set({ isLoading: true, error: null })
    try {
      const response = await api.get<AppNotification[]>('/notifications')
      const state = deriveState(response.data)
      set(state)
      mmkvCache.set('notif:items', response.data)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load notifications'
      set({ error: message })
    } finally {
      set({ isLoading: false })
    }
  }

  const markRead = async (notificationId: string) => {
    set({ error: null })
    try {
      const response = await api.patch<AppNotification>(`/notifications/${notificationId}`, {
        is_read: true,
      })
      set((s) => {
        const notifications = s.notifications.map((n) =>
          n.id === notificationId ? response.data : n
        )
        mmkvCache.set('notif:items', notifications)
        return deriveState(notifications)
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to mark notification as read'
      set({ error: message })
    }
  }

  const dismiss = async (notificationId: string) => {
    set({ error: null })
    try {
      const response = await api.patch<AppNotification>(`/notifications/${notificationId}`, {
        is_dismissed: true,
      })
      set((s) => {
        const notifications = s.notifications.map((n) =>
          n.id === notificationId ? response.data : n
        )
        mmkvCache.set('notif:items', notifications)
        return deriveState(notifications)
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to dismiss notification'
      set({ error: message })
    }
  }

  const markAllAsRead = async () => {
    set({ error: null })
    try {
      await api.post('/notifications/mark-all-read')
      set((s) => {
        const notifications = s.notifications.map((n) => ({ ...n, is_read: true }))
        mmkvCache.set('notif:items', notifications)
        return deriveState(notifications)
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to mark all as read'
      set({ error: message })
    }
  }

  const clearAll = async () => {
    set({ error: null })
    try {
      await api.post('/notifications/dismiss-all')
      const dismissedStatus: NotificationStatus = 'dismissed'
      set((s) => {
        const notifications = s.notifications.map((n) =>
          n.is_dismissed ? n : { ...n, is_read: true, is_dismissed: true, status: dismissedStatus }
        )
        mmkvCache.set('notif:items', notifications)
        return deriveState(notifications)
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to clear notifications'
      set({ error: message })
    }
  }

  return {
    ...deriveState(cachedNotifications),
    isLoading: false,
    error: null,
    loadNotifications: fetchNotifications,
    fetchNotifications,
    markAsRead: markRead,
    markRead,
    markAllAsRead,
    dismiss,
    clearDismissible: clearAll,
    clearAll,
  }
})
