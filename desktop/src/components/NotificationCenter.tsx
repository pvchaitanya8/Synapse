import { useCallback, useEffect, useMemo, useRef } from 'react'
import { BellIcon, CloseIcon } from './icons'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useHabitStore } from '../store/habitStore'
import { useNotificationStore, type Notification, type NotificationPriority } from '../store/notificationStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { visibleSortedNotifications } from './notificationUtils'

const SOURCE_LABELS: Record<Notification['source_module'], string> = {
  quests: 'Quests',
  habits: 'Habits',
  calendar: 'Calendar',
  q_cards: 'Q Cards',
  system: 'System',
  synix: 'Synix',
}

const PRIORITY_LABELS: Record<NotificationPriority, string> = {
  critical: 'Critical',
  high: 'High',
  normal: 'Normal',
  low: 'Low',
}

function formatTimestamp(value: string): string {
  const timestamp = new Date(value)
  if (Number.isNaN(timestamp.getTime())) return 'now'

  const diffMinutes = Math.floor((Date.now() - timestamp.getTime()) / 60000)
  if (diffMinutes < 1) return 'just now'
  if (diffMinutes < 60) return `${diffMinutes}m ago`

  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours}h ago`

  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 7) return `${diffDays}d ago`

  return timestamp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export default function NotificationCenter({ onClose }: { onClose: () => void }) {
  const notifications = useNotificationStore((state) => state.notifications)
  const unreadCount = useNotificationStore((state) => state.unreadCount)
  const loading = useNotificationStore((state) => state.loading)
  const error = useNotificationStore((state) => state.error)
  const fetchNotifications = useNotificationStore((state) => state.fetchNotifications)
  const markRead = useNotificationStore((state) => state.markRead)
  const markAllAsRead = useNotificationStore((state) => state.markAllAsRead)
  const dismiss = useNotificationStore((state) => state.dismiss)
  const clearAll = useNotificationStore((state) => state.clearAll)
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore((state) => state.setActiveCanvas)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const setActiveHabitId = useHabitStore((state) => state.setActiveHabitId)
  const setCalendarEventId = useCalendarStore((state) => state.setActiveEventId)
  const setCalendarView = useCalendarStore((state) => state.setActiveView)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const dialogRef = useRef<HTMLDivElement>(null)

  useFocusTrap(dialogRef, { active: true, onEscape: onClose })

  useEffect(() => {
    void fetchNotifications()
  }, [fetchNotifications])

  const visibleNotifications = useMemo(
    () => visibleSortedNotifications(notifications),
    [notifications],
  )

  const handleOpenNotification = useCallback(
    async (notification: Notification) => {
      if (!notification.is_read) {
        await markRead(notification.id)
      }

      if (notification.payload.action !== 'open_entity') {
        return
      }

      const entityId = notification.source_entity_id
      if (notification.payload.entity_type === 'quest') {
        setActiveQuestId(entityId)
        setActiveView('quests')
      } else if (notification.payload.entity_type === 'habit') {
        setActiveHabitId(entityId)
        setActiveView('quests')
      } else if (notification.payload.entity_type === 'calendar_event') {
        setCalendarEventId(entityId)
        setCalendarView('day')
        setActiveView('calendar')
      } else if (notification.payload.entity_type === 'q_card') {
        void loadCaptures()
        setActiveView('inbox')
      } else if (notification.payload.entity_type === 'page') {
        setActivePage(entityId)
      } else if (notification.payload.entity_type === 'canvas') {
        setActiveCanvas(entityId)
      }

      onClose()
    },
    [
      loadCaptures,
      markRead,
      onClose,
      setActiveCanvas,
      setActiveHabitId,
      setActivePage,
      setActiveQuestId,
      setActiveView,
      setCalendarEventId,
      setCalendarView,
    ],
  )

  const showLoadingState = loading && notifications.length === 0
  const showEmptyState = !loading && visibleNotifications.length === 0
  const showAllReadState = unreadCount === 0 && visibleNotifications.length > 0

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="notification-center-title"
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex bg-[var(--bg-base)] outline-none"
    >
      <div className="flex w-[35%] items-center justify-center border-r border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
        <div className="relative flex flex-col items-center">
          <svg width="240" height="240" viewBox="0 0 240 240" className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
            <ellipse cx="120" cy="120" rx="100" ry="40" fill="none" stroke="var(--accent-blue-bright)" strokeWidth="1" opacity="0.6" transform="rotate(-15 120 120)" />
            <ellipse cx="120" cy="120" rx="80" ry="32" fill="none" stroke="var(--accent-blue-bright)" strokeWidth="1" opacity="0.35" transform="rotate(15 120 120)" />
            <ellipse cx="120" cy="120" rx="60" ry="24" fill="none" stroke="var(--accent-blue-bright)" strokeWidth="1" opacity="0.15" transform="rotate(45 120 120)" />
          </svg>
          <div className="relative z-10 flex h-20 w-20 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-3xl font-bold text-[var(--text-primary)]">
            <BellIcon size={32} />
          </div>
          <div className="relative z-10 mt-4 text-sm font-bold text-[var(--text-primary)]">Notification Center</div>
          <div className="relative z-10 mt-1 font-mono text-xs text-[var(--text-muted)]">
            {unreadCount === 0 ? 'All clear' : `${unreadCount} unread`}
          </div>
        </div>
      </div>

      <div className="flex w-[65%] flex-col p-8">
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <BellIcon size={20} className="text-[var(--accent-blue-bright)]" />
              <h2 id="notification-center-title" className="text-xl font-bold text-[var(--text-primary)]">
                Notifications
              </h2>
            </div>
            {showAllReadState && (
              <div className="mt-2 text-xs font-medium text-[var(--color-success)]">All caught up</div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close notifications"
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        {error && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-4 py-3 text-sm text-[var(--text-primary)]">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void fetchNotifications()}
              className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-2)]"
            >
              Retry
            </button>
          </div>
        )}

        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="font-mono text-xs uppercase tracking-[2px] text-[var(--text-muted)]">
            Priority inbox
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void markAllAsRead()}
              disabled={visibleNotifications.length === 0 || unreadCount === 0}
              className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Mark all read
            </button>
            <button
              type="button"
              onClick={() => void clearAll()}
              disabled={visibleNotifications.length === 0}
              className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Clear all
            </button>
          </div>
        </div>

        <div
          role="list"
          aria-live="polite"
          aria-label="Notification list"
          className="min-h-0 flex-1 overflow-y-auto pr-3"
          style={{ scrollbarColor: 'var(--accent-blue-bright) var(--bg-surface-2)' }}
        >
          {showLoadingState && (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-[var(--text-muted)]">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--border-subtle)] border-t-[var(--accent-blue-bright)]" aria-hidden="true" />
              <span className="font-ui text-base font-semibold text-[var(--text-secondary)]">Loading notifications...</span>
            </div>
          )}

          {showEmptyState && (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[var(--text-muted)]">
              <span className="font-ui text-base font-semibold text-[var(--text-secondary)]">No notifications</span>
              <span className="max-w-sm text-sm leading-6">You're all caught up</span>
            </div>
          )}

          {!showLoadingState && !showEmptyState && visibleNotifications.map((notification) => (
            <div
              key={notification.id}
              role="listitem"
              tabIndex={0}
              aria-label={`Open notification: ${notification.payload.title}`}
              onClick={() => void handleOpenNotification(notification)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  void handleOpenNotification(notification)
                }
              }}
              className={`mb-2 grid w-full grid-cols-[1fr_auto] gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-4 py-3 text-left transition-colors hover:border-[var(--accent-blue-bright)] hover:bg-[var(--bg-surface-2)] ${
                notification.is_read ? '' : 'shadow-[inset_3px_0_0_var(--accent-blue-bright)]'
              }`}
            >
              <div className="min-w-0">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-3)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[1.5px] text-[var(--text-muted)]">
                    {SOURCE_LABELS[notification.source_module]}
                  </span>
                  <span className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] uppercase tracking-[1.5px] text-[var(--text-secondary)]">
                    {PRIORITY_LABELS[notification.priority]}
                  </span>
                  {!notification.is_read && (
                    <span className="h-2 w-2 rounded-full bg-[var(--accent-blue-bright)] shadow-[0_0_8px_var(--accent-blue-bright)]" aria-label="Unread" />
                  )}
                </div>
                <div className="truncate text-sm font-bold text-[var(--text-primary)]">{notification.payload.title}</div>
                <div className="mt-1 line-clamp-2 text-xs leading-5 text-[var(--text-muted)]">{notification.payload.body}</div>
              </div>
              <div className="flex shrink-0 flex-col items-end justify-between gap-3">
                <span className="font-mono text-[11px] text-[var(--text-muted)]">{formatTimestamp(notification.created_at)}</span>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    void dismiss(notification.id)
                  }}
                  className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
                >
                  Dismiss
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
