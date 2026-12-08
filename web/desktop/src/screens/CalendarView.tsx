import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import FullCalendar, { type CalendarRef, type DateSelectInfo, type DatesSetInfo, type EventApi, type EventClickInfo, type EventDisplayInfo, type EventDropInfo, type EventInput, type EventResizeDoneInfo, type MountInfo } from '@fullcalendar/react'
import dayGridPlugin from '@fullcalendar/react/daygrid'
import interactionPlugin from '@fullcalendar/react/interaction'
import listPlugin from '@fullcalendar/react/list'
import timeGridPlugin from '@fullcalendar/react/timegrid'
import '@fullcalendar/react/skeleton.css'
import themePlugin from '@fullcalendar/react/themes/forma'
import '@fullcalendar/react/themes/forma/theme.css'
import * as Dialog from '@radix-ui/react-dialog'
import { useLocation, useNavigate } from 'react-router-dom'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, Eye, EyeOff, Globe2, Plus, RefreshCw, X } from 'lucide-react'
import { searchVault } from '../api/search'
import AirGapBlocker from '../components/AirGapBlocker'
import CalendarOffsetChoice from '../components/CalendarOffsetChoice'
import EventDetailPanel from '../components/EventDetailPanel'
import DateTimeField from '../components/ui/DateTimeField'
import DateField from '../components/ui/DateField'
import { LoaderCircle } from '../components/ui/icons'
import Sectograph from '../components/Sectograph'
import TimeBlockWorkbench from '../components/TimeBlockWorkbench'
import { useElementWidth } from '../hooks/useElementWidth'
import { recurrenceExceptionIdentity, useCalendarStore, type CalendarRecurrenceEditMode, type CalendarViewMode } from '../store/calendarStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useQuestStore } from '../store/questStore'
import { browserSessionGuard } from '../platform/browserSession'
import { browserSearchVersion } from '../platform/browserEntityChanges'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { loadChronoMarkers, markerKey, markerType, type ChronoMarker, type ChronoMarkers } from '../platform/chronoMarkers'
import { isDesktop } from '../platform/runtime'
import { openTimeBlockForm, TIME_BLOCKS_SAVED, type TimeBlockForm } from '../platform/timeBlockReview'
import type { CalendarEvent, TimeBlock } from '../types/workspace'
import {
  addCalendarDays,
  allDayEventDates,
  dateKeyAt,
  dateTimeLocalValue,
  eventAppearsOnDay,
  expandCalendarEvents,
  exceptionFor,
  isoFromDateMinutes,
  resolveCalendarSchedule,
  resolveElapsedCalendarSchedule,
  startOfDateIso,
  supportedTimeZones,
  systemTimeZone,
  todayDateKey,
  visibleRangeForView,
  type VisibleCalendarEvent,
} from '../utils/calendarModel'
import '../styles/calendar.css'
import { keepCalendarHeaderText, keepCalendarScrollAccessible } from '../utils/calendarAccessibility'

type QuickCreateDraft = { id: string; createdAt: string; title: string; startTime: string; endTime: string; isAllDay: boolean; location: string; sourceText: string; elapsedMinutes?: number; localRange?: { starts: string; ends: string } }
type CalendarEventMeta = { kind: 'event' | 'time-block'; sourceId: string; visibleKey: string | null; occurrenceStart: string | null; isOccurrence: boolean }
type PendingRecurringChange = {
  nextEvent: CalendarEvent; slot: string; originalStart: string; starts: string; ends: string;
  singleOccurrence: boolean; exceptions: string; revert: () => void
}

const VIEW_CONFIG: Array<{ value: CalendarViewMode; label: string; fullCalendarView: string }> = [
  { value: 'day', label: 'Day', fullCalendarView: 'timeGridDay' },
  { value: 'week', label: 'Week', fullCalendarView: 'timeGridWeek' },
  { value: 'month', label: 'Month', fullCalendarView: 'dayGridMonth' },
  { value: 'agenda', label: 'Agenda', fullCalendarView: 'listMonth' },
]
const DEFAULT_EVENT_MINUTES = 60
const NO_MARKERS: ChronoMarker[] = []

function parseEventMeta(event: EventApi): CalendarEventMeta | null {
  const props = event.extendedProps as Record<string, unknown>
  if ((props.kind !== 'event' && props.kind !== 'time-block') || typeof props.sourceId !== 'string') return null
  return {
    kind: props.kind,
    sourceId: props.sourceId,
    visibleKey: typeof props.visibleKey === 'string' ? props.visibleKey : null,
    occurrenceStart: typeof props.occurrenceStart === 'string' ? props.occurrenceStart : null,
    isOccurrence: props.isOccurrence === true,
  }
}

function eventStartAndEnd(event: EventApi, timeZone: string): { start: string; end: string } | null {
  if (event.allDay) {
    const startDay = event.startStr.slice(0, 10)
    const endDay = event.endStr ? event.endStr.slice(0, 10) : addCalendarDays(startDay, 1)
    return { start: startOfDateIso(startDay, timeZone), end: startOfDateIso(endDay, timeZone) }
  }
  if (!event.start) return null
  return {
    start: event.start.toISOString(),
    end: event.end?.toISOString() ?? new Date(event.start.getTime() + DEFAULT_EVENT_MINUTES * 60_000).toISOString(),
  }
}

function eventInput(item: VisibleCalendarEvent): EventInput {
  const event = item.renderEvent
  const dates = event.is_all_day ? allDayEventDates(event) : { start: item.startTime, end: item.endTime }
  return {
    id: item.key,
    title: event.title,
    start: dates.start,
    end: dates.end,
    allDay: event.is_all_day,
    backgroundColor: event.color ?? 'var(--event-color-1)',
    borderColor: event.color ?? 'var(--event-color-1)',
    textColor: 'var(--text-primary)',
    extendedProps: { kind: 'event', sourceId: item.event.id, visibleKey: item.key, occurrenceStart: item.occurrenceStart, isOccurrence: item.isOccurrence },
  }
}

function pad2(value: number): string { return String(value).padStart(2, '0') }

function weekdayDate(baseDate: string, weekday: number, forceNext: boolean): string {
  const currentDay = new Date(`${baseDate}T12:00:00`).getDay()
  let delta = (weekday - currentDay + 7) % 7
  if (delta === 0 && forceNext) delta = 7
  return addCalendarDays(baseDate, delta)
}

function parseTimeParts(hourText: string, minuteText: string | undefined, marker: string | undefined): number {
  let hour = Number(hourText)
  const minute = Number(minuteText ?? '0')
  if (marker?.toLowerCase() === 'pm' && hour < 12) hour += 12
  if (marker?.toLowerCase() === 'am' && hour === 12) hour = 0
  return Math.max(0, Math.min(23, hour)) * 60 + Math.max(0, Math.min(59, minute))
}

