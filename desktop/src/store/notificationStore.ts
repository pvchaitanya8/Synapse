import { create } from 'zustand'
import { apiRequest } from '../api/client'

export type NotificationSourceModule = 'quests' | 'habits' | 'calendar' | 'q_cards' | 'system' | 'synix'
export type NotificationPriority = 'low' | 'normal' | 'high' | 'critical'
export type NotificationStatus = 'scheduled' | 'fired' | 'dismissed' | 'cancelled'

export interface NotificationPayload {
  title: string
  body: string
  action: 'open_entity'
  entity_type: 'quest' | 'habit' | 'calendar_event' | 'q_card' | 'page' | 'canvas'
}

export interface Notification {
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

type NotificationPatch = {
  is_read?: boolean
  is_dismissed?: boolean
}

type NotificationState = {
  notifications: Notification[]
  unreadCount: number
  loading: boolean
  error: string | null
  empty: boolean
  fetchNotifications: () => Promise<void>
  markRead: (id: string) => Promise<void>
  markAllAsRead: () => Promise<void>
  dismiss: (id: string) => Promise<void>
  clearAll: () => Promise<void>
}

function deriveState(notifications: Notification[]) {
  const visibleNotifications = notifications.filter((notification) => !notification.is_dismissed)
  return {
    notifications,
    unreadCount: visibleNotifications.filter((notification) => !notification.is_read).length,
    empty: visibleNotifications.length === 0,
  }
}

async function patchNotification(id: string, patch: NotificationPatch): Promise<Notification> {
  return apiRequest<Notification>(`/notifications/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }, 'Notification request')
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  loading: false,
  error: null,
  empty: true,

  fetchNotifications: async () => {
    set({ loading: true, error: null })
    try {
      const notifications = await apiRequest<Notification[]>('/notifications', undefined, 'Notification request')
      set({ ...deriveState(notifications), loading: false })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch notifications'
      set({ error: message, loading: false })
    }
  },

  markRead: async (id) => {
    set({ error: null })
    try {
      const updated = await patchNotification(id, { is_read: true })
      const notifications = get().notifications.map((notification) =>
        notification.id === id ? updated : notification
      )
      set(deriveState(notifications))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to mark notification as read'
      set({ error: message })
    }
  },

  dismiss: async (id) => {
    set({ error: null })
    try {
      const updated = await patchNotification(id, { is_dismissed: true })
      const notifications = get().notifications.map((notification) =>
        notification.id === id ? updated : notification
      )
      set(deriveState(notifications))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to dismiss notification'
      set({ error: message })
    }
  },

  markAllAsRead: async () => {
    set({ error: null })
    try {
      await apiRequest<void>('/notifications/mark-all-read', { method: 'POST' }, 'Notification request')
      const notifications = get().notifications.map((notification) => ({
        ...notification,
        is_read: true,
      }))
      set(deriveState(notifications))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to mark all notifications as read'
      set({ error: message })
    }
  },

  clearAll: async () => {
    set({ error: null })
    try {
      await apiRequest<void>('/notifications/dismiss-all', { method: 'POST' }, 'Notification request')
      const dismissedStatus: NotificationStatus = 'dismissed'
      const notifications = get().notifications.map((notification) =>
        notification.is_dismissed
          ? notification
          : { ...notification, is_read: true, is_dismissed: true, status: dismissedStatus }
      )
      set(deriveState(notifications))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to clear notifications'
      set({ error: message })
    }
  },
}))
