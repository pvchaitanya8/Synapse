import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import type { CalendarEvent, CalendarEventReminder, TimeBlock } from '../types/workspace'
import { useNotificationStore } from './notificationStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'

export type CalendarRecurrenceEditMode = 'this' | 'this_and_future' | 'all'
export type CalendarViewMode = 'day' | 'week' | 'month' | 'agenda'

type CalendarState = {
  events: CalendarEvent[]
  eventReminders: CalendarEventReminder[]
  timeBlocks: TimeBlock[]
  eventCacheVaultId: string | null
  isLoading: boolean
  pendingLoadCount: number
  error: string | null

  selectedDate: string
  activeEventId: string | null
  activeOccurrenceStart: string | null
  activeView: CalendarViewMode
  use24Hour: boolean

  loadEventsForRange: (vaultId: string, start: string, end: string) => Promise<void>
  loadTimeBlocksForRange: (vaultId: string, start: string, end: string) => Promise<void>
  loadEventReminders: (eventId: string) => Promise<void>

  setSelectedDate: (date: string) => void
  setActiveEventId: (eventId: string | null, occurrenceStart?: string | null) => void
  setActiveView: (view: CalendarViewMode) => void
  setUse24Hour: (v: boolean) => void
  goToToday: () => void
  goToPreviousDay: () => void
  goToNextDay: () => void

  createEvent: (vaultId: string, event: Partial<CalendarEvent>) => Promise<CalendarEvent>
  updateEvent: (
    event: CalendarEvent,
    recurrenceEditMode?: CalendarRecurrenceEditMode,
    occurrenceStart?: string,
  ) => Promise<void>
  deleteEvent: (eventId: string) => Promise<void>

  addEventReminder: (eventId: string, offsetMinutes: number) => Promise<void>
  deleteEventReminder: (reminderId: string) => Promise<void>

  createTimeBlock: (vaultId: string, block: Partial<TimeBlock>) => Promise<void>
  updateTimeBlock: (block: TimeBlock) => Promise<void>
  deleteTimeBlock: (blockId: string) => Promise<void>
  toggleTimeBlockCompleted: (blockId: string) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function addDays(isoDate: string, deltaDays: number): string {
  const date = new Date(`${isoDate}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + deltaDays)
  return date.toISOString().split('T')[0] ?? isoDate
}

function bufferedRangeForDate(isoDate: string): { start: string; end: string } {
  const bufferStartDay = addDays(isoDate, -1)
  const bufferEndDay = addDays(isoDate, 1)
  return {
    start: `${bufferStartDay}T00:00:00.000Z`,
    end: `${bufferEndDay}T23:59:59.999Z`,
  }
}

function defaultEventStart(selectedDate: string): string {
  return `${selectedDate}T09:00:00.000Z`
}

function defaultEventEnd(selectedDate: string): string {
  return `${selectedDate}T10:00:00.000Z`
}

function defaultTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
}

function rruleUntil(value: string): string {
  return new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

function withUntil(recurrenceRule: string, occurrenceStart: string): string {
  const untilDate = new Date(occurrenceStart)
  untilDate.setUTCSeconds(untilDate.getUTCSeconds() - 1)
  const parts = recurrenceRule
    .split(';')
    .filter((part) => part && !part.toUpperCase().startsWith('UNTIL='))
  return [...parts, `UNTIL=${rruleUntil(untilDate.toISOString())}`].join(';')
}

function withoutUntil(recurrenceRule: string): string {
  return recurrenceRule
    .split(';')
    .filter((part) => part && !part.toUpperCase().startsWith('UNTIL='))
    .join(';')
}

function eventDurationMs(event: CalendarEvent): number {
  return new Date(event.end_time).getTime() - new Date(event.start_time).getTime()
}

function endFromOccurrence(event: CalendarEvent, occurrenceStart: string): string {
  return new Date(new Date(occurrenceStart).getTime() + eventDurationMs(event)).toISOString()
}

function beginLoad(set: (partial: Partial<CalendarState> | ((state: CalendarState) => Partial<CalendarState>)) => void) {
  set((state) => ({
    pendingLoadCount: state.pendingLoadCount + 1,
    isLoading: true,
    error: null,
  }))
}

function finishLoad(set: (partial: Partial<CalendarState> | ((state: CalendarState) => Partial<CalendarState>)) => void, error?: string) {
  set((state) => {
    const pendingLoadCount = Math.max(0, state.pendingLoadCount - 1)
    return {
      pendingLoadCount,
      isLoading: pendingLoadCount > 0,
      error: error ?? state.error,
    }
  })
}

export const useCalendarStore = create<CalendarState>((set, get) => ({
  events: [],
  eventReminders: [],
  timeBlocks: [],
  eventCacheVaultId: null,
  isLoading: false,
  pendingLoadCount: 0,
  error: null,
  selectedDate: new Date().toISOString().split('T')[0] ?? '',
  activeEventId: null,
  activeOccurrenceStart: null,
  activeView: 'day',
  use24Hour: false,

  loadEventsForRange: async (vaultId: string, start: string, end: string) => {
    if (get().eventCacheVaultId === vaultId) {
      set({ error: null })
      return
    }

    beginLoad(set)
    try {
      const events = (await invoke('get_calendar_events', {
        vaultId: vaultId,
      })) as CalendarEvent[]

      set((state) => {
        const eventsFromOtherVaults = state.events.filter((event) => event.vault_id !== vaultId)
        return {
          events: [...eventsFromOtherVaults, ...events],
          eventCacheVaultId: vaultId,
        }
      })
      finishLoad(set)
    } catch (error) {
      finishLoad(set, `Failed to load calendar events for ${start} - ${end}: ${errorMessage(error)}`)
      throw error
    }
  },

  loadTimeBlocksForRange: async (vaultId: string, start: string, end: string) => {
    beginLoad(set)
    try {
      const timeBlocks = (await invoke('get_time_blocks_by_range', {
        vaultId: vaultId,
        start,
        end,
      })) as TimeBlock[]

      set((state) => {
        const blocksFromOtherVaults = state.timeBlocks.filter((block) => block.vault_id !== vaultId)
        return {
          timeBlocks: [...blocksFromOtherVaults, ...timeBlocks],
        }
      })
      finishLoad(set)
    } catch (error) {
      finishLoad(set, `Failed to load time blocks for ${start} - ${end}: ${errorMessage(error)}`)
      throw error
    }
  },

  loadEventReminders: async (eventId: string) => {
    beginLoad(set)
    try {
      const reminders = (await invoke('get_event_reminders', {
        eventId: eventId,
      })) as CalendarEventReminder[]

      set((state) => {
        const remindersFromOtherEvents = state.eventReminders.filter((reminder) => reminder.event_id !== eventId)
        return {
          eventReminders: [...remindersFromOtherEvents, ...reminders],
        }
      })
      finishLoad(set)
    } catch (error) {
      finishLoad(set, `Failed to load event reminders: ${errorMessage(error)}`)
      throw error
    }
  },

  setSelectedDate: (date: string) => {
    set({ selectedDate: date })

    const activeVaultId = useWorkspaceStore.getState().activeVaultId
    if (!activeVaultId) {
      return
    }

    const { start, end } = bufferedRangeForDate(date)
    void Promise.all([
      get().loadEventsForRange(activeVaultId, start, end),
      get().loadTimeBlocksForRange(activeVaultId, start, end),
    ]).catch(() => undefined)
  },

  setActiveEventId: (eventId: string | null, occurrenceStart: string | null = null) => {
    set({ activeEventId: eventId, activeOccurrenceStart: eventId ? occurrenceStart : null })
  },

  setActiveView: (view) => set({ activeView: view }),
  setUse24Hour: (v) => set({ use24Hour: v }),

  goToToday: () => {
    get().setSelectedDate(new Date().toISOString().split('T')[0] ?? '')
  },

  goToPreviousDay: () => {
    const previousDate = addDays(get().selectedDate, -1)
    get().setSelectedDate(previousDate)
  },

  goToNextDay: () => {
    const nextDate = addDays(get().selectedDate, 1)
    get().setSelectedDate(nextDate)
  },

  createEvent: async (vaultId: string, event: Partial<CalendarEvent>) => {
    const previousState = get()
    const timestamp = nowIso()
    const selectedDate = previousState.selectedDate
    const nextEvent: CalendarEvent = {
      id: event.id ?? crypto.randomUUID(),
      vault_id: vaultId,
      title: event.title ?? 'New event',
      description: event.description ?? null,
      start_time: event.start_time ?? defaultEventStart(selectedDate),
      end_time: event.end_time ?? defaultEventEnd(selectedDate),
      is_all_day: event.is_all_day ?? false,
      timezone: event.timezone ?? defaultTimezone(),
      location: event.location ?? null,
      color: event.color ?? null,
      recurrence_rule: event.recurrence_rule ?? null,
      source: event.source ?? 'manual',
      external_id: event.external_id ?? null,
      exclude_from_ai: event.exclude_from_ai ?? false,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    set({
      ...previousState,
      events: [...previousState.events, nextEvent],
      eventCacheVaultId: null,
    })

    try {
      await invoke('create_calendar_event', { event: nextEvent })
      return nextEvent
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  updateEvent: async (event: CalendarEvent, recurrenceEditMode: CalendarRecurrenceEditMode = 'all', occurrenceStart?: string) => {
    const previousState = get()
    const existingEvent = previousState.events.find((item) => item.id === event.id)
    if (!existingEvent) {
      throw new Error(`Calendar event ${event.id} not found`)
    }

    if (existingEvent.recurrence_rule && recurrenceEditMode === 'this') {
      const effectiveOccurrenceStart = occurrenceStart ?? existingEvent.start_time
      const timestamp = nowIso()
      const overrideEvent: CalendarEvent = {
        ...event,
        id: crypto.randomUUID(),
        start_time: event.start_time === existingEvent.start_time ? effectiveOccurrenceStart : event.start_time,
        end_time: event.end_time === existingEvent.end_time ? endFromOccurrence(existingEvent, effectiveOccurrenceStart) : event.end_time,
        recurrence_rule: null,
        external_id: `recurrence-exception:${existingEvent.id}:${effectiveOccurrenceStart}`,
        hlc_timestamp: generateHlc(),
        created_at: timestamp,
        updated_at: timestamp,
      }

      set({
        ...previousState,
        events: [...previousState.events, overrideEvent],
        eventCacheVaultId: null,
        activeEventId: overrideEvent.id,
      })

      try {
        await invoke('create_calendar_event', { event: overrideEvent })
      } catch (error) {
        set(previousState)
        throw error
      }
      return
    }

    if (existingEvent.recurrence_rule && recurrenceEditMode === 'this_and_future') {
      const effectiveOccurrenceStart = occurrenceStart ?? existingEvent.start_time
      const timestamp = nowIso()
      const rootEvent: CalendarEvent = {
        ...existingEvent,
        recurrence_rule: withUntil(existingEvent.recurrence_rule, effectiveOccurrenceStart),
        hlc_timestamp: generateHlc(),
        updated_at: timestamp,
      }
      const splitEvent: CalendarEvent = {
        ...event,
        id: crypto.randomUUID(),
        start_time: event.start_time === existingEvent.start_time ? effectiveOccurrenceStart : event.start_time,
        end_time: event.end_time === existingEvent.end_time ? endFromOccurrence(existingEvent, effectiveOccurrenceStart) : event.end_time,
        recurrence_rule:
          event.recurrence_rule === existingEvent.recurrence_rule ? withoutUntil(existingEvent.recurrence_rule) : event.recurrence_rule,
        external_id: `recurrence-split:${existingEvent.id}:${effectiveOccurrenceStart}`,
        hlc_timestamp: generateHlc(),
        created_at: timestamp,
        updated_at: timestamp,
      }

      set({
        ...previousState,
        events: previousState.events.map((item) => (item.id === rootEvent.id ? rootEvent : item)).concat(splitEvent),
        eventCacheVaultId: null,
        activeEventId: splitEvent.id,
      })

      try {
        await invoke('update_calendar_event', { event: rootEvent })
        await invoke('create_calendar_event', { event: splitEvent })
      } catch (error) {
        set(previousState)
        throw error
      }
      return
    }

    const updatedEvent: CalendarEvent = {
      ...event,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      events: previousState.events.map((existingEvent) =>
        existingEvent.id === updatedEvent.id ? updatedEvent : existingEvent,
      ),
      eventCacheVaultId: null,
    })

    try {
      await invoke('update_calendar_event', { event: updatedEvent })
      await useNotificationStore.getState().fetchNotifications()
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteEvent: async (eventId: string) => {
    const previousState = get()
    const hlc = generateHlc()

    set({
      ...previousState,
      events: previousState.events.filter((event) => event.id !== eventId),
      eventReminders: previousState.eventReminders.filter((reminder) => reminder.event_id !== eventId),
      eventCacheVaultId: null,
      activeEventId: previousState.activeEventId === eventId ? null : previousState.activeEventId,
    })

    try {
      await invoke('delete_calendar_event', { eventId: eventId, hlc })
      await useNotificationStore.getState().fetchNotifications()
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  addEventReminder: async (eventId: string, offsetMinutes: number) => {
    const previousState = get()
    const event = previousState.events.find((item) => item.id === eventId)
    if (!event) {
      throw new Error(`Calendar event ${eventId} not found`)
    }

    const reminderTime = new Date(event.start_time)
    reminderTime.setUTCMinutes(reminderTime.getUTCMinutes() - offsetMinutes)
    const timestamp = nowIso()
    const reminder: CalendarEventReminder = {
      id: crypto.randomUUID(),
      event_id: eventId,
      remind_at: reminderTime.toISOString(),
      offset_minutes: offsetMinutes,
      reminder_type: 'notification',
      is_triggered: false,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    set({
      ...previousState,
      eventReminders: [...previousState.eventReminders, reminder],
    })

    try {
      await invoke('upsert_event_reminder', { reminder })
      await useNotificationStore.getState().fetchNotifications()
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteEventReminder: async (reminderId: string) => {
    const previousState = get()
    const hlc = generateHlc()

    set({
      ...previousState,
      eventReminders: previousState.eventReminders.filter((reminder) => reminder.id !== reminderId),
    })

    try {
      await invoke('delete_event_reminder', { reminderId: reminderId, hlc })
      await useNotificationStore.getState().fetchNotifications()
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  createTimeBlock: async (vaultId: string, block: Partial<TimeBlock>) => {
    const previousState = get()
    const timestamp = nowIso()
    const selectedDate = previousState.selectedDate
    const nextBlock: TimeBlock = {
      id: block.id ?? crypto.randomUUID(),
      vault_id: vaultId,
      title: block.title ?? 'New block',
      start_time: block.start_time ?? defaultEventStart(selectedDate),
      end_time: block.end_time ?? defaultEventEnd(selectedDate),
      color: block.color ?? null,
      quest_id: block.quest_id ?? null,
      page_id: block.page_id ?? null,
      is_completed: block.is_completed ?? false,
      notes: block.notes ?? null,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    set({
      ...previousState,
      timeBlocks: [...previousState.timeBlocks, nextBlock],
    })

    try {
      await invoke('create_time_block', { block: nextBlock })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  updateTimeBlock: async (block: TimeBlock) => {
    const previousState = get()
    const updatedBlock: TimeBlock = {
      ...block,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      timeBlocks: previousState.timeBlocks.map((existingBlock) =>
        existingBlock.id === updatedBlock.id ? updatedBlock : existingBlock,
      ),
    })

    try {
      await invoke('update_time_block', { block: updatedBlock })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteTimeBlock: async (blockId: string) => {
    const previousState = get()
    const hlc = generateHlc()

    set({
      ...previousState,
      timeBlocks: previousState.timeBlocks.filter((block) => block.id !== blockId),
    })

    try {
      await invoke('delete_time_block', { blockId: blockId, hlc })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  toggleTimeBlockCompleted: async (blockId: string) => {
    const previousState = get()
    const block = previousState.timeBlocks.find((item) => item.id === blockId)
    if (!block) {
      throw new Error(`Time block ${blockId} not found`)
    }

    const updatedBlock: TimeBlock = {
      ...block,
      is_completed: !block.is_completed,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      timeBlocks: previousState.timeBlocks.map((existingBlock) =>
        existingBlock.id === blockId ? updatedBlock : existingBlock,
      ),
    })

    try {
      await invoke('update_time_block', { block: updatedBlock })
    } catch (error) {
      set(previousState)
      throw error
    }
  },
}))

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId

  useCalendarStore.setState((currentState) => ({
    ...currentState,
    events: [],
    eventReminders: [],
    timeBlocks: [],
    eventCacheVaultId: null,
    isLoading: false,
    pendingLoadCount: 0,
    error: null,
    activeEventId: null,
    activeOccurrenceStart: null,
  }))

  if (!nextVaultId) {
    return
  }

  const { selectedDate } = useCalendarStore.getState()
  const { start, end } = bufferedRangeForDate(selectedDate)
  void Promise.all([
    useCalendarStore.getState().loadEventsForRange(nextVaultId, start, end),
    useCalendarStore.getState().loadTimeBlocksForRange(nextVaultId, start, end),
  ]).catch(() => undefined)
})