function cleanDraftTitle(input: string): string {
  return input
    .replace(/\b(today|tomorrow|next\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday))\b/gi, '')
    .replace(/\b(on|at|from|for)\b/gi, '')
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, '')
    .replace(/\b\d{1,2}(?::\d{2})?\s*(am|pm)?\s*(-|to)\s*\d{1,2}(?::\d{2})?\s*(am|pm)?\b/gi, '')
    .replace(/\b\d{1,2}(?::\d{2})?\s*(am|pm)\b/gi, '')
    .replace(/\b(noon|midnight)\b/gi, '')
    .replace(/\b\d+(?:\.\d+)?\s*(h|hr|hrs|hour|hours|min|mins|minute|minutes)\b/gi, '')
    .replace(/\s+/g, ' ').trim()
}

function draftFromNaturalLanguage(input: string, selectedDate: string, timeZone: string): QuickCreateDraft {
  const sourceText = input.trim()
  const normalized = sourceText.toLowerCase()
  const weekdayIndex: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 }
  let day = selectedDate
  const isoDateMatch = /\b(\d{4}-\d{1,2}-\d{1,2})\b/.exec(normalized)
  if (isoDateMatch?.[1]) {
    const [year, month, date] = isoDateMatch[1].split('-').map(Number)
    day = `${year}-${pad2(month)}-${pad2(date)}`
  } else if (/\btomorrow\b/.test(normalized)) day = addCalendarDays(selectedDate, 1)
  else {
    const weekdayMatch = /\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(normalized)
    if (weekdayMatch?.[2]) day = weekdayDate(selectedDate, weekdayIndex[weekdayMatch[2]] ?? 0, Boolean(weekdayMatch[1]))
  }
  const timeText = isoDateMatch ? sourceText.replace(isoDateMatch[0], '') : sourceText
  let startMinutes = 9 * 60
  let endMinutes: number | null = null
  const rangeMatch = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(timeText)
  if (rangeMatch) {
    const marker = rangeMatch[3] ?? rangeMatch[6]
    startMinutes = parseTimeParts(rangeMatch[1] ?? '9', rangeMatch[2], marker)
    endMinutes = parseTimeParts(rangeMatch[4] ?? '10', rangeMatch[5], rangeMatch[6] ?? marker)
    if (endMinutes <= startMinutes) endMinutes += 24 * 60
  } else if (/\bnoon\b/i.test(sourceText)) startMinutes = 12 * 60
  else if (/\bmidnight\b/i.test(sourceText)) startMinutes = 0
  else {
    const timeMatch = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(sourceText)
    if (timeMatch) startMinutes = parseTimeParts(timeMatch[1] ?? '9', timeMatch[2], timeMatch[3])
  }
  let duration = DEFAULT_EVENT_MINUTES
  const durationMatch = /\bfor\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|min|mins|minute|minutes)\b/i.exec(sourceText)
  if (durationMatch?.[1] && durationMatch[2]) {
    const amount = Number(durationMatch[1])
    duration = durationMatch[2].startsWith('h') ? Math.round(amount * 60) : Math.round(amount)
  }
  const isAllDay = /\ball[-\s]?day\b/i.test(sourceText)
  const localSlot = (minute: number) =>
    `${addCalendarDays(day, Math.floor(minute / 1440))}T${pad2(Math.floor(minute / 60) % 24)}:${pad2(minute % 60)}`
  const startTime = isAllDay ? startOfDateIso(day, timeZone) : isoFromDateMinutes(day, startMinutes, timeZone)
  const endTime = isAllDay ? startOfDateIso(addCalendarDays(day, 1), timeZone)
    : endMinutes === null ? new Date(Date.parse(startTime) + duration * 60_000).toISOString()
    : isoFromDateMinutes(day, endMinutes, timeZone)
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    title: cleanDraftTitle(sourceText) || sourceText || 'New event',
    startTime,
    endTime,
    elapsedMinutes: !isAllDay && endMinutes === null ? duration : undefined,
    localRange: isAllDay ? undefined : { starts: localSlot(startMinutes),
      ends: endMinutes === null ? dateTimeLocalValue(endTime, timeZone) : localSlot(endMinutes) },
    isAllDay,
    location: '',
    sourceText,
  }
}

