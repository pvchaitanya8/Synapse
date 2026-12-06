import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EventDetailPanel from './EventDetailPanel'
import { useCalendarStore } from '../store/calendarStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CalendarEvent } from '../types/workspace'

vi.mock('../platform/invoke', () => ({ invoke: vi.fn(async () => []) }))
vi.mock('../api/client', () => ({ apiRequest: vi.fn() }))

const event: CalendarEvent = {
  id: 'series', vault_id: 'vault', title: 'Daily review',
  start_time: '2026-10-04T09:00:00Z', end_time: '2026-10-04T10:00:00Z',
  recurrence_rule: 'FREQ=DAILY;COUNT=4', is_all_day: false, timezone: 'UTC',
  description: null, location: null, color: null, source: 'manual', external_id: null,
  exclude_from_ai: false, is_deleted: false, hlc_timestamp: '1790000000000:000000:test',
  created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
}
const update = vi.fn(async (): Promise<void> => undefined)
const originalVaultId = useWorkspaceStore.getState().activeVaultId
beforeEach(() => {
  vi.clearAllMocks()
  useWorkspaceStore.setState({ activeVaultId: event.vault_id })
  useCalendarStore.setState({ ...useCalendarStore.getInitialState(), events: [event],
    activeEventId: event.id, activeOccurrenceStart: '2026-10-06T09:00:00Z',
    loadEventReminders: vi.fn(async () => undefined), updateEvent: update })
})
afterEach(() => {
  cleanup()
  useCalendarStore.setState(useCalendarStore.getInitialState(), true)
  useWorkspaceStore.setState({ activeVaultId: originalVaultId })
})

describe('Calendar detail selected-occurrence ownership', () => {
  it('shows the selected occurrence by default and never writes just by opening', () => {
    render(<EventDetailPanel />)
    expect(screen.getByRole('textbox', { name: 'Event starts date' })).toHaveValue('2026-10-06')
    expect(screen.getByRole('combobox', { name: 'Recurrence edit scope' })).toHaveTextContent('This event')
    expect(update).not.toHaveBeenCalled()
  })
  it('allows explicit series editing, but does not carry that scope to a different occurrence', () => {
    render(<EventDetailPanel />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Recurrence edit scope' }))
    fireEvent.click(screen.getByRole('option', { name: 'All events' }))
    expect(screen.getByRole('textbox', { name: 'Event starts date' })).toHaveValue('2026-10-04')
    act(() => useCalendarStore.getState().setActiveEventId(event.id, '2026-10-07T09:00:00Z'))
    expect(screen.getByRole('combobox', { name: 'Recurrence edit scope' })).toHaveTextContent('This event')
    expect(screen.getByRole('textbox', { name: 'Event starts date' })).toHaveValue('2026-10-07')
    expect(update).not.toHaveBeenCalled()
  })
  it('submits a reviewed schedule edit against only the chosen occurrence', async () => {
    render(<EventDetailPanel />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Event ends time' }), { target: { value: '11:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    const review = screen.getByRole('dialog', { name: 'Review recurring event change' })
    expect(within(review).getByText('This event', { exact: true })).toBeVisible()
    expect(update).not.toHaveBeenCalled()
    fireEvent.click(within(review).getByRole('button', { name: /^Apply reviewed change$/ }))
    await waitFor(() => expect(update).toHaveBeenCalledOnce())
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: event.id, end_time: '2026-10-06T11:00:00Z' }),
      'this', '2026-10-06T09:00:00Z', expect.any(String),
      { start_time: '2026-10-06T09:00:00Z', end_time: '2026-10-06T11:00:00Z' },
    )
  })
  it('retains series scope when no individual occurrence was selected', () => {
    useCalendarStore.setState({ activeOccurrenceStart: null })
    render(<EventDetailPanel />)
    expect(screen.getByRole('combobox', { name: 'Recurrence edit scope' })).toHaveTextContent('All events')
    expect(screen.getByRole('textbox', { name: 'Event starts date' })).toHaveValue('2026-10-04')
    expect(update).not.toHaveBeenCalled()
  })
})
