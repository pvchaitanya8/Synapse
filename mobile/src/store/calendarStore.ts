import { create } from 'zustand'
import { calendarEventApi, calendarReminderApi, timeBlockApi } from '../api/endpoints'
import { mmkvCache } from '../cache/mmkvCache'
import type { CalendarEvent, CalendarEventReminder, TimeBlock } from '../types/workspace'
import { useNotificationStore } from './notificationStore'

type CalendarState = {
  events: CalendarEvent[]
  eventReminders: CalendarEventReminder[]
  timeBlocks: TimeBlock[]
  selectedDate: string // ISO date string 'YYYY-MM-DD'
  isLoading: boolean
  error: string | null

  loadEvents: (vaultId: string, start?: string, end?: string) => Promise<void>
  loadTimeBlocks: (vaultId: string, date?: string) => Promise<void>
  setSelectedDate: (date: string) => void

  createEvent: (vaultId: string, data: {
    title: string; start_time: string; end_time: string;
    description?: string | null
    is_all_day?: boolean
    timezone?: string
    location?: string | null
    color?: string | null
    recurrence_rule?: string | null
  }) => Promise<CalendarEvent>
  updateEvent: (eventId: string, data: {
    title?: string
    start_time?: string
    end_time?: string
    description?: string | null
    is_all_day?: boolean
    timezone?: string
    location?: string | null
    color?: string | null
    recurrence_rule?: string | null
  }) => Promise<CalendarEvent>
  deleteEvent: (eventId: string) => Promise<void>
  createEventReminder: (eventId: string, offsetMinutes: number, reminderType?: 'notification' | 'email') => Promise<CalendarEventReminder>
  updateEventReminder: (
    reminderId: string,
    data: { offset_minutes?: number; reminder_type?: 'notification' | 'email' },
  ) => Promise<CalendarEventReminder>
  deleteEventReminder: (reminderId: string) => Promise<void>

  createTimeBlock: (vaultId: string, data: {
    title: string; start_time: string; end_time: string;
    color?: string; quest_id?: string; notes?: string
  }) => Promise<void>
  updateTimeBlock: (blockId: string, data: { title?: string; is_completed?: boolean }) => Promise<void>
  deleteTimeBlock: (blockId: string) => Promise<void>
}

export const useCalendarStore = create<CalendarState>((set) => ({
  events: mmkvCache.get<CalendarEvent[]>('cal:events') ?? [],
  eventReminders: [],
  timeBlocks: mmkvCache.get<TimeBlock[]>('cal:timeBlocks') ?? [],
  selectedDate: new Date().toISOString().slice(0, 10),
  isLoading: false,
  error: null,

  loadEvents: async (vaultId, start, end) => {
    set({ isLoading: true, error: null })
    try {
      const events = await calendarEventApi.list(vaultId, { start, end })
      set({ events })
      mmkvCache.set('cal:events', events)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      set({ error: `Failed to load calendar events: ${message}` })
      throw error
    } finally {
      set({ isLoading: false })
    }
  },

  loadTimeBlocks: async (vaultId, date) => {
    set({ isLoading: true, error: null })
    try {
      const timeBlocks = await timeBlockApi.list(vaultId, { date })
      set({ timeBlocks })
      mmkvCache.set('cal:timeBlocks', timeBlocks)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      set({ error: `Failed to load time blocks: ${message}` })
      throw error
    } finally {
      set({ isLoading: false })
    }
  },

  setSelectedDate: (date) => set({ selectedDate: date }),

  createEvent: async (vaultId, data) => {
    const event = await calendarEventApi.create(vaultId, data)
    set((s) => {
      const events = [...s.events, event]
      mmkvCache.set('cal:events', events)
      return { events }
    })
    return event
  },

  updateEvent: async (eventId, data) => {
    const updated = await calendarEventApi.update(eventId, data)
    await useNotificationStore.getState().fetchNotifications()
    set((s) => {
      const events = s.events.map((e) => (e.id === eventId ? updated : e))
      mmkvCache.set('cal:events', events)
      return { events }
    })
    return updated
  },

  deleteEvent: async (eventId) => {
    await calendarEventApi.delete(eventId)
    await useNotificationStore.getState().fetchNotifications()
    set((s) => {
      const events = s.events.filter((e) => e.id !== eventId)
      mmkvCache.set('cal:events', events)
      return { events }
    })
  },

  createEventReminder: async (eventId, offsetMinutes, reminderType = 'notification') => {
    const reminder = await calendarReminderApi.create(eventId, {
      offset_minutes: offsetMinutes,
      reminder_type: reminderType,
    })
    await useNotificationStore.getState().fetchNotifications()
    set((s) => ({
      eventReminders: [...s.eventReminders.filter((item) => item.id !== reminder.id), reminder],
    }))
    return reminder
  },

  updateEventReminder: async (reminderId, data) => {
    const reminder = await calendarReminderApi.update(reminderId, data)
    await useNotificationStore.getState().fetchNotifications()
    set((s) => ({
      eventReminders: s.eventReminders.map((item) => (item.id === reminderId ? reminder : item)),
    }))
    return reminder
  },

  deleteEventReminder: async (reminderId) => {
    await calendarReminderApi.delete(reminderId)
    await useNotificationStore.getState().fetchNotifications()
    set((s) => ({
      eventReminders: s.eventReminders.filter((item) => item.id !== reminderId),
    }))
  },

  createTimeBlock: async (vaultId, data) => {
    const block = await timeBlockApi.create(vaultId, data)
    set((s) => ({ timeBlocks: [...s.timeBlocks, block] }))
  },

  updateTimeBlock: async (blockId, data) => {
    const updated = await timeBlockApi.update(blockId, data)
    set((s) => ({ timeBlocks: s.timeBlocks.map((b) => (b.id === blockId ? updated : b)) }))
  },

  deleteTimeBlock: async (blockId) => {
    await timeBlockApi.delete(blockId)
    set((s) => ({ timeBlocks: s.timeBlocks.filter((b) => b.id !== blockId) }))
  },
}))