function QuickEventForm({ draft, timeZone, onChange, onSave, busy, error }: {
  draft: QuickCreateDraft; timeZone: string; onChange: (draft: QuickCreateDraft) => void
  onSave: (draft: QuickCreateDraft) => void; busy: boolean; error: string | null
}) {
  const [starts, setStarts] = useState(() => draft.localRange?.starts ?? dateTimeLocalValue(draft.startTime, timeZone))
  const [ends, setEnds] = useState(() => draft.localRange?.ends ?? dateTimeLocalValue(draft.endTime, timeZone))
  const [firstDay, setFirstDay] = useState(() => starts.split('T')[0])
  const [lastDay, setLastDay] = useState(() => dateTimeLocalValue(new Date(Date.parse(draft.endTime) - 1).toISOString(), timeZone).split('T')[0])
  const [startOffset, setStartOffset] = useState<string | null>(null)
  const [endOffset, setEndOffset] = useState<string | null>(null)
  const [editedEnd, setEditedEnd] = useState(false)
  const minutes = !draft.isAllDay && !editedEnd ? draft.elapsedMinutes : undefined
  const schedule = draft.isAllDay
    ? resolveCalendarSchedule(firstDay, lastDay, timeZone, true)
    : minutes === undefined
      ? resolveCalendarSchedule(starts, ends, timeZone, false, { start: startOffset, end: endOffset })
      : resolveElapsedCalendarSchedule(starts, minutes, timeZone, startOffset)
  const displayedEnd = minutes === undefined ? ends : schedule.end ? dateTimeLocalValue(schedule.end, timeZone) : ''
  return <form noValidate onSubmit={event => {
    event.preventDefault()
    if (!busy && draft.title.trim() && schedule.error === null) onSave({ ...draft, startTime: schedule.start, endTime: schedule.end })
  }}>
    <label className="calendar-field calendar-field-wide"><span>Title</span><input autoFocus disabled={busy} value={draft.title} onChange={event => onChange({ ...draft, title: event.target.value })} /></label>
    <div className="calendar-schedule-fields">
      {draft.isAllDay ? <>
        <DateField ariaLabel="Starts date" value={firstDay} onValueChange={setFirstDay} disabled={busy} timeZone={timeZone} />
        <DateField ariaLabel="Last day" value={lastDay} onValueChange={setLastDay} disabled={busy} timeZone={timeZone} />
        <small className="calendar-all-day-hint">Includes the last day. {timeZone}</small>
      </> : <>
        <DateTimeField ariaLabel="Starts" value={starts} onValueChange={value => { setStarts(value); setStartOffset(null) }} disabled={busy} timeZone={timeZone} />
        <CalendarOffsetChoice label="Start time" local={starts} timeZone={timeZone} value={startOffset} disabled={busy} onChange={setStartOffset} />
        <DateTimeField ariaLabel="Ends" value={displayedEnd} onValueChange={value => {
          setEnds(value); setEndOffset(null); setEditedEnd(true)
        }} disabled={busy} timeZone={timeZone} />
        {minutes === undefined
          ? <CalendarOffsetChoice label="End time" local={ends} timeZone={timeZone} value={endOffset} disabled={busy} onChange={setEndOffset} />
          : <small className="calendar-all-day-hint">{schedule.end
            ? `${minutes} elapsed minutes · ends ${new Intl.DateTimeFormat(undefined, { timeZone, hour: '2-digit', minute: '2-digit', timeZoneName: 'longOffset' }).format(new Date(schedule.end))}`
            : `${minutes} elapsed minutes`}</small>}
      </>}
    </div>
    {schedule.error && <p className="calendar-form-error" role="status">{schedule.error}</p>}
    <label className="calendar-check-row"><input type="checkbox" disabled={busy} checked={draft.isAllDay} onChange={event => {
      const isAllDay = event.target.checked
      if (isAllDay) {
        const inclusiveEnd = schedule.end ? dateTimeLocalValue(new Date(Date.parse(schedule.end) - 1).toISOString(), timeZone)
          : displayedEnd || starts
        setFirstDay(starts.split('T')[0])
        setLastDay(inclusiveEnd.split('T')[0])
      }
      onChange({ ...draft, isAllDay })
    }} /><span>All day</span></label>
    <label className="calendar-field calendar-field-wide"><span>Location</span><input disabled={busy} value={draft.location} onChange={event => onChange({ ...draft, location: event.target.value })} placeholder="Add a room or call link" /></label>
    {error && <p className="calendar-form-error" role="alert">{error}</p>}
    <div className="calendar-dialog-actions"><Dialog.Close type="button" className="calendar-secondary-button" disabled={busy}>Cancel</Dialog.Close><button type="submit" aria-label="Save event" aria-busy={busy} className="calendar-primary-button calendar-save-button" disabled={busy || !draft.title.trim() || Boolean(schedule.error)}>
      <span className={busy ? 'calendar-save-label is-busy' : 'calendar-save-label'}><Check size={15} /> Save event</span>
      {busy && <LoaderCircle className="calendar-save-spinner" size={16} aria-hidden="true" />}
    </button></div>
  </form>
}

