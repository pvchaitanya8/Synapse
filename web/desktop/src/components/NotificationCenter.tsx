import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import { isDesktop } from '../platform/runtime'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useHabitStore } from '../store/habitStore'
import { readNotification, requiresCriticalAcknowledgment, useNotificationStore, type Notification, type NotificationPriority } from '../store/notificationStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import ConfirmDialog from './ConfirmDialog'
import { Bell, CheckCircle2, RefreshCw, X } from './ui/icons'
import { visibleSortedNotifications } from './notificationUtils'

const SOURCE_LABELS: Record<Notification['source_module'], string> = {
  quests: 'Quests', habits: 'Habits', calendar: 'Calendar', q_cards: 'Capture', system: 'System', synix: 'Synix',
}

const PRIORITY_LABELS: Record<NotificationPriority, string> = {
  critical: 'Critical', high: 'High', normal: 'Normal', low: 'Low',
}

function formatTimestamp(value: string): string {
  const timestamp = new Date(value)
  if (Number.isNaN(timestamp.getTime())) return 'Now'
  const diffMinutes = Math.floor((Date.now() - timestamp.getTime()) / 60000)
  if (diffMinutes < 1) return 'Just now'
  if (diffMinutes < 60) return `${diffMinutes}m ago`
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 7) return `${diffDays}d ago`
  return timestamp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

type Props = {
  onClose: () => void
  onNavigate?: (route: string) => void
}
type AcknowledgmentState = 'working' | 'unknown' | 'unrecorded' | 'recorded' | 'changed'

