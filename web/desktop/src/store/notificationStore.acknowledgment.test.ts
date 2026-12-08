import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiRequest } from '../api/client'
import { useNotificationStore, type Notification } from './notificationStore'

vi.mock('../api/client', () => ({ apiRequest: vi.fn() }))
vi.mock('../platform/runtime', () => ({ isDesktop: () => true }))

const alert: Notification = {
  id: 'private-alert', vault_id: 'private-vault', source_module: 'system', source_entity_id: 'calibration-page',
  fire_at: '2026-11-05T14:30:00', priority: 'critical', status: 'fired', is_read: false, is_dismissed: false,
  created_at: '2026-11-05T14:20:00', updated_at: '2026-11-05T14:20:00', acknowledged_at: null,
  payload: { title: 'Calibration review', body: 'Check the lens.', action: 'open_entity', entity_type: 'page' },
}

describe('Critical notification receipt ownership', () => {
  afterEach(() => {
    vi.resetAllMocks()
    useNotificationStore.setState(useNotificationStore.getInitialState(), true)
  })

  it('cannot revive an archived item when its acknowledgment response arrives later', async () => {
    const request = vi.mocked(apiRequest)
    const acknowledged = '2026-11-05T14:40:00Z'
    const archived = { ...alert, is_read: true, is_dismissed: true, status: 'dismissed', acknowledged_at: acknowledged }
    let finish: (value: unknown) => void = () => undefined
    const pending = new Promise(resolve => { finish = resolve })
    request.mockReturnValueOnce(pending)
      .mockResolvedValueOnce([archived])
      .mockResolvedValueOnce([archived])
    useNotificationStore.setState({ notifications: [alert] })
    const receipt = useNotificationStore.getState().verifyAcknowledgment(alert, false)
    await useNotificationStore.getState().fetchNotifications()
    finish({ id: alert.id, fire_at: alert.fire_at, acknowledged_at: acknowledged })
    await expect(receipt).resolves.toBe(true)
    expect(useNotificationStore.getState().notifications).toEqual([archived])
    expect(useNotificationStore.getState().empty).toBe(true)
    expect(request).toHaveBeenCalledTimes(3)
  })
})
