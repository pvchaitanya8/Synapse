import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import NotificationCenter from './NotificationCenter'
import { BrowserRequestError } from '../platform/browserSession'
import { useNotificationStore, type Notification } from '../store/notificationStore'

function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'notification-1',
    vault_id: 'vault-1',
    source_module: 'quests',
    source_entity_id: 'quest-1',
    fire_at: '2026-05-21T10:00:00Z',
    priority: 'normal',
    status: 'scheduled',
    payload: {
      title: 'Existing item',
      body: 'Review the quest reminder',
      action: 'open_entity',
      entity_type: 'quest',
    },
    is_read: true,
    is_dismissed: false,
    created_at: '2026-05-21T10:00:00Z',
    updated_at: '2026-05-21T10:00:00Z',
    ...overrides,
  }
}

function seedNotificationStore(state: {
  notifications: Notification[]
  unreadCount: number
  loading: boolean
  error: string | null
}) {
  useNotificationStore.setState({
    ...state,
    loaded: !state.loading && !state.error,
    empty: state.notifications.filter((item) => !item.is_dismissed).length === 0,
    fetchNotifications: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
    markAllAsRead: vi.fn(async () => undefined),
    dismiss: vi.fn(async () => undefined),
    clearAll: vi.fn(async () => undefined),
  })
}

describe('NotificationCenter', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders loading, empty, error, and all-read states', () => {
    seedNotificationStore({ notifications: [], unreadCount: 0, loading: true, error: null })
    const { rerender } = render(<NotificationCenter onClose={vi.fn()} />)
    expect(screen.getByText('Loading notifications...')).toBeInTheDocument()

    seedNotificationStore({ notifications: [], unreadCount: 0, loading: false, error: null })
    rerender(<NotificationCenter onClose={vi.fn()} />)
    expect(screen.getByText('No notifications')).toBeInTheDocument()
    expect(screen.getByText('You are caught up')).toBeInTheDocument()

    seedNotificationStore({ notifications: [], unreadCount: 0, loading: false, error: 'Failed to load' })
    rerender(<NotificationCenter onClose={vi.fn()} />)
    expect(screen.getByText('Failed to load')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()

    seedNotificationStore({
      notifications: [notification()],
      unreadCount: 0,
      loading: false,
      error: null,
    })
    rerender(<NotificationCenter onClose={vi.fn()} />)
    expect(screen.getByText('Existing item')).toBeInTheDocument()
    expect(screen.getByText('You are caught up')).toBeInTheDocument()
  })

  it('refreshes a changed Critical occurrence instead of checking an obsolete receipt', async () => {
    const critical = notification({ priority: 'critical', is_read: false })
    seedNotificationStore({ notifications: [critical], unreadCount: 1, loading: false, error: null })
    const verify = vi.fn().mockRejectedValue(new BrowserRequestError('This Critical alert changed.', 409))
    useNotificationStore.setState({ verifyAcknowledgment: verify })
    render(<NotificationCenter onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge Existing item' }))
    await waitFor(() => expect(useNotificationStore.getState().fetchNotifications).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: 'Refresh alert Existing item' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Check acknowledgment/ })).not.toBeInTheDocument()
    expect(verify).toHaveBeenCalledWith(critical, false)
  })
})