export default function NotificationCenter({ onClose, onNavigate }: Props) {
  const notifications = useNotificationStore(state => state.notifications)
  const unreadCount = useNotificationStore(state => state.unreadCount)
  const loading = useNotificationStore(state => state.loading)
  const loaded = useNotificationStore(state => state.loaded)
  const error = useNotificationStore(state => state.error)
  const fetchNotifications = useNotificationStore(state => state.fetchNotifications)
  const markRead = useNotificationStore(state => state.markRead)
  const markAllAsRead = useNotificationStore(state => state.markAllAsRead)
  const dismiss = useNotificationStore(state => state.dismiss)
  const clearAll = useNotificationStore(state => state.clearAll)
  const verifyAcknowledgment = useNotificationStore(state => state.verifyAcknowledgment)
  const setActiveView = useWorkspaceStore(state => state.setActiveView)
  const setActivePage = useWorkspaceStore(state => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore(state => state.setActiveCanvas)
  const setActiveQuestId = useQuestStore(state => state.setActiveQuestId)
  const setActiveHabitId = useHabitStore(state => state.setActiveHabitId)
  const setCalendarEventId = useCalendarStore(state => state.setActiveEventId)
  const setCalendarView = useCalendarStore(state => state.setActiveView)
  const loadCaptures = useCaptureStore(state => state.loadCaptures)
  const [confirmClear, setConfirmClear] = useState(false)
  const [sourceError, setSourceError] = useState('')
  const opening = useRef(false)
  const [acknowledgments, setAcknowledgments] = useState<Partial<Record<string, AcknowledgmentState>>>({})
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)

  useFocusTrap(dialogRef, { active: !confirmClear, onEscape: onClose })
  useEffect(() => { void fetchNotifications() }, [fetchNotifications])

  const visibleNotifications = useMemo(() => visibleSortedNotifications(notifications), [notifications])

  const handleOpenNotification = useCallback(async (item: Notification) => {
    if (opening.current) return
    setSourceError('')
    let notification = item
    if (item.priority === 'critical') {
      const current = isDesktop() ? () => undefined : browserSessionGuard()
      opening.current = true
      try {
        notification = await readNotification(item.id)
        current()
        if (!dialogRef.current?.isConnected) return
        if (notification.fire_at !== item.fire_at || notification.id !== item.id || notification.vault_id !== item.vault_id
          || notification.source_entity_id !== item.source_entity_id || notification.payload.entity_type !== item.payload.entity_type
          || notification.is_dismissed || notification.payload.action !== 'open_entity' || !notification.source_entity_id) {
          await fetchNotifications()
          setSourceError('The linked item is unavailable or the alert changed.')
          return
        }
        if (!isDesktop() && useWorkspaceStore.getState().activeVaultId !== item.vault_id) {
          setSourceError('Open the original Vault before opening this linked item.')
          return
        }
      } catch {
        try { current(); setSourceError('The linked item could not be verified.') } catch { /* Retired session. */ }
        return
      } finally { opening.current = false }
    }
    if (!notification.is_read && !requiresCriticalAcknowledgment(notification)) await markRead(notification.id)
    if (notification.payload.action !== 'open_entity' || !notification.source_entity_id) return
    const entityId = notification.source_entity_id
    let route: string | null = null
    if (notification.payload.entity_type === 'quest') {
      setActiveQuestId(entityId); setActiveView('quests'); route = 'quests'
    } else if (notification.payload.entity_type === 'habit') {
      setActiveHabitId(entityId); setActiveView('quests'); route = 'quests'
    } else if (notification.payload.entity_type === 'calendar_event') {
      setCalendarEventId(entityId); setCalendarView('day'); setActiveView('calendar'); route = 'calendar'
    } else if (notification.payload.entity_type === 'q_card') {
      void loadCaptures(); setActiveView('inbox'); route = `inbox?capture=${encodeURIComponent(entityId)}`
    } else if (notification.payload.entity_type === 'page') {
      setActivePage(entityId); route = `page/${entityId}`
    } else if (notification.payload.entity_type === 'canvas') {
      setActiveCanvas(entityId); route = `canvas/${entityId}`
    }
    if (route) onNavigate?.(route)
    onClose()
  }, [fetchNotifications, loadCaptures, markRead, onClose, onNavigate, setActiveCanvas, setActiveHabitId, setActivePage, setActiveQuestId, setActiveView, setCalendarEventId, setCalendarView])

  const acknowledge = async (notification: Notification, checkOnly: boolean, trigger: HTMLElement) => {
    const key = notification.id + ':' + notification.fire_at
    const item = trigger.closest('article')
    const restore = trigger === document.activeElement
    setAcknowledgments(state => ({ ...state, [key]: 'working' }))
    try {
      const recorded = await verifyAcknowledgment(notification, checkOnly)
      setAcknowledgments(state => ({ ...state, [key]: recorded ? 'recorded' : 'unrecorded' }))
      if (recorded && restore) requestAnimationFrame(() => {
        if (!dialogRef.current || (document.activeElement !== document.body && document.activeElement !== trigger)) return
        const open = item?.querySelector<HTMLButtonElement>('button.notification-item-main')
        if (open?.isConnected) open.focus()
        else closeButton.current?.focus()
      })
    } catch (failure) {
      if (failure instanceof BrowserRequestError && [400, 401, 403, 404, 409, 422, 423].includes(failure.status)) {
        setAcknowledgments(state => ({ ...state, [key]: 'changed' }))
        await fetchNotifications()
      } else setAcknowledgments(state => ({ ...state, [key]: 'unknown' }))
    }
  }

  const showLoading = !error && (loading || !loaded) && notifications.length === 0
  const showEmpty = loaded && !loading && !error && visibleNotifications.length === 0
  const canClear = visibleNotifications.some(notification => !requiresCriticalAcknowledgment(notification))
  const canMarkRead = visibleNotifications.some(notification => !notification.is_read && !requiresCriticalAcknowledgment(notification))

  return <div className="notification-overlay" onPointerDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="notification-center-title" tabIndex={-1} className="notification-drawer">
      <header>
        <div className="notification-title">
          <span><Bell size={18} /></span>
          <div><h2 id="notification-center-title">Notifications</h2>
            {loaded && !error && <p>{unreadCount ? `${unreadCount} unread` : 'You are caught up'}</p>}
          </div>
        </div>
        <button ref={closeButton} type="button" aria-label="Close notifications" onClick={onClose}><X size={18} /></button>
      </header>

      {error && <div className="notification-error" role="alert"><span>{error}</span><button type="button" onClick={() => void fetchNotifications()}><RefreshCw size={15} />Retry</button></div>}
      {sourceError && <p className="notification-error" role="alert">{sourceError}</p>}

      <div className="notification-actions">
        <span>Recent activity</span>
        <div>
          <button type="button" onClick={() => void markAllAsRead()} disabled={!canMarkRead}>Mark all read</button>
          <button type="button" onClick={() => setConfirmClear(true)} disabled={!canClear}>Clear all</button>
        </div>
      </div>

      <div role="list" aria-live="polite" aria-label="Notification list" className="notification-list">
        {showLoading && <div className="notification-state" role="status"><RefreshCw className="is-spinning" size={20} /><strong>Loading notifications...</strong></div>}
        {showEmpty && <div className="notification-state"><CheckCircle2 size={24} /><strong>No notifications</strong><p>New reminders and activity will appear here.</p></div>}
        {!showLoading && !showEmpty && visibleNotifications.map(notification => {
          const pending = requiresCriticalAcknowledgment(notification)
          const acknowledgment = acknowledgments[notification.id + ':' + notification.fire_at]
          const refresh = acknowledgment === 'changed' || acknowledgment === 'recorded'
          const action = acknowledgment === 'unknown' ? 'Check acknowledgment' : refresh ? 'Refresh alert' : 'Acknowledge'
          return <article key={notification.id} role="listitem" className="notification-item" data-unread={!notification.is_read || undefined} data-priority={notification.priority}>
          {notification.payload.action === 'open_entity' && notification.source_entity_id
          ? <button type="button" className="notification-item-main" aria-label={`Open notification: ${notification.payload.title}`} onClick={() => void handleOpenNotification(notification)}>
            <span className="notification-item-meta"><span>{SOURCE_LABELS[notification.source_module]}</span><span>{PRIORITY_LABELS[notification.priority]}</span><time dateTime={notification.created_at}>{formatTimestamp(notification.created_at)}</time></span>
            <strong>{notification.payload.title}</strong>
            <p>{notification.payload.body}</p>
          </button> : <div className="notification-item-main">
            <strong>{notification.payload.title}</strong><p>{notification.payload.body}</p>
          </div>}
          {pending ? <div className="notification-acknowledgment">
            <span role="status">{acknowledgment === 'unknown' ? 'Acknowledgment unverified.'
              : acknowledgment === 'unrecorded' ? 'No acknowledgment was recorded.'
              : acknowledgment === 'changed' ? 'This alert changed. Refresh notifications.'
              : acknowledgment === 'recorded' ? 'Acknowledgment verified. Refresh for the latest status.'
              : 'Acknowledgment required'}</span>
            <button type="button" className="notification-dismiss"
              aria-label={`${acknowledgment === 'unknown' ? 'Check acknowledgment for' : action} ${notification.payload.title}`}
              disabled={acknowledgment === 'working'} onClick={event => {
                if (refresh) void fetchNotifications()
                else void acknowledge(notification, acknowledgment === 'unknown', event.currentTarget)
              }}>
              {action}
            </button>
          </div> : <button type="button" className="notification-dismiss" aria-label={`Dismiss ${notification.payload.title}`} onClick={() => void dismiss(notification.id)}>Dismiss</button>}
        </article>})}
      </div>
    </section>
    {confirmClear && <ConfirmDialog title="Clear all notifications?" body="Critical alerts awaiting acknowledgment will stay in this list." confirmLabel="Clear all" isDanger onCancel={() => setConfirmClear(false)} onConfirm={() => { setConfirmClear(false); void clearAll() }} />}
  </div>
}
