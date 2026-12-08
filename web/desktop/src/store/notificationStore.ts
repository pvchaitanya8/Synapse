import { create } from 'zustand'
import { apiRequest } from '../api/client'
import { browserSessionGuard } from '../platform/browserSession'
import { isDesktop } from '../platform/runtime'

export type NotificationSourceModule = 'quests' | 'habits' | 'calendar' | 'q_cards' | 'system' | 'synix'
export type NotificationPriority = 'low' | 'normal' | 'high' | 'critical'
export type NotificationStatus = 'scheduled' | 'fired' | 'dismissed' | 'cancelled'

export interface NotificationPayload {
  title: string
  body: string
  action: 'open_entity' | 'none'
  entity_type: 'quest' | 'habit' | 'calendar_event' | 'q_card' | 'page' | 'canvas' | 'none'
}

export interface Notification {
  id: string
  vault_id: string
  source_module: NotificationSourceModule
  source_entity_id: string | null
  fire_at: string
  priority: NotificationPriority
  status: NotificationStatus
  payload: NotificationPayload
  is_read: boolean
  is_dismissed: boolean
  created_at: string
  updated_at: string
  acknowledged_at?: string | null
}

export function requiresCriticalAcknowledgment(notification: Notification): boolean {
  return notification.priority === 'critical' && !notification.acknowledged_at
}

type AcknowledgmentReceipt = Pick<Notification, 'id' | 'fire_at'> & {
  acknowledged_at: string | null
}

type NotificationPatch = {
  is_read?: boolean
  is_dismissed?: boolean
}

type NotificationState = {
  notifications: Notification[]
  unreadCount: number
  loading: boolean
  loaded: boolean
  error: string | null
  empty: boolean
  fetchNotifications: () => Promise<void>
  markRead: (id: string) => Promise<void>
  markAllAsRead: () => Promise<void>
  dismiss: (id: string) => Promise<void>
  clearAll: () => Promise<void>
  verifyAcknowledgment: (notification: Notification, checkOnly: boolean) => Promise<boolean>
}

let listSequence = 0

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

export async function readNotification(id: string): Promise<Notification> {
  return apiRequest<Notification>(`/notifications/${encodeURIComponent(id)}`, { cache: 'no-store' }, 'Notification request')
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  loading: false,
  loaded: false,
  error: null,
  empty: true,

  fetchNotifications: async () => {
    const request = ++listSequence
    const current = isDesktop() ? () => undefined : browserSessionGuard()
    set({ loading: true, error: null })
    try {
      const notifications = await apiRequest<Notification[]>('/notifications', { cache: 'no-store' }, 'Notification request')
      current()
      if (request === listSequence) set({ ...deriveState(notifications), loading: false, loaded: true })
    } catch (error) {
      try { current() } catch { return }
      const message = error instanceof Error ? error.message : 'Failed to fetch notifications'
      if (request === listSequence) set({ error: message, loading: false })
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
      await get().fetchNotifications()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to mark all notifications as read'
      set({ error: message })
    }
  },

  clearAll: async () => {
    set({ error: null })
    try {
      await apiRequest<void>('/notifications/dismiss-all', { method: 'POST' }, 'Notification request')
      await get().fetchNotifications()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to clear notifications'
      set({ error: message })
    }
  },

  verifyAcknowledgment: async (notification, checkOnly) => {
    const current = isDesktop() ? () => undefined : browserSessionGuard()
    const path = `/notifications/${encodeURIComponent(notification.id)}/acknowledgment`
    const receipt = checkOnly
      ? await apiRequest<AcknowledgmentReceipt>(path + '?' + new URLSearchParams({ fire_at: notification.fire_at }), { cache: 'no-store' })
      : await apiRequest<AcknowledgmentReceipt>(path, { method: 'POST', body: JSON.stringify({ fire_at: notification.fire_at }) })
    current()
    if (receipt.id !== notification.id || receipt.fire_at !== notification.fire_at
      || (receipt.acknowledged_at !== null && !Number.isFinite(Date.parse(receipt.acknowledged_at)))) {
      throw new Error('The original acknowledgment could not be verified.')
    }
    if (receipt.acknowledged_at === null) {
      if (!checkOnly) throw new Error('The original acknowledgment could not be verified.')
      return false
    }
    // A receipt only proves the acknowledgment. Current listing owns archive and read state.
    await get().fetchNotifications()
    current()
    return true
  },
}))