function QuickEventDialog({ draft, timeZone, onChange, onClose, onSave, busy, error, returnFocus }: {
  draft: QuickCreateDraft | null; timeZone: string; onChange: (draft: QuickCreateDraft) => void
  onClose: () => void; onSave: (draft: QuickCreateDraft) => void; busy: boolean; error: string | null
  returnFocus: HTMLElement | null
}) {
  const contentRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (busy) contentRef.current?.focus() }, [busy])
  return <Dialog.Root open={draft !== null} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="synapse-dialog-overlay" />
      <Dialog.Content ref={contentRef} className="calendar-dialog" aria-describedby="calendar-quick-create-description"
        onCloseAutoFocus={event => { event.preventDefault(); if (returnFocus?.isConnected) returnFocus.focus() }}>
        {draft ? <>
          <div className="calendar-dialog-heading"><div><Dialog.Title>New event</Dialog.Title><Dialog.Description id="calendar-quick-create-description">Review the schedule before saving.</Dialog.Description></div><Dialog.Close type="button" disabled={busy} className="calendar-icon-button" aria-label="Close event editor"><X size={17} /></Dialog.Close></div>
          <QuickEventForm key={draft.id} draft={draft} timeZone={timeZone} onChange={onChange} onSave={onSave} busy={busy} error={error} />
        </> : null}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export default function CalendarView() {
  const calendarRef = useRef<CalendarRef>(null)
  const navigateWorkspace = useNavigate()
  const location = useLocation()
  const requestedBlock = isDesktop() ? null : new URLSearchParams(location.search).get('block')
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useWorkspaceStore((state) => state.vaults.find((vault) => vault.id === state.activeVaultId))
  const events = useCalendarStore((state) => state.events)
  const timeBlocks = useCalendarStore((state) => state.timeBlocks)
  const isLoading = useCalendarStore((state) => state.isLoading)
  const storeError = useCalendarStore((state) => state.error)
  const selectedDate = useCalendarStore((state) => state.selectedDate)
  const setSelectedDate = useCalendarStore((state) => state.setSelectedDate)
  const activeView = useCalendarStore((state) => state.activeView)
  const setActiveView = useCalendarStore((state) => state.setActiveView)
  const use24Hour = useCalendarStore((state) => state.use24Hour)
  const setUse24Hour = useCalendarStore((state) => state.setUse24Hour)
  const displayTimezone = useCalendarStore((state) => state.displayTimezone)
  const setDisplayTimezone = useCalendarStore((state) => state.setDisplayTimezone)
  const activeEventId = useCalendarStore((state) => state.activeEventId)
  const setActiveEventId = useCalendarStore((state) => state.setActiveEventId)
  const createEvent = useCalendarStore((state) => state.createEvent)
  const updateEvent = useCalendarStore((state) => state.updateEvent)
  const loadEventsForRange = useCalendarStore((state) => state.loadEventsForRange)
  const loadTimeBlocksForRange = useCalendarStore((state) => state.loadTimeBlocksForRange)
  const toggleTimeBlockCompleted = useCalendarStore((state) => state.toggleTimeBlockCompleted)
  const setReviewedTimeBlockCompletion = useCalendarStore((state) => state.setReviewedTimeBlockCompletion)
  const [quickInput, setQuickInput] = useState('')
  const [quickDraft, setQuickDraft] = useState<QuickCreateDraft | null>(null)
  const [blockEditor, setBlockEditor] = useState<{
    vault: string; values: TimeBlockForm; origin: HTMLElement | null; block?: TimeBlock; routeKey?: string
  } | null>(null)
  const currentBlockEditor = blockEditor?.routeKey && blockEditor.routeKey !== location.key ? null : blockEditor
  const linkedBlockRead = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    setBlockEditor(editor => editor?.routeKey && editor.routeKey !== location.key ? null : editor)
  }, [location.key])
  const timeBlockTrigger = useRef<HTMLButtonElement>(null)
  const [isCreatingEvent, setIsCreatingEvent] = useState(false)
  const createGuard = useRef(false)
  const [createOrigin, setCreateOrigin] = useState<HTMLElement | null>(null)
  const [pendingRecurringChange, setPendingRecurringChange] = useState<PendingRecurringChange | null>(null)
  const recurringSave = useRef(false)
  const [savingRecurrence, setSavingRecurrence] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showEvents, setShowEvents] = useState(true)
  const [showTimeBlocks, setShowTimeBlocks] = useState(true)
  const [showSectograph, setShowSectograph] = useState(true)
  const [compactSectographOpen, setCompactSectographOpen] = useState(false)
  const { ref: mainRef, width: mainWidth } = useElementWidth()
  const scheduleGrid = useCallback((grid: HTMLDivElement | null) =>
    grid ? keepCalendarScrollAccessible(grid) : undefined, [])
  const stopHeaderText = useRef<(() => void) | null>(null)
  useEffect(() => () => stopHeaderText.current?.(), [])
  const sectographButtonRef = useRef<HTMLButtonElement>(null)
  const inspectorCloseRef = useRef<HTMLButtonElement>(null)
  const sectographEventFocus = useRef<string | null>(null)
  const overlayInspector = Boolean(activeEventId) && mainWidth < 720
  const canShowInlineSectograph = mainWidth - (activeEventId && !overlayInspector ? 370 : 0) >= 760
  const inlineSectograph = activeView === 'day' && showSectograph && canShowInlineSectograph && !compactSectographOpen
  const [timeZoneDraft, setTimeZoneDraft] = useState(displayTimezone)
  const [calendarTitle, setCalendarTitle] = useState('')
  const [visibleRange, setVisibleRange] = useState(() => visibleRangeForView(selectedDate, activeView, displayTimezone))

  const markerVault = !isDesktop() && activeVault?.vault_type === 'cloud' ? activeVaultId : null
  const markerScope = JSON.stringify([markerVault, visibleRange.startDay, visibleRange.endDay, displayTimezone])
  const [sourceState, setSourceState] = useState<{ scope: string; result: ChronoMarkers | null } | null>(null)
  const [sourceRetry, setSourceRetry] = useState(0)
  const sourceNavigation = useRef<AbortController | null>(null)
  const scopeResult = sourceState?.scope === markerScope ? sourceState : null
  const markers = scopeResult?.result?.markers ?? NO_MARKERS
  const markersById = useMemo(() => new Map(markers.map(marker => [markerKey(marker), marker])), [markers])
  const dayMarkers = useMemo(() => markers.filter(marker => marker.day === selectedDate), [markers, selectedDate])

  useLayoutEffect(() => () => sourceNavigation.current?.abort(), [markerScope, activeView])

  useEffect(() => {
    if (!markerVault) return
    const controller = new AbortController()
    const guard = browserSessionGuard()
    const settle = (result: ChronoMarkers | null) => {
      try {
        controller.signal.throwIfAborted()
        guard()
        setSourceState({ scope: markerScope, result })
      } catch { /* The range or session retired. */ }
    }
    void loadChronoMarkers(markerVault, visibleRange.startDay, visibleRange.endDay, displayTimezone, controller.signal)
      .then(settle, () => settle(null))
    return () => controller.abort()
  }, [markerVault, markerScope, visibleRange.startDay, visibleRange.endDay, displayTimezone, sourceRetry])

  const openMarker = useCallback(async (marker: ChronoMarker) => {
    if (!markerVault) return
    sourceNavigation.current?.abort()
    const controller = new AbortController()
    sourceNavigation.current = controller
    const guard = browserSessionGuard()
    setActionError(null)
    try {
      const current = await loadChronoMarkers(markerVault, marker.day, marker.day, displayTimezone, controller.signal)
      controller.signal.throwIfAborted()
      guard()
      if (useWorkspaceStore.getState().activeVaultId !== markerVault) return
      if (!current.markers.some(item => markerKey(item) === markerKey(marker))) {
        setActionError('This linked date changed or is unavailable. The schedule is refreshing.')
        setSourceState(null)
        setSourceRetry(value => value + 1)
        return
      }
      invalidateBrowserEntities()
      if (marker.kind === 'quest') await useQuestStore.getState().loadQuests(markerVault)
      else {
        const workspace = useWorkspaceStore.getState()
        await Promise.all([workspace.loadPages(markerVault), workspace.loadBlocks()])
      }
      controller.signal.throwIfAborted()
      guard()
      const workspace = useWorkspaceStore.getState()
      if (workspace.activeVaultId !== markerVault) return
      const quests = useQuestStore.getState()
      const sources = marker.kind === 'quest' ? quests.quests : workspace.pages
      if (!sources.some(item => item.vault_id === markerVault && item.id === marker.source_id && !item.is_deleted)) {
        throw new Error('The linked source is no longer available.')
      }
      setCompactSectographOpen(false)
      if (marker.kind === 'quest') {
        quests.setActiveQuestId(marker.source_id)
        navigateWorkspace(`/workspace/${markerVault}/quests?scope=all`)
      } else {
        navigateWorkspace(`/workspace/${markerVault}/page/${marker.source_id}`)
      }
    } catch {
      if (!controller.signal.aborted) {
        try {
          guard()
          setActionError('The linked source could not be opened. Try again.')
        } catch { /* The session retired. */ }
      }
    }
  }, [displayTimezone, markerVault, navigateWorkspace])

  const projection = useMemo(() => {
    const errors: Array<{ id: string; title: string; message: string }> = []
    const visible = expandCalendarEvents(events, visibleRange.start, visibleRange.end, (event, error) => {
      errors.push({ id: event.id, title: event.title, message: error instanceof Error ? error.message : 'The schedule could not be displayed.' })
    }, { startDay: visibleRange.startDay, endDay: visibleRange.endDay })
    return { visible, errors }
  }, [events, visibleRange.end, visibleRange.endDay, visibleRange.start, visibleRange.startDay])
  const visibleEvents = projection.visible
  const visibleByKey = useMemo(() => new Map(visibleEvents.map((item) => [item.key, item])), [visibleEvents])
  const dayEvents = useMemo(() => visibleEvents.map(item => item.renderEvent)
    .filter(event => eventAppearsOnDay(event, selectedDate, displayTimezone)), [displayTimezone, selectedDate, visibleEvents])
  const calendarEvents = useMemo<EventInput[]>(() => {
    const inputs: EventInput[] = showEvents ? visibleEvents.map(eventInput) : []
    for (const marker of markers) {
      const instant = marker.kind === 'quest' ? marker.instant : null
      inputs.push({ id: markerKey(marker), title: marker.title, start: instant ?? marker.day,
        allDay: instant === null, editable: false, interactive: false, classNames: ['calendar-source-marker'] })
    }
    if (!showTimeBlocks) return inputs
    return inputs.concat(timeBlocks.map((block) => ({
      id: `time-block:${block.id}`, title: block.title, start: block.start_time, end: block.end_time, editable: false, interactive: isDesktop() ? undefined : false,
      backgroundColor: block.color ?? 'var(--color-success)', borderColor: block.color ?? 'var(--color-success)', textColor: 'var(--text-primary)',
      classNames: ['synapse-time-block', block.is_completed ? 'is-completed' : ''], extendedProps: { kind: 'time-block', sourceId: block.id },
    })))
  }, [markers, showEvents, showTimeBlocks, timeBlocks, visibleEvents])
  const timeZones = useMemo(() => supportedTimeZones(), [])
  const selectSectographEvent = (eventId: string, startTime: string) => {
    const occurrence = visibleEvents.find(item => item.event.id === eventId && item.startTime === startTime)
    if (!occurrence) return
    sectographEventFocus.current = eventId
    setActiveEventId(eventId, occurrence.occurrenceStart)
    setCompactSectographOpen(false)
    if (!compactSectographOpen) window.requestAnimationFrame(focusSectographEvent)
  }

  const focusSectographEvent = () => {
    const eventId = sectographEventFocus.current
    sectographEventFocus.current = null
    if (!eventId || eventId !== useCalendarStore.getState().activeEventId || !inspectorCloseRef.current) return false
    inspectorCloseRef.current.focus()
    return true
  }

  useEffect(() => {
    const api = calendarRef.current?.getApi()
    if (!api) return
    const targetView = VIEW_CONFIG.find((view) => view.value === activeView)?.fullCalendarView ?? 'timeGridDay'
    if (api.view.type !== targetView) api.changeView(targetView, selectedDate)
    else api.gotoDate(selectedDate)
  }, [activeView, displayTimezone, selectedDate])

  useEffect(() => {
    if (!activeVaultId || activeVault?.vault_type === 'local') return
    void Promise.all([loadEventsForRange(activeVaultId, visibleRange.start, visibleRange.end), loadTimeBlocksForRange(activeVaultId, visibleRange.start, visibleRange.end)]).catch(() => undefined)
  }, [activeVault?.vault_type, activeVaultId, loadEventsForRange, loadTimeBlocksForRange, visibleRange.end, visibleRange.start])

  useEffect(() => {
    if (!activeVaultId) return
    const refresh = (event: Event) => {
      if (event instanceof CustomEvent && event.detail === activeVaultId) {
        void loadTimeBlocksForRange(activeVaultId, visibleRange.start, visibleRange.end).catch(() => undefined)
      }
    }
    window.addEventListener(TIME_BLOCKS_SAVED, refresh)
    return () => window.removeEventListener(TIME_BLOCKS_SAVED, refresh)
  }, [activeVaultId, loadTimeBlocksForRange, visibleRange.start, visibleRange.end])

  useEffect(() => {
    if (!requestedBlock || !activeVaultId || activeVault?.vault_type !== 'cloud') return
    const guard = browserSessionGuard()
    const request = new AbortController()
    linkedBlockRead.current = request
    const current = () => {
      guard()
      return !request.signal.aborted && useWorkspaceStore.getState().activeVaultId === activeVaultId
    }
    const open = async () => {
      const version = browserSearchVersion()
      if (version === null) throw new Error('A workspace change is in progress.')
      const calendar = useCalendarStore.getState()
      const range = visibleRangeForView(calendar.selectedDate, calendar.activeView, calendar.displayTimezone)
      invalidateBrowserEntities()
      await loadTimeBlocksForRange(activeVaultId, range.start, range.end)
      if (!current()) return
      const block = useCalendarStore.getState().timeBlocks.find(item =>
        item.vault_id === activeVaultId && item.id === requestedBlock && !item.is_deleted)
      const proof = await searchVault({ vaultId: activeVaultId, query: '', entityTypes: ['time_block'],
        targetId: requestedBlock, limit: 1 }, request.signal)
      if (!current()) return
      const [match] = proof.results
      if (!block || browserSearchVersion() !== version || match?.vault_id !== activeVaultId ||
        match.entity_type !== 'time_block' || match.entity_id !== block.id || match.revision !== block.hlc_timestamp) {
        throw new Error('Time block unavailable.')
      }
      const timezone = useCalendarStore.getState().displayTimezone
      const day = dateKeyAt(block.start_time, timezone)
      setActionError(null)
      setActiveEventId(null)
      setSelectedDate(day)
      setShowTimeBlocks(true)
      setBlockEditor({ vault: activeVaultId, values: openTimeBlockForm(timezone, block.start_time, block.end_time, block),
        origin: timeBlockTrigger.current, block, routeKey: location.key })
    }
    void open().catch(() => {
      try { if (current()) setActionError('This time block changed or is unavailable. Reopen it from Search.') }
      catch { /* Retired session. */ }
    })
    return () => {
      request.abort()
      if (linkedBlockRead.current === request) linkedBlockRead.current = null
    }
  }, [activeVault?.vault_type, activeVaultId, loadTimeBlocksForRange, location.key, requestedBlock, setActiveEventId, setSelectedDate])

  const openTimeBlock = (block?: TimeBlock, origin?: HTMLElement) => {
    if (!activeVaultId || activeVault?.vault_type !== 'cloud' || isDesktop()) return
    linkedBlockRead.current?.abort()
    const start = isoFromDateMinutes(selectedDate, 9 * 60, displayTimezone)
    const end = isoFromDateMinutes(selectedDate, 10 * 60, displayTimezone)
    setCompactSectographOpen(false)
    setBlockEditor({ vault: activeVaultId, values: openTimeBlockForm(displayTimezone, start, end, block),
      origin: origin ?? timeBlockTrigger.current, block })
  }

  const selectTimeBlock = (id: string, origin?: HTMLElement) => {
    const block = timeBlocks.find(item => item.id === id && item.vault_id === activeVaultId)
    if (block) openTimeBlock(block, origin)
  }

  const handleDatesSet = useCallback((info: DatesSetInfo) => {
    setCalendarTitle(info.view.title)
    setVisibleRange({ start: info.start.toISOString(), end: new Date(info.end.getTime() - 1).toISOString(), startDay: dateKeyAt(info.start, displayTimezone), endDay: dateKeyAt(new Date(info.end.getTime() - 1), displayTimezone) })
  }, [displayTimezone])

  const beginCreate = useCallback((startTime?: string, endTime?: string, isAllDay = false, origin?: HTMLElement) => {
    setCreateOrigin(origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null))
    const start = startTime ?? isoFromDateMinutes(selectedDate, 9 * 60, displayTimezone)
    setActionError(null)
    setQuickDraft({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), title: '', startTime: start, endTime: endTime ?? new Date(Date.parse(start) + DEFAULT_EVENT_MINUTES * 60_000).toISOString(), isAllDay, location: '', sourceText: '' })
  }, [displayTimezone, selectedDate])

  const saveQuickDraft = async (reviewed: QuickCreateDraft) => {
    if (!quickDraft || !activeVaultId || createGuard.current || quickDraft.id !== reviewed.id) return
    createGuard.current = true
    setIsCreatingEvent(true)
    try {
      setActionError(null)
      const created = await createEvent(activeVaultId, { id: reviewed.id, created_at: reviewed.createdAt, title: reviewed.title.trim(), start_time: reviewed.startTime, end_time: reviewed.endTime, is_all_day: reviewed.isAllDay, location: reviewed.location.trim() || null, description: reviewed.sourceText ? `Quick create: ${reviewed.sourceText}` : null, timezone: displayTimezone })
      setQuickDraft(null)
      setActiveEventId(created.id)
    } catch (error) { setActionError(error instanceof Error ? error.message : 'The event could not be saved.') }
    finally { createGuard.current = false; setIsCreatingEvent(false) }
  }

  const handleQuickSubmit = (origin?: HTMLElement) => {
    if (!quickInput.trim()) beginCreate(undefined, undefined, false, origin)
    else {
      try {
        const draft = draftFromNaturalLanguage(quickInput, selectedDate, displayTimezone)
        setCreateOrigin(origin ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null))
        setQuickDraft(draft); setQuickInput(''); setActionError(null)
      }
      catch { setActionError('The date in this event could not be read. Correct it or use New event.'); }
    }
  }

  const handleSelect = (info: DateSelectInfo) => {
    beginCreate(info.allDay ? startOfDateIso(info.startStr.slice(0, 10), displayTimezone) : info.start.toISOString(), info.allDay ? startOfDateIso(info.endStr.slice(0, 10), displayTimezone) : info.end.toISOString(), info.allDay)
    info.view.calendar.unselect()
  }

  const handleEventClick = (info: EventClickInfo) => {
    const marker = markersById.get(info.event.id)
    if (marker) { void openMarker(marker); return }
    const meta = parseEventMeta(info.event)
    if (!meta) return
    if (meta.kind === 'time-block') {
      if (!isDesktop()) selectTimeBlock(meta.sourceId, info.el)
      else void toggleTimeBlockCompleted(meta.sourceId).catch((error: unknown) => setActionError(error instanceof Error ? error.message : 'The time block could not be updated.'))
    } else setActiveEventId(meta.sourceId, meta.occurrenceStart)
  }

  const renderCalendarEvent = (info: EventDisplayInfo) => {
    const marker = markersById.get(info.event.id)
    if (marker) return <button type="button" className="calendar-event-content calendar-event-button"
      data-compact-point={info.view.type.startsWith('timeGrid') && !info.event.allDay ? true : undefined}
      aria-label={`Open ${marker.title}, ${markerType(marker)}`}
      onClick={event => { event.stopPropagation(); void openMarker(marker) }}>
      <span className="calendar-event-title">{marker.title}</span>
      <span className="calendar-event-time">{info.timeText || markerType(marker)}</span>
    </button>
    const content = <>
      {info.timeText ? <span className="calendar-event-time">{info.timeText}</span> : null}
      <span className="calendar-event-title">{info.event.title}</span>
    </>
    const meta = parseEventMeta(info.event)
    if (!isDesktop() && meta?.kind === 'time-block') return <button type="button"
      className="calendar-event-content calendar-event-button" aria-label={`Edit time block ${info.event.title}`}
      onClick={event => { event.stopPropagation(); selectTimeBlock(meta.sourceId, event.currentTarget) }}>{content}</button>
    return info.view.type.startsWith('list')
      ? <button type="button" className="calendar-event-content calendar-event-button">{content}</button>
      : <div className="calendar-event-content">{content}</div>
  }

  const stageEventMutation = (event: EventApi, revert: () => void) => {
    const meta = parseEventMeta(event)
    const item = meta?.visibleKey ? visibleByKey.get(meta.visibleKey) : null
    if (!meta || meta.kind !== 'event' || !item) { revert(); return }
    const dates = eventStartAndEnd(event, item.event.timezone)
    if (!dates) { revert(); return }
    const nextEvent = { ...item.event, start_time: dates.start, end_time: dates.end, is_all_day: event.allDay }
    const exception = isDesktop() ? null : exceptionFor(item.event)
    if (item.isOccurrence || exception) {
      if (pendingRecurringChange || recurringSave.current) { revert(); return }
      const slot = exception?.occurrenceStart ?? item.occurrenceStart
      const root = exception ? events.find(row => row.id === exception.rootId) : item.event
      const originalStart = root?.is_all_day ? dateKeyAt(slot, root.timezone) : dateTimeLocalValue(slot, displayTimezone).replace('T', ' ')
      const reviewWindow = nextEvent.is_all_day ? allDayEventDates(nextEvent) : dates
      setPendingRecurringChange({
        nextEvent, slot, originalStart, starts: reviewWindow.start, ends: reviewWindow.end, singleOccurrence: Boolean(exception),
        exceptions: recurrenceExceptionIdentity(item.event, useCalendarStore.getState().events), revert,
      })
      return
    }
    void updateEvent(nextEvent).catch((error: unknown) => { revert(); setActionError(error instanceof Error ? error.message : 'The event could not be moved.') })
  }

  const applyRecurringChange = async (mode: CalendarRecurrenceEditMode) => {
    if (!pendingRecurringChange || recurringSave.current) return
    recurringSave.current = true
    setSavingRecurrence(true)
    try {
      setActionError(null)
      await updateEvent(pendingRecurringChange.nextEvent, pendingRecurringChange.singleOccurrence ? 'this' : mode,
        pendingRecurringChange.slot, pendingRecurringChange.exceptions, {
          start_time: pendingRecurringChange.starts,
          end_time: pendingRecurringChange.ends,
        })
      setPendingRecurringChange(null)
    } catch (error) {
      pendingRecurringChange.revert()
      setPendingRecurringChange(null)
      setActionError(error instanceof Error ? error.message : 'The recurring event could not be updated.')
    } finally {
      recurringSave.current = false
      setSavingRecurrence(false)
    }
  }

  const navigate = (direction: 'previous' | 'next' | 'today') => {
    const api = calendarRef.current?.getApi()
    if (!api) return
    if (direction === 'previous') api.prev(); else if (direction === 'next') api.next(); else api.today()
    setSelectedDate(dateKeyAt(api.getDate(), displayTimezone))
  }

  const selectView = (view: CalendarViewMode) => {
    setActiveView(view)
    const target = VIEW_CONFIG.find((item) => item.value === view)?.fullCalendarView
    if (target) calendarRef.current?.getApi().changeView(target, selectedDate)
  }

  const commitTimeZone = () => {
    const next = timeZones.includes(timeZoneDraft) || timeZoneDraft === 'UTC' ? timeZoneDraft : systemTimeZone()
    setTimeZoneDraft(next); setDisplayTimezone(next)
  }

  if (activeVault?.vault_type === 'local') return <AirGapBlocker feature="Calendar" />

  const completionBlock = currentBlockEditor?.block
  return <div className="calendar-workspace">
    <header className="calendar-toolbar" data-time-block-authoring={!isDesktop() || undefined}>
      <div className="calendar-navigation">
        <button className="calendar-icon-button" onClick={() => navigate('previous')} aria-label="Previous period" title="Previous period"><ChevronLeft size={18} /></button>
        <button className="calendar-today-button" onClick={() => navigate('today')}>Today</button>
        <button className="calendar-icon-button" onClick={() => navigate('next')} aria-label="Next period" title="Next period"><ChevronRight size={18} /></button>
        <div className="calendar-title-block"><CalendarDays size={18} aria-hidden="true" /><h1>{calendarTitle || selectedDate}</h1></div>
      </div>
      <div className="calendar-view-switcher" role="tablist" aria-label="Calendar view">{VIEW_CONFIG.map((view) => <button key={view.value} role="tab" aria-selected={activeView === view.value} data-active={activeView === view.value || undefined} onClick={() => selectView(view.value)}>{view.label}</button>)}</div>
      <div className="calendar-toolbar-actions">
        <label className="calendar-timezone-control" title="Display timezone"><Globe2 size={15} aria-hidden="true" /><input list="calendar-timezones" value={timeZoneDraft} onChange={(event) => setTimeZoneDraft(event.target.value)} onBlur={commitTimeZone} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} aria-label="Display timezone" /><datalist id="calendar-timezones">{timeZones.map((timeZone) => <option key={timeZone} value={timeZone} />)}</datalist></label>
        <button className="calendar-primary-button" onClick={event => beginCreate(undefined, undefined, false, event.currentTarget)}><Plus size={16} /> New event</button>
        {!isDesktop() && activeVault?.vault_type === 'cloud' && <button ref={timeBlockTrigger} className="calendar-secondary-button calendar-time-block-trigger"
          onClick={event => openTimeBlock(undefined, event.currentTarget)}><Clock3 size={16} aria-hidden="true" /> New time block</button>}
      </div>
    </header>
    <div className="calendar-capture-row"><Clock3 size={16} aria-hidden="true" /><input value={quickInput} onChange={(event) => setQuickInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); handleQuickSubmit(event.currentTarget) } }} placeholder="Quick add: Design review tomorrow at 3pm for 45 min" aria-label="Quick add event" /><button onClick={event => handleQuickSubmit(event.currentTarget)}>Review</button><span className="calendar-capture-hint">Natural-language dates stay reviewable before saving.</span></div>
    <div className="calendar-filter-row">
      <button data-active={showEvents || undefined} onClick={() => setShowEvents((value) => !value)}>{showEvents ? <Eye size={14} /> : <EyeOff size={14} />} Events</button>
      <button data-active={showTimeBlocks || undefined} onClick={() => setShowTimeBlocks((value) => !value)}>{showTimeBlocks ? <Eye size={14} /> : <EyeOff size={14} />} Time blocks</button>
      {activeView === 'day' ? <button ref={sectographButtonRef} data-active={inlineSectograph || compactSectographOpen || undefined} aria-pressed={inlineSectograph || compactSectographOpen} aria-haspopup={!canShowInlineSectograph ? 'dialog' : undefined} onClick={() => canShowInlineSectograph ? setShowSectograph(value => !value) : setCompactSectographOpen(true)}><RefreshCw size={14} /> Sectograph</button> : null}
      <button onClick={() => setUse24Hour(!use24Hour)}>{use24Hour ? '24-hour time' : '12-hour time'}</button>
      {markerVault && scopeResult?.result?.partial ? <span role="status">{visibleRange.startDay === visibleRange.endDay
        ? 'This day shows up to 300 linked dates of each type.'
        : 'Some linked dates are hidden. Choose a shorter range.'}</span> : null}
      {markerVault && scopeResult && !scopeResult.result ? <button onClick={() => { setSourceState(null); setSourceRetry(value => value + 1) }}>Retry linked dates</button> : null}
      {isLoading || (markerVault && !scopeResult) ? <span className="calendar-loading" role="status"><RefreshCw size={13} /> Updating schedule</span> : null}
    </div>
    {storeError || actionError ? <div className="calendar-error" role="alert">{actionError ?? storeError}</div> : null}
    {projection.errors.map(error => <div key={error.id} className="calendar-error" role="alert">
      <span>{error.title}: {error.message}</span>{' '}
      <button className="calendar-secondary-button" onClick={() => setActiveEventId(error.id)} aria-label={`Review repeat schedule for ${error.title}`}>Review event</button>
    </div>)}
    <div ref={mainRef} className="calendar-main" data-inspector={activeEventId ? 'open' : 'closed'} data-inspector-layout={overlayInspector ? 'overlay' : 'inline'}>
      <section className="calendar-grid-region" data-sectograph={inlineSectograph ? 'open' : 'closed'} inert={overlayInspector || undefined} aria-label="Calendar schedule">
        <div ref={scheduleGrid} className="calendar-grid-shell">
          <FullCalendar ref={calendarRef} plugins={[themePlugin, interactionPlugin, timeGridPlugin, dayGridPlugin, listPlugin]} initialView={VIEW_CONFIG.find((view) => view.value === activeView)?.fullCalendarView ?? 'timeGridDay'} initialDate={selectedDate} headerToolbar={false} height="100%" expandRows firstDay={1} timeZone={displayTimezone} events={calendarEvents} defaultTimedEventDuration="00:00:01" editable selectable selectMirror selectMinDistance={6} nowIndicator allDaySlot dayMaxEvents={4} eventMinHeight={22} eventOverlap slotEventOverlap={false} slotDuration="00:15:00" snapDuration="00:15:00" scrollTime="08:00:00" datesSet={handleDatesSet}
            dayHeaderContent={info => <span>{info.text}</span>}
            viewDidMount={info => { stopHeaderText.current?.(); stopHeaderText.current = keepCalendarHeaderText(info.el) }}
            viewWillUnmount={() => { stopHeaderText.current?.(); stopHeaderText.current = null }}
            slotLaneClass="calendar-timeslot" columnEventClass="calendar-timed-event"
            eventAfterClass={info => info.isEndResizable && !info.event.allDay && info.view.type.startsWith('timeGrid') ? 'calendar-event-resize-end' : ''}
            select={handleSelect} eventClick={handleEventClick} eventDrop={(info: EventDropInfo) => stageEventMutation(info.event, info.revert)} eventResize={(info: EventResizeDoneInfo) => stageEventMutation(info.event, info.revert)} eventAllow={(_dropInfo, event) => event !== null && parseEventMeta(event)?.kind === 'event'} eventDidMount={(info: MountInfo<EventDisplayInfo>) => { if (info.view.type.startsWith('list')) { info.el.setAttribute('role', 'listitem'); info.el.setAttribute('tabindex', '-1') } }} eventContent={renderCalendarEvent} noEventsContent="Nothing scheduled in this range" />
        </div>
        {inlineSectograph ? <aside className="calendar-sectograph-panel" aria-label="Sectograph day companion"><div className="calendar-panel-heading"><div><span>Day rhythm</span><strong>{selectedDate === todayDateKey(displayTimezone) ? 'Today' : selectedDate}</strong></div><button className="calendar-icon-button" onClick={() => setShowSectograph(false)} aria-label="Hide Sectograph"><X size={16} /></button></div><Sectograph events={dayEvents} timeBlocks={timeBlocks} selectedDate={selectedDate} displayTimezone={displayTimezone} use24Hour={use24Hour} onClockFormatChange={setUse24Hour} onReturnToToday={() => navigate('today')} onEventClick={selectSectographEvent} markers={dayMarkers} onMarkerClick={openMarker} onTimeBlockClick={isDesktop() ? undefined : selectTimeBlock} /></aside> : null}
      </section>
      {activeEventId ? <div className="calendar-inspector"><EventDetailPanel closeButtonRef={inspectorCloseRef} /></div> : null}
    </div>
    <Dialog.Root open={compactSectographOpen} onOpenChange={setCompactSectographOpen}><Dialog.Portal><Dialog.Overlay className="synapse-dialog-overlay" /><Dialog.Content className="calendar-dialog calendar-sectograph-dialog" aria-describedby={undefined} onCloseAutoFocus={event => {
      event.preventDefault()
      if (!focusSectographEvent()) sectographButtonRef.current?.focus()
    }}><div className="calendar-dialog-heading"><Dialog.Title>Day rhythm</Dialog.Title><Dialog.Close className="calendar-icon-button" aria-label="Close Sectograph"><X size={18} /></Dialog.Close></div><Sectograph events={dayEvents} timeBlocks={timeBlocks} selectedDate={selectedDate} displayTimezone={displayTimezone} use24Hour={use24Hour} onClockFormatChange={setUse24Hour} onReturnToToday={() => navigate('today')} onEventClick={selectSectographEvent} markers={dayMarkers} onMarkerClick={openMarker} onTimeBlockClick={isDesktop() ? undefined : selectTimeBlock} /></Dialog.Content></Dialog.Portal></Dialog.Root>
    {currentBlockEditor && currentBlockEditor.vault === activeVaultId && <TimeBlockWorkbench key={currentBlockEditor.values.id}
      vaultId={currentBlockEditor.vault} initial={currentBlockEditor.values} trigger={currentBlockEditor.origin?.isConnected ? currentBlockEditor.origin : timeBlockTrigger.current}
      onClose={() => setBlockEditor(null)} completion={completionBlock ? {
        done: completionBlock.is_completed,
        toggle: () => setReviewedTimeBlockCompletion(completionBlock, !completionBlock.is_completed),
      } : undefined} />}
    <QuickEventDialog draft={quickDraft} timeZone={displayTimezone} onChange={setQuickDraft} onClose={() => setQuickDraft(null)} onSave={reviewed => void saveQuickDraft(reviewed)} busy={isCreatingEvent} error={actionError} returnFocus={createOrigin} />
    <Dialog.Root open={pendingRecurringChange !== null} onOpenChange={open => {
      if (!open && pendingRecurringChange && !recurringSave.current) {
        pendingRecurringChange.revert()
        setPendingRecurringChange(null)
      }
    }}>
      {pendingRecurringChange && <Dialog.Portal>
        <Dialog.Overlay className="synapse-dialog-overlay" />
        <Dialog.Content className="calendar-dialog calendar-recurrence-dialog" aria-busy={savingRecurrence}
          aria-describedby="calendar-recurrence-description" onOpenAutoFocus={event => {
            event.preventDefault()
            const dialog = event.currentTarget
            if (dialog instanceof HTMLElement) dialog.querySelector<HTMLButtonElement>('[data-recurrence-cancel]')?.focus()
          }}>
          <Dialog.Title>Update recurring event</Dialog.Title>
          <Dialog.Description id="calendar-recurrence-description">{pendingRecurringChange.singleOccurrence
            ? 'Review the new time for this occurrence.' : 'Choose which occurrences should use this new time.'}</Dialog.Description>
          <dl className="calendar-recurrence-summary">
            <div><dt>Event</dt><dd>{pendingRecurringChange.nextEvent.title}</dd></div>
            <div><dt>Original occurrence</dt><dd>{pendingRecurringChange.originalStart}</dd></div>
            <div><dt>Starts</dt><dd>{pendingRecurringChange.nextEvent.is_all_day ? pendingRecurringChange.starts
              : dateTimeLocalValue(pendingRecurringChange.starts, displayTimezone).replace('T', ' ')}</dd></div>
            <div><dt>{pendingRecurringChange.nextEvent.is_all_day ? 'Ends (exclusive)' : 'Ends'}</dt>
              <dd>{pendingRecurringChange.nextEvent.is_all_day ? pendingRecurringChange.ends
                : dateTimeLocalValue(pendingRecurringChange.ends, displayTimezone).replace('T', ' ')}</dd></div>
            <div><dt>{pendingRecurringChange.nextEvent.is_all_day ? 'Event timezone' : 'Display timezone'}</dt>
              <dd>{pendingRecurringChange.nextEvent.is_all_day ? pendingRecurringChange.nextEvent.timezone : displayTimezone}</dd></div>
          </dl>
          <div className="calendar-recurrence-options">
            <button disabled={savingRecurrence} onClick={() => void applyRecurringChange('this')}><strong>This event</strong><span>Change only the selected occurrence.</span></button>
            {!pendingRecurringChange.singleOccurrence && <>
              <button disabled={savingRecurrence} onClick={() => void applyRecurringChange('this_and_future')}><strong>This and future</strong><span>Keep earlier occurrences unchanged.</span></button>
              <button disabled={savingRecurrence} onClick={() => void applyRecurringChange('all')}><strong>All events</strong><span>Shift the complete recurring series.</span></button>
            </>}
          </div>
          <div className="calendar-dialog-actions"><Dialog.Close data-recurrence-cancel disabled={savingRecurrence} className="calendar-secondary-button">Cancel</Dialog.Close></div>
        </Dialog.Content>
      </Dialog.Portal>}
    </Dialog.Root>
  </div>
}
