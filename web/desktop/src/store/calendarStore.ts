import { invoke } from '../platform/invoke'
import { isDesktop } from '../platform/runtime'
import { clearReviewedRecurrence, keepReviewedRecurrence, verifyReviewedRecurrence } from '../platform/calendarRecurrenceReview'
import { create } from 'zustand'
import type { CalendarEvent, CalendarEventReminder, TimeBlock } from '../types/workspace'
import {
  addCalendarDays,
  endOfDateIso,
  exceptionFor,
  isoFromDateMinutes,
  startOfDateIso,
  supportedTimeZones,
  systemTimeZone,
  todayDateKey,
} from '../utils/calendarModel'
import { useNotificationStore } from './notificationStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { followingOverrides, occurrenceEnd, splitRecurrence } from '../utils/calendarRecurrence'
import { workspaceSessionGuard } from './workspaceMutation'
import { ScopedEntityReads } from './scopedEntityReads'
import { useAuthStore } from './authStore'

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
  displayTimezone: string

  loadEventsForRange: (vaultId: string, start: string, end: string, options?: { refresh?: boolean }) => Promise<void>
  loadTimeBlocksForRange: (vaultId: string, start: string, end: string) => Promise<void>
  loadEventReminders: (eventId: string) => Promise<void>

  setSelectedDate: (date: string) => void
  setActiveEventId: (eventId: string | null, occurrenceStart?: string | null) => void
  setActiveView: (view: CalendarViewMode) => void
  setUse24Hour: (v: boolean) => void
  setDisplayTimezone: (timeZone: string) => void
  goToToday: () => void
  goToPreviousDay: () => void
  goToNextDay: () => void

  createEvent: (vaultId: string, event: Partial<CalendarEvent>) => Promise<CalendarEvent>
  updateEvent: (
    event: CalendarEvent,
    recurrenceEditMode?: CalendarRecurrenceEditMode,
    occurrenceStart?: string,
    reviewedExceptions?: string,
    reviewedWindow?: Pick<Partial<CalendarEvent>, 'start_time' | 'end_time'>,
  ) => Promise<void>
  deleteEvent: (eventId: string, mode?: CalendarRecurrenceEditMode, occurrenceStart?: string, reviewed?: RecurrenceDeleteBaseline) => Promise<void>
  restoreEvent: (event: CalendarEvent) => Promise<void>

  addEventReminder: (eventId: string, offsetMinutes: number, identity?: { id: string; createdAt: string }) => Promise<void>
  deleteEventReminder: (reminderId: string) => Promise<void>

  createTimeBlock: (vaultId: string, block: Partial<TimeBlock>) => Promise<void>
  updateTimeBlock: (block: TimeBlock) => Promise<void>
  deleteTimeBlock: (blockId: string) => Promise<void>
  toggleTimeBlockCompleted: (blockId: string) => Promise<void>
  setReviewedTimeBlockCompletion: (block: TimeBlock, completed: boolean) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function initialDisplayTimezone(): string {
  try {
    const stored = window.localStorage.getItem('synapse-calendar-timezone')
    return stored && (stored === 'UTC' || supportedTimeZones().includes(stored)) ? stored : systemTimeZone()
  } catch {
    return systemTimeZone()
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function refreshNotifications() {
  // Notification reads must not turn an acknowledged schedule write into a failed save.
  await useNotificationStore.getState().fetchNotifications().catch(() => undefined)
}

function bufferedRangeForDate(isoDate: string, timeZone: string): { start: string; end: string } {
  const bufferStartDay = addCalendarDays(isoDate, -1)
  const bufferEndDay = addCalendarDays(isoDate, 1)
  return {
    start: startOfDateIso(bufferStartDay, timeZone),
    end: endOfDateIso(bufferEndDay, timeZone),
  }
}

function defaultEventStart(selectedDate: string, timeZone: string): string {
  return isoFromDateMinutes(selectedDate, 9 * 60, timeZone)
}

function defaultEventEnd(selectedDate: string, timeZone: string): string {
  return isoFromDateMinutes(selectedDate, 10 * 60, timeZone)
}

type CalendarOperation = {
  operation_id: string
  events: CalendarEvent[]
  expected_revisions: Record<string, string | null>
  restore_event_ids?: string[]
}
const pendingRecurrence = new WeakMap<CalendarEvent, Map<string, CalendarOperation>>()

export function recurrenceExceptionIdentity(root: CalendarEvent, events: CalendarEvent[]): string {
  return JSON.stringify(events.filter(event => event.vault_id === root.vault_id
    && event.external_id?.startsWith(`recurrence-exception:${root.id}:`))
    .map(event => [event.id, event.hlc_timestamp]).sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0))
}

export type RecurrenceDeleteBaseline = { rootId: string; rootRevision: string; exceptions: string }

export function recurrenceDeleteBaseline(event: CalendarEvent, events: CalendarEvent[]): RecurrenceDeleteBaseline | undefined {
  const exception = exceptionFor(event)
  const root = exception ? events.find(row => row.id === exception.rootId && !row.is_deleted) : event
  return root?.recurrence_rule ? {
    rootId: root.id, rootRevision: root.hlc_timestamp, exceptions: recurrenceExceptionIdentity(root, events),
  } : undefined
}

function recurrenceOperation(existing: CalendarEvent, edited: CalendarEvent, mode: CalendarRecurrenceEditMode, occurrence: string, events: CalendarEvent[]): CalendarOperation {
  const bounds = mode === 'all' ? null : splitRecurrence(existing, occurrence)
  const timestamp = nowIso()
  const stamp = (event: CalendarEvent): CalendarEvent => ({ ...event, hlc_timestamp: generateHlc(), updated_at: timestamp })
  const selected = new Date(occurrence).toISOString()
  const nextStart = edited.start_time === existing.start_time ? selected : edited.start_time
  const nextEnd = edited.end_time === existing.end_time ? occurrenceEnd(existing, selected) : edited.end_time
  let changes: CalendarEvent[]
  if (mode === 'all' || bounds?.before === 0 && mode === 'this_and_future') {
    const following = stamp(edited)
    changes = [following, ...followingOverrides(existing, following, existing.start_time, events).map(stamp)]
  } else if (mode === 'this') {
    const externalId = `recurrence-exception:${existing.id}:${selected}`
    const overrides = events.filter(event => event.external_id?.startsWith(`recurrence-exception:${existing.id}:`) && Date.parse(event.external_id.slice(`recurrence-exception:${existing.id}:`.length)) === Date.parse(selected))
    if (overrides.length > 1) throw new Error('This occurrence has duplicate overrides. Review them before editing.')
    const override = overrides[0]
    if (override?.is_deleted) throw new Error('This occurrence was deleted. Restore it before editing.')
    changes = [stamp(existing), stamp({ ...edited, id: override?.id ?? crypto.randomUUID(), start_time: nextStart, end_time: nextEnd, recurrence_rule: null, external_id: externalId, created_at: override?.created_at ?? timestamp })]
  } else {
    if (!bounds) throw new Error('The recurrence scope is invalid.')
    const following = stamp({
      ...edited, id: crypto.randomUUID(), start_time: nextStart, end_time: nextEnd,
      recurrence_rule: edited.recurrence_rule === existing.recurrence_rule ? bounds.following : edited.recurrence_rule,
      external_id: `recurrence-split:${existing.id}:${selected}`, created_at: timestamp,
    })
    changes = [stamp({ ...existing, recurrence_rule: bounds.original }), following,
      ...followingOverrides(existing, following, selected, events).map(stamp)]
  }
  return {
    operation_id: crypto.randomUUID(), events: changes,
    expected_revisions: Object.fromEntries(changes.map(change => [change.id, events.find(event => event.id === change.id)?.hlc_timestamp ?? null])),
  }
}

function deletionOperation(root: CalendarEvent, mode: CalendarRecurrenceEditMode, occurrence: string, events: CalendarEvent[]): CalendarOperation {
  const selected = new Date(occurrence).toISOString()
  const bounds = mode === 'all' ? null : splitRecurrence(root, selected)
  const timestamp = nowIso()
  const stamp = (row: CalendarEvent): CalendarEvent => ({ ...row, hlc_timestamp: generateHlc(), updated_at: timestamp })
  const exceptions = events.filter(row => exceptionFor(row)?.rootId === root.id)
  let changes: CalendarEvent[]
  if (mode === 'this') {
    const matches = exceptions.filter(row => exceptionFor(row)?.occurrenceStart === selected)
    if (matches.length > 1) throw new Error('This occurrence has duplicate exceptions. Review them before deleting.')
    const cancelled = matches[0] ?? { ...root, id: crypto.randomUUID(), start_time: selected, end_time: occurrenceEnd(root, selected), recurrence_rule: null, external_id: `recurrence-exception:${root.id}:${selected}`, created_at: timestamp }
    changes = [stamp(root), stamp({ ...cancelled, is_deleted: true })]
  } else if (mode === 'all' || bounds?.before === 0) {
    changes = [stamp({ ...root, is_deleted: true }), ...exceptions.filter(row => !row.is_deleted).map(row => stamp({ ...row, is_deleted: true }))]
  } else {
    if (!bounds) throw new Error('The recurrence scope is invalid.')
    changes = [stamp({ ...root, recurrence_rule: bounds.original }), ...exceptions.filter(row => !row.is_deleted && Date.parse(exceptionFor(row)!.occurrenceStart) >= Date.parse(selected)).map(row => stamp({ ...row, is_deleted: true }))]
  }
  return { operation_id: crypto.randomUUID(), events: changes, expected_revisions: Object.fromEntries(changes.map(row => [row.id, events.find(original => original.id === row.id)?.hlc_timestamp ?? null])) }
}

function beginLoad(set: (partial: Partial<CalendarState> | ((state: CalendarState) => Partial<CalendarState>)) => void) {
  set((state) => ({
    pendingLoadCount: state.pendingLoadCount + 1,
    isLoading: true,
    error: null,
  }))
}

let calendarReadEpoch = 0
const eventReads = new ScopedEntityReads()

export async function refreshCalendarEvents(vaultId?: string): Promise<void> {
  eventReads.clear()
  useCalendarStore.setState({ eventCacheVaultId: null })
  if (!vaultId) return
  const calendar = useCalendarStore.getState()
  const { start, end } = bufferedRangeForDate(calendar.selectedDate, calendar.displayTimezone)
  await calendar.loadEventsForRange(vaultId, start, end, { refresh: true })
}
function calendarReadGuard(): () => void {
  const guard = workspaceSessionGuard(), epoch = calendarReadEpoch
  return () => {
    guard()
    if (epoch !== calendarReadEpoch) throw new Error('The calendar workspace changed.')
  }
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
  selectedDate: todayDateKey(),
  activeEventId: null,
  activeOccurrenceStart: null,
  activeView: 'day',
  use24Hour: false,
  displayTimezone: initialDisplayTimezone(),

  loadEventsForRange: async (vaultId: string, start: string, end: string, options?: { refresh?: boolean }) => {
    const guard = calendarReadGuard()
    if (get().eventCacheVaultId === vaultId && !options?.refresh) {
      set({ error: null })
      return
    }

    const current = eventReads.begin(vaultId, () => get().events.filter(event => event.vault_id === vaultId))
    beginLoad(set)
    try {
      const events = (await invoke('get_calendar_events', {
        vaultId: vaultId,
        includeRecurrenceTombstones: true,
      })) as CalendarEvent[]
      guard()
      if (!current()) { finishLoad(set); return }

      set((state) => {
        const eventsFromOtherVaults = state.events.filter((event) => event.vault_id !== vaultId)
        return {
          events: [...eventsFromOtherVaults, ...events],
          eventCacheVaultId: vaultId,
        }
      })
      finishLoad(set)
    } catch (error) {
      guard()
      if (!current()) { finishLoad(set); return }
      finishLoad(set, `Failed to load calendar events for ${start} - ${end}: ${errorMessage(error)}`)
      throw error
    }
  },

  loadTimeBlocksForRange: async (vaultId: string, start: string, end: string) => {
    const guard = calendarReadGuard()
    beginLoad(set)
    try {
      const timeBlocks = (await invoke('get_time_blocks_by_range', {
        vaultId: vaultId,
        start,
        end,
      })) as TimeBlock[]
      guard()

      set((state) => {
        const blocksFromOtherVaults = state.timeBlocks.filter((block) => block.vault_id !== vaultId)
        return {
          timeBlocks: [...blocksFromOtherVaults, ...timeBlocks],
        }
      })
      finishLoad(set)
    } catch (error) {
      guard()
      finishLoad(set, `Failed to load time blocks for ${start} - ${end}: ${errorMessage(error)}`)
      throw error
    }
  },

  loadEventReminders: async (eventId: string) => {
    const guard = calendarReadGuard()
    beginLoad(set)
    try {
      const reminders = (await invoke('get_event_reminders', {
        eventId: eventId,
      })) as CalendarEventReminder[]
      guard()

      set((state) => {
        const remindersFromOtherEvents = state.eventReminders.filter((reminder) => reminder.event_id !== eventId)
        return {
          eventReminders: [...remindersFromOtherEvents, ...reminders],
        }
      })
      finishLoad(set)
    } catch (error) {
      guard()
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

    const { start, end } = bufferedRangeForDate(date, get().displayTimezone)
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
  setDisplayTimezone: (displayTimezone) => {
    try {
      window.localStorage.setItem('synapse-calendar-timezone', displayTimezone)
    } catch {
      // The active session still uses the selected timezone when storage is unavailable.
    }
    set({ displayTimezone })
  },

  goToToday: () => {
    get().setSelectedDate(todayDateKey(get().displayTimezone))
  },

  goToPreviousDay: () => {
    const previousDate = addCalendarDays(get().selectedDate, -1)
    get().setSelectedDate(previousDate)
  },

  goToNextDay: () => {
    const nextDate = addCalendarDays(get().selectedDate, 1)
    get().setSelectedDate(nextDate)
  },

  createEvent: async (vaultId: string, event: Partial<CalendarEvent>) => {
    const previousState = get()
    const timestamp = nowIso()
    const selectedDate = previousState.selectedDate
    const timeZone = event.timezone ?? previousState.displayTimezone
    const nextEvent: CalendarEvent = {
      id: event.id ?? crypto.randomUUID(),
      vault_id: vaultId,
      title: event.title ?? 'New event',
      description: event.description ?? null,
      start_time: event.start_time ?? defaultEventStart(selectedDate, timeZone),
      end_time: event.end_time ?? defaultEventEnd(selectedDate, timeZone),
      is_all_day: event.is_all_day ?? false,
      timezone: timeZone,
      location: event.location ?? null,
      color: event.color ?? null,
      recurrence_rule: event.recurrence_rule ?? null,
      source: event.source ?? 'manual',
      external_id: event.external_id ?? null,
      exclude_from_ai: event.exclude_from_ai ?? false,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: event.created_at ?? timestamp,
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
      set(current => ({ events: current.events.filter(item => item !== nextEvent), eventCacheVaultId: null }))
      throw error
    }
  },

  updateEvent: async (event: CalendarEvent, recurrenceEditMode: CalendarRecurrenceEditMode = 'all', occurrenceStart?: string,
    reviewedExceptions?: string, reviewedWindow?: Pick<Partial<CalendarEvent>, 'start_time' | 'end_time'>) => {
    const previousState = get()
    const existingEvent = previousState.events.find((item) => item.id === event.id)
    if (!existingEvent) {
      throw new Error(`Calendar event ${event.id} not found`)
    }

    const occurrence = occurrenceStart ?? existingEvent.start_time
    if (!isDesktop() && (existingEvent.recurrence_rule || exceptionFor(existingEvent))) {
      const guard = calendarReadGuard()
      const identities = recurrenceExceptionIdentity(existingEvent, previousState.events)
      if (event.hlc_timestamp !== existingEvent.hlc_timestamp || reviewedExceptions !== identities) {
        throw new Error('The series or an occurrence changed. Reopen it before applying the change.')
      }
      const { title, description, location, color, is_all_day, timezone, exclude_from_ai, recurrence_rule } = event
      const changes = { title, description, location, color, is_all_day, timezone, exclude_from_ai, recurrence_rule,
        recurrence_edit_mode: recurrenceEditMode, occurrence_start: occurrence,
        ...reviewedWindow,
      }
      const draft = await keepReviewedRecurrence(event.vault_id, event.id, event.hlc_timestamp, identities, changes)
      guard()
      if (useWorkspaceStore.getState().activeVaultId !== event.vault_id) {
        throw new Error('Reopen the series in the current Vault.')
      }
      const receipt = await verifyReviewedRecurrence(draft).catch((failure: unknown) => {
        guard()
        const message = failure instanceof Error ? failure.message : 'The recurring change could not be verified.'
        throw new Error(message + ' Check the protected change in Recovery.')
      })
      guard()
      await clearReviewedRecurrence(draft).catch(() => false)
      guard()
      set({ eventCacheVaultId: null })
      const { start, end } = bufferedRangeForDate(get().selectedDate, get().displayTimezone)
      await get().loadEventsForRange(event.vault_id, start, end, { refresh: true }).catch(() => undefined)
      guard()
      if (get().activeEventId === existingEvent.id && useWorkspaceStore.getState().activeVaultId === event.vault_id) {
        const moved = get().events.some(row => row.id === receipt.event_id && !row.is_deleted)
        set({ activeEventId: moved ? receipt.event_id : null, activeOccurrenceStart: null })
      }
      await refreshNotifications()
      return
    }
    if (existingEvent.recurrence_rule) {
      const signature = JSON.stringify({ ...event, hlc_timestamp: undefined, updated_at: undefined, recurrenceEditMode, occurrence })
      const pending = pendingRecurrence.get(existingEvent) ?? new Map<string, CalendarOperation>()
      const operation = pending.get(signature) ?? recurrenceOperation(existingEvent, event, recurrenceEditMode, occurrence, previousState.events)
      pending.set(signature, operation)
      pendingRecurrence.set(existingEvent, pending)
      const changes = new Map(operation.events.map(change => [change.id, change]))
      const originals = new Map(previousState.events.map(original => [original.id, original]))
      const active = recurrenceEditMode === 'this' ? operation.events[1]
        : operation.events.find(row => row.external_id?.startsWith(`recurrence-split:${existingEvent.id}:`)) ?? operation.events[0]
      try {
        await invoke('apply_calendar_operation', { payload: operation })
        pending.delete(signature)
      } catch (error) {
        set({ eventCacheVaultId: null })
        throw error
      }
      // Logout/reset or a removed vault must not be undone by a late acknowledgment.
      if (!get().events.some(item => item.id === existingEvent.id && item.vault_id === existingEvent.vault_id)) return
      set(current => ({
        events: current.events.map(item => item === originals.get(item.id) ? changes.get(item.id) ?? item : item)
          .concat(operation.events.filter(change => !current.events.some(item => item.id === change.id) && !originals.has(change.id))),
        eventCacheVaultId: null,
        activeEventId: current.activeEventId === existingEvent.id ? active.id : current.activeEventId,
        activeOccurrenceStart: current.activeEventId === existingEvent.id ? null : current.activeOccurrenceStart,
      }))
      await refreshNotifications()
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
    } catch (error) {
      set(current => ({ events: current.events.map(item => item === updatedEvent ? existingEvent : item), eventCacheVaultId: null }))
      throw error
    }
    await refreshNotifications()
  },

  deleteEvent: async (eventId: string, mode: CalendarRecurrenceEditMode = 'all', occurrenceStart?: string, reviewed?: RecurrenceDeleteBaseline) => {
    const previous = get()
    const event = previous.events.find(row => row.id === eventId && !row.is_deleted)
    if (!event) throw new Error('The event is no longer available. Reload the calendar.')
    const exception = exceptionFor(event)
    const root = exception ? previous.events.find(row => row.id === exception.rootId && !row.is_deleted) : event
    if (exception && !root?.recurrence_rule) throw new Error('The recurring parent is unavailable. Reload the calendar.')
    if (root?.recurrence_rule) {
      const selected = exception?.occurrenceStart ?? occurrenceStart ?? root.start_time
      const scope = exception ? 'this' : mode
      if (!isDesktop()) {
        const guard = calendarReadGuard()
        const current = recurrenceDeleteBaseline(event, previous.events)
        if (!reviewed || current?.rootId !== reviewed.rootId || current.rootRevision !== reviewed.rootRevision
          || current.exceptions !== reviewed.exceptions) {
          throw new Error('The recurring series changed. Reopen it to review the deletion.')
        }
        const draft = await keepReviewedRecurrence(root.vault_id, root.id, reviewed.rootRevision, reviewed.exceptions,
          { recurrence_edit_mode: scope, occurrence_start: selected }, true)
        guard()
        if (useWorkspaceStore.getState().activeVaultId !== root.vault_id) throw new Error('Reopen the series in the current Vault.')
        try { await verifyReviewedRecurrence(draft) }
        catch (error) {
          guard()
          throw new Error((error instanceof Error ? error.message : 'The deletion could not be verified.')
            + ' Check the protected deletion in Recovery.')
        }
        guard()
        await clearReviewedRecurrence(draft).catch(() => false)
        guard()
        set(state => ({ eventCacheVaultId: null, ...(state.activeEventId === eventId
          ? { activeEventId: null, activeOccurrenceStart: null } : {}) }))
        const { start, end } = bufferedRangeForDate(get().selectedDate, get().displayTimezone)
        await get().loadEventsForRange(root.vault_id, start, end, { refresh: true }).catch(() => undefined)
        guard()
        await refreshNotifications()
        return
      }
      const signature = JSON.stringify({ delete: true, scope, selected })
      const pending = pendingRecurrence.get(root) ?? new Map<string, CalendarOperation>()
      const operation = pending.get(signature) ?? deletionOperation(root, scope, selected, previous.events)
      pending.set(signature, operation)
      pendingRecurrence.set(root, pending)
      await invoke('apply_calendar_operation', { payload: operation })
      pending.delete(signature)
      if (!get().events.some(row => row.id === root.id && row.vault_id === root.vault_id)) return
      const changes = new Map(operation.events.map(row => [row.id, row]))
      const originals = new Map(previous.events.map(row => [row.id, row]))
      set(current => ({
        events: current.events.map(row => row === originals.get(row.id) ? changes.get(row.id) ?? row : row)
          .concat(operation.events.filter(row => !originals.has(row.id) && !current.events.some(item => item.id === row.id))),
        eventReminders: current.eventReminders.filter(row => !changes.get(row.event_id)?.is_deleted),
        eventCacheVaultId: null,
        activeEventId: current.activeEventId === eventId ? null : current.activeEventId,
        activeOccurrenceStart: current.activeEventId === eventId ? null : current.activeOccurrenceStart,
      }))
      await refreshNotifications()
      return
    }
    const pending = pendingRecurrence.get(event) ?? new Map<string, CalendarOperation>()
    const signature = 'delete:one-time'
    const operation = pending.get(signature) ?? {
      operation_id: crypto.randomUUID(),
      events: [{ ...event, is_deleted: true, hlc_timestamp: generateHlc(event.hlc_timestamp), updated_at: nowIso() }],
      expected_revisions: { [event.id]: event.hlc_timestamp },
    }
    pending.set(signature, operation)
    pendingRecurrence.set(event, pending)
    await invoke('apply_calendar_operation', { payload: operation })
    pending.delete(signature)
    set(current => current.events.some(row => row === event) ? ({
      events: current.events.filter(row => row !== event),
      eventReminders: current.eventReminders.filter(reminder => reminder.event_id !== eventId),
      eventCacheVaultId: null,
      activeEventId: current.activeEventId === eventId ? null : current.activeEventId,
      activeOccurrenceStart: current.activeEventId === eventId ? null : current.activeOccurrenceStart,
    }) : current)
    await refreshNotifications()
  },

  restoreEvent: async (event: CalendarEvent) => {
    if (!event.is_deleted) throw new Error('This event is already active. Refresh Trash.')
    if (event.recurrence_rule || event.external_id?.startsWith('recurrence-exception:')) {
      throw new Error('Recurring events need a reviewed series restore.')
    }
    const pending = pendingRecurrence.get(event) ?? new Map<string, CalendarOperation>()
    const signature = 'restore:one-time'
    const operation = pending.get(signature) ?? {
      operation_id: crypto.randomUUID(),
      events: [{ ...event, is_deleted: false, hlc_timestamp: generateHlc(event.hlc_timestamp), updated_at: nowIso() }],
      expected_revisions: { [event.id]: event.hlc_timestamp },
      restore_event_ids: [event.id],
    } satisfies CalendarOperation
    pending.set(signature, operation)
    pendingRecurrence.set(event, pending)
    await invoke('apply_calendar_operation', { payload: operation })
    pending.delete(signature)
    set(state => ({
      eventCacheVaultId: state.eventCacheVaultId === event.vault_id ? null : state.eventCacheVaultId,
      events: state.events.filter(row => row.id !== event.id || !row.is_deleted || row.hlc_timestamp !== event.hlc_timestamp),
    }))
  },

  addEventReminder: async (eventId: string, offsetMinutes: number, identity) => {
    const previousState = get()
    const event = previousState.events.find((item) => item.id === eventId)
    if (!event) {
      throw new Error(`Calendar event ${eventId} not found`)
    }

    const reminderTime = new Date(event.start_time)
    reminderTime.setUTCMinutes(reminderTime.getUTCMinutes() - offsetMinutes)
    const timestamp = nowIso()
    const reminder: CalendarEventReminder = {
      id: identity?.id ?? crypto.randomUUID(),
      event_id: eventId,
      remind_at: reminderTime.toISOString(),
      offset_minutes: offsetMinutes,
      reminder_type: 'notification',
      is_triggered: false,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: identity?.createdAt ?? timestamp,
      updated_at: timestamp,
    }

    set({
      ...previousState,
      eventReminders: [...previousState.eventReminders, reminder],
    })

    try {
      await invoke('upsert_event_reminder', { reminder })
    } catch (error) {
      set(current => ({ eventReminders: current.eventReminders.filter(item => item !== reminder) }))
      throw error
    }
    await refreshNotifications()
  },

  deleteEventReminder: async (reminderId: string) => {
    const hlc = generateHlc()
    await invoke('delete_event_reminder', { reminderId: reminderId, hlc })
    set(current => ({ eventReminders: current.eventReminders.filter(reminder => reminder.id !== reminderId) }))
    await refreshNotifications()
  },

  createTimeBlock: async (vaultId: string, block: Partial<TimeBlock>) => {
    const previousState = get()
    const timestamp = nowIso()
    const selectedDate = previousState.selectedDate
    const timeZone = previousState.displayTimezone
    const nextBlock: TimeBlock = {
      id: block.id ?? crypto.randomUUID(),
      vault_id: vaultId,
      title: block.title ?? 'New block',
      start_time: block.start_time ?? defaultEventStart(selectedDate, timeZone),
      end_time: block.end_time ?? defaultEventEnd(selectedDate, timeZone),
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
  setReviewedTimeBlockCompletion: async (reviewed, completed) => {
    const current = get().timeBlocks.find(row => row.id === reviewed.id)
    if (!current || current.is_deleted || current.vault_id !== reviewed.vault_id
      || current.hlc_timestamp !== reviewed.hlc_timestamp || current.is_completed === completed) {
      throw new Error('The time block changed. Reopen it before changing completion.')
    }
    const guard = workspaceSessionGuard()
    const saved = await invoke<TimeBlock>('set_time_block_completed', {
      blockId: reviewed.id, vaultId: reviewed.vault_id, expectedRevision: reviewed.hlc_timestamp, completed,
    })
    guard()
    if (useWorkspaceStore.getState().activeVaultId === reviewed.vault_id) {
      set(state => ({ timeBlocks: state.timeBlocks.map(row => row === current ? saved : row) }))
    }
  },
}))

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useAuthStore.subscribe((state, previous) => {
  if (state.user?.id === previous.user?.id && state.isAuthenticated === previous.isAuthenticated && state.isLocked === previous.isLocked) return
  calendarReadEpoch++
  eventReads.clear()
  // Retire pending indicators with their reads; a late completion cannot clear a newer owner's count.
  useCalendarStore.setState({ pendingLoadCount: 0, isLoading: false, error: null, eventCacheVaultId: null })
})

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId
  calendarReadEpoch++
  eventReads.clear()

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

  const { selectedDate, displayTimezone } = useCalendarStore.getState()
  const { start, end } = bufferedRangeForDate(selectedDate, displayTimezone)
  void Promise.all([
    useCalendarStore.getState().loadEventsForRange(nextVaultId, start, end),
    useCalendarStore.getState().loadTimeBlocksForRange(nextVaultId, start, end),
  ]).catch(() => undefined)
})
