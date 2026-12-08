import type { Notification, NotificationPriority } from '../store/notificationStore'

const PRIORITY_RANK: Record<NotificationPriority, number> = {
  critical: 0,
  high: 1,
  normal: 2,
  low: 3,
}

export function visibleSortedNotifications(notifications: Notification[]): Notification[] {
  return notifications
    .filter((notification) => !notification.is_dismissed)
    .sort((a, b) => {
      const priorityDelta = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      if (priorityDelta !== 0) return priorityDelta
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    })
}
