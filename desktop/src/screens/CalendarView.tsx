import { useEffect, useMemo, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react'
import AirGapBlocker from '../components/AirGapBlocker'
import EventDetailPanel from '../components/EventDetailPanel'
import Sectograph from '../components/Sectograph'
import { useCalendarStore, type CalendarRecurrenceEditMode, type CalendarViewMode } from '../store/calendarStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CalendarEvent, TimeBlock } from '../types/workspace'

type VisibleEvent = {
  kind: 'event'
  key: string
  event: CalendarEvent
  renderEvent: CalendarEvent
  startTime: string
  endTime: string
  occurrenceStart: string
  isOccurrence: boolean
}

type VisibleTimeBlock = {
  kind: 'timeBlock'
  key: string
  block: TimeBlock
  startTime: string
  endTime: string
}

type ScheduleItem = VisibleEvent | VisibleTimeBlock

type QuickCreateDraft = {
  title: string
  startTime: string
  endTime: string
  isAllDay: boolean
  location: string
  sourceText: string
}

type EventDragPayload = {
  kind: 'event'
  eventId: string
  occurrenceStart: string
  isOccurrence: boolean
}

type SelectionDragState = {
  day: string
  startMinutes: number
  currentMinutes: number
}

type ResizeDragState = {
  item: VisibleEvent
  anchorY: number
  currentY: number
  initialEndTime: string
}

type VisibleRange = {
  startDay: string
  endDay: string
  start: string
  end: string
}

type RRuleParts = {
  FREQ: 'DAILY' | 'WEEKLY' | 'MONTHLY'
  INTERVAL?: string
  BYDAY?: string
  COUNT?: string
  UNTIL?: string
}

const HOUR_HEIGHT = 40
const HEADER_HEIGHT = 56
const SLOT_MINUTES = 15
const MIN_EVENT_MINUTES = 15
const DEFAULT_EVENT_MINUTES = 60
const WEEKDAY_INDEX: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 0 }
const VIEW_MODES: CalendarViewMode[] = ['day', 'week', 'month', 'agenda']

function formatDateHeader(isoDate: string): string {
  const date = new Date(`${isoDate}T12:00:00`)
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

function formatShortDate(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

function formatTimeRange(startTime: string, endTime: string): string {
  const format: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }
  return `${new Date(startTime).toLocaleTimeString([], format)} - ${new Date(endTime).toLocaleTimeString([], format)}`
}

function formatHourLabel(hour: number) {
  if (hour === 0) return '12 AM'
  if (hour === 12) return '12 PM'
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function dateKeyFromIso(value: string): string {
  return new Date(value).toISOString().split('T')[0] ?? value.slice(0, 10)
}

function isoKey(value: string): string {
  return new Date(value).toISOString()
}

function startHour(value: string) {
  return new Date(value).getHours()
}

function startMin(value: string) {
  return new Date(value).getMinutes()
}

function durationHours(startTime: string, endTime: string) {
  const start = new Date(startTime).getTime()
  const end = new Date(endTime).getTime()
  return (end - start) / (1000 * 60 * 60)
}

function overlapsRange(startTime: string, endTime: string, rangeStart: string, rangeEnd: string): boolean {
  return new Date(endTime).getTime() > new Date(rangeStart).getTime() && new Date(startTime).getTime() < new Date(rangeEnd).getTime()
}

function getWeekStart(isoDate: string) {
  const date = new Date(`${isoDate}T12:00:00.000Z`)
  const day = date.getUTCDay()
  const diff = date.getUTCDate() - day + (day === 0 ? -6 : 1)
  date.setUTCDate(diff)
  return date.toISOString().split('T')[0] ?? isoDate
}

function addDays(isoDate: string, days: number) {
  const date = new Date(`${isoDate}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().split('T')[0] ?? isoDate
}

function isoFromDayMinutes(day: string, minutes: number): string {
  const [year, month, date] = day.split('-').map(Number)
  const normalizedMinutes = Math.max(0, Math.min(24 * 60, minutes))
  const hour = Math.floor(normalizedMinutes / 60)
  const minute = normalizedMinutes % 60
  return new Date(Date.UTC(year, month - 1, date, hour, minute)).toISOString()
}

function datetimeLocalValue(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function isoFromDatetimeLocal(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

function clampMinute(value: number): number {
  return Math.max(0, Math.min(24 * 60 - MIN_EVENT_MINUTES, value))
}

function snapMinute(value: number): number {
  return Math.round(value / SLOT_MINUTES) * SLOT_MINUTES
}

function pointerMinute(event: { currentTarget: HTMLElement; clientY: number }): number | null {
  const rect = event.currentTarget.getBoundingClientRect()
  const y = event.clientY - rect.top - HEADER_HEIGHT
  if (y < 0) {
    return null
  }
  return clampMinute(snapMinute((y / HOUR_HEIGHT) * 60))
}

function durationMinutes(startTime: string, endTime: string): number {
  return Math.max(MIN_EVENT_MINUTES, Math.round((new Date(endTime).getTime() - new Date(startTime).getTime()) / 60_000))
}

function moveEventToMinute(item: VisibleEvent, day: string, minute: number): CalendarEvent {
  const startTime = isoFromDayMinutes(day, minute)
  const endTime = new Date(new Date(startTime).getTime() + durationMinutes(item.startTime, item.endTime) * 60_000).toISOString()
  return {
    ...item.event,
    start_time: startTime,
    end_time: endTime,
  }
}

function resizeEventEnd(item: VisibleEvent, deltaMinutes: number): CalendarEvent {
  const startMs = new Date(item.startTime).getTime()
  const initialEndMs = new Date(item.endTime).getTime()
  const nextEndMs = Math.max(startMs + MIN_EVENT_MINUTES * 60_000, initialEndMs + deltaMinutes * 60_000)
  return {
    ...item.event,
    end_time: new Date(nextEndMs).toISOString(),
  }
}

function addMonths(value: Date, months: number): Date | null {
  const year = value.getUTCFullYear()
  const month = value.getUTCMonth() + months
  const candidate = new Date(Date.UTC(year, month, 1, value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds()))
  const lastDay = new Date(Date.UTC(candidate.getUTCFullYear(), candidate.getUTCMonth() + 1, 0)).getUTCDate()
  if (value.getUTCDate() > lastDay) {
    return null
  }
  candidate.setUTCDate(value.getUTCDate())
  return candidate
}

function parseRRule(rule: string | null): RRuleParts | null {
  if (!rule) {
    return null
  }
  const normalized = rule.trim().toUpperCase().replace(/^RRULE:/, '')
  const parts: Partial<RRuleParts> = {}
  const record = parts as Record<string, string>
  for (const segment of normalized.split(';')) {
    const [key, value] = segment.split('=')
    if (!key || !value) {
      return null
    }
    if (!['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL'].includes(key)) {
      return null
    }
    record[key] = value
  }
  if (!parts.FREQ || !['DAILY', 'WEEKLY', 'MONTHLY'].includes(parts.FREQ)) {
    return null
  }
  return parts as RRuleParts
}

function untilToDate(value: string | undefined): Date | null {
  if (!value) {
    return null
  }
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value)
  if (!match) {
    return null
  }
  const [, year, month, day, hour, minute, second] = match
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)))
}

function exceptionRootAndStart(event: CalendarEvent): { rootId: string; occurrenceStart: string } | null {
  const match = /^recurrence-exception:([^:]+):(.+)$/.exec(event.external_id ?? '')
  if (!match) {
    return null
  }
  return { rootId: match[1] ?? '', occurrenceStart: isoKey(match[2] ?? '') }
}

function weeklyCandidate(base: Date, weekIndex: number, weekday: number): Date {
  const candidate = new Date(base)
  const mondayOffset = (base.getUTCDay() + 6) % 7
  candidate.setUTCDate(base.getUTCDate() - mondayOffset + weekIndex * 7)
  const targetOffset = weekday === 0 ? 6 : weekday - 1
  candidate.setUTCDate(candidate.getUTCDate() + targetOffset)
  return candidate
}

function eventDurationMs(event: CalendarEvent): number {
  return new Date(event.end_time).getTime() - new Date(event.start_time).getTime()
}

function expandRecurringEvent(event: CalendarEvent, rangeStart: string, rangeEnd: string, exclusions: Set<string>): VisibleEvent[] {
  const parts = parseRRule(event.recurrence_rule)
  if (!parts) {
    return []
  }

  const base = new Date(event.start_time)
  const endBoundary = new Date(rangeEnd)
  const duration = eventDurationMs(event)
  const interval = Math.max(1, Number(parts.INTERVAL ?? '1'))
  const countLimit = parts.COUNT ? Math.max(1, Number(parts.COUNT)) : null
  const until = untilToDate(parts.UNTIL)
  const results: VisibleEvent[] = []
  let generatedCount = 0

  for (let index = 0; index < 5000; index += 1) {
    let candidates: Date[] = []
    if (parts.FREQ === 'DAILY') {
      const candidate = new Date(base)
      candidate.setUTCDate(base.getUTCDate() + index * interval)
      candidates = [candidate]
    } else if (parts.FREQ === 'WEEKLY') {
      const weekdays = parts.BYDAY?.split(',').map((day) => WEEKDAY_INDEX[day]).filter((day): day is number => day !== undefined)
      candidates = (weekdays?.length ? weekdays : [base.getUTCDay()])
        .map((weekday) => weeklyCandidate(base, index * interval, weekday))
        .sort((a, b) => a.getTime() - b.getTime())
    } else if (parts.FREQ === 'MONTHLY') {
      const candidate = addMonths(base, index * interval)
      candidates = candidate ? [candidate] : []
    }

    let shouldStop = false
    for (const candidate of candidates) {
      if (candidate.getTime() < base.getTime()) {
        continue
      }
      if (until && candidate.getTime() > until.getTime()) {
        shouldStop = true
        continue
      }
      generatedCount += 1
      if (countLimit !== null && generatedCount > countLimit) {
        shouldStop = true
        break
      }
      if (candidate.getTime() > endBoundary.getTime()) {
        shouldStop = true
        break
      }

      const occurrenceStart = candidate.toISOString()
      const occurrenceEnd = new Date(candidate.getTime() + duration).toISOString()
      if (exclusions.has(isoKey(occurrenceStart))) {
        continue
      }
      if (!overlapsRange(occurrenceStart, occurrenceEnd, rangeStart, rangeEnd)) {
        continue
      }

      const renderEvent = { ...event, start_time: occurrenceStart, end_time: occurrenceEnd }
      results.push({
        kind: 'event',
        key: `${event.id}:${occurrenceStart}`,
        event,
        renderEvent,
        startTime: occurrenceStart,
        endTime: occurrenceEnd,
        occurrenceStart,
        isOccurrence: true,
      })
    }

    if (shouldStop) {
      break
    }
  }

  return results
}

function expandEvents(events: CalendarEvent[], rangeStart: string, rangeEnd: string): VisibleEvent[] {
  const exclusions = new Map<string, Set<string>>()
  for (const event of events) {
    const exception = exceptionRootAndStart(event)
    if (!exception) {
      continue
    }
    const rootExclusions = exclusions.get(exception.rootId) ?? new Set<string>()
    rootExclusions.add(exception.occurrenceStart)
    exclusions.set(exception.rootId, rootExclusions)
  }

  return events
    .flatMap((event) => {
      if (event.recurrence_rule) {
        return expandRecurringEvent(event, rangeStart, rangeEnd, exclusions.get(event.id) ?? new Set<string>())
      }
      if (!overlapsRange(event.start_time, event.end_time, rangeStart, rangeEnd)) {
        return []
      }
      return [{
        kind: 'event' as const,
        key: event.id,
        event,
        renderEvent: event,
        startTime: event.start_time,
        endTime: event.end_time,
        occurrenceStart: event.start_time,
        isOccurrence: false,
      }]
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
}

function visibleRangeForView(selectedDate: string, activeView: CalendarViewMode): VisibleRange {
  if (activeView === 'week') {
    const startDay = getWeekStart(selectedDate)
    const endDay = addDays(startDay, 6)
    return {
      startDay,
      endDay,
      start: `${startDay}T00:00:00.000Z`,
      end: `${endDay}T23:59:59.999Z`,
    }
  }

  if (activeView === 'month') {
    const [year, month] = selectedDate.split('-').map(Number)
    const firstDay = new Date(Date.UTC(year, month - 1, 1))
    const firstDayOfWeek = firstDay.getUTCDay()
    const gridStart = addDays(firstDay.toISOString().split('T')[0] ?? selectedDate, -firstDayOfWeek)
    const gridEnd = addDays(gridStart, 41)
    return {
      startDay: gridStart,
      endDay: gridEnd,
      start: `${gridStart}T00:00:00.000Z`,
      end: `${gridEnd}T23:59:59.999Z`,
    }
  }

  if (activeView === 'agenda') {
    const endDay = addDays(selectedDate, 30)
    return {
      startDay: selectedDate,
      endDay,
      start: `${selectedDate}T00:00:00.000Z`,
      end: `${endDay}T23:59:59.999Z`,
    }
  }

  return {
    startDay: selectedDate,
    endDay: selectedDate,
    start: `${selectedDate}T00:00:00.000Z`,
    end: `${selectedDate}T23:59:59.999Z`,
  }
}

function itemsForDate(events: VisibleEvent[], timeBlocks: TimeBlock[], isoDate: string): ScheduleItem[] {
  const eventItems = events.filter((event) => dateKeyFromIso(event.startTime) === isoDate)
  const blockItems: VisibleTimeBlock[] = timeBlocks
    .filter((block) => dateKeyFromIso(block.start_time) === isoDate)
    .map((block) => ({
      kind: 'timeBlock',
      key: block.id,
      block,
      startTime: block.start_time,
      endTime: block.end_time,
    }))

  return [...eventItems, ...blockItems].sort((a, b) => a.startTime.localeCompare(b.startTime))
}

function scheduleGroups(items: ScheduleItem[]): Array<{ date: string; items: ScheduleItem[] }> {
  const groups = new Map<string, ScheduleItem[]>()
  for (const item of items) {
    const date = dateKeyFromIso(item.startTime)
    groups.set(date, [...(groups.get(date) ?? []), item])
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, groupItems]) => ({ date, items: groupItems.sort((a, b) => a.startTime.localeCompare(b.startTime)) }))
}

function itemColor(item: ScheduleItem): string {
  if (item.kind === 'event') {
    return item.renderEvent.color ?? 'var(--accent-blue-bright)'
  }
  return item.block.color ?? 'var(--color-success)'
}

function weekdayDate(baseDate: string, weekday: number, forceNext: boolean): string {
  const base = new Date(`${baseDate}T12:00:00.000Z`)
  const currentDay = base.getUTCDay()
  let delta = (weekday - currentDay + 7) % 7
  if (delta === 0 && forceNext) {
    delta = 7
  }
  return addDays(baseDate, delta)
}

function parseTimeParts(hourText: string, minuteText: string | undefined, marker: string | undefined): number {
  let hour = Number(hourText)
  const minute = Number(minuteText ?? '0')
  const normalizedMarker = marker?.toLowerCase()
  if (normalizedMarker === 'pm' && hour < 12) {
    hour += 12
  }
  if (normalizedMarker === 'am' && hour === 12) {
    hour = 0
  }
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
    .replace(/\s+/g, ' ')
    .trim()
}

function draftFromNaturalLanguage(input: string, selectedDate: string): QuickCreateDraft {
  const sourceText = input.trim()
  const normalized = sourceText.toLowerCase()
  const weekdayIndex: Record<string, number> = {
    sunday: 0,
    monday: 1,
    tuesday: 2,
    wednesday: 3,
    thursday: 4,
    friday: 5,
    saturday: 6,
  }

  let day = selectedDate
  const isoDateMatch = /\b(\d{4}-\d{1,2}-\d{1,2})\b/.exec(normalized)
  if (isoDateMatch?.[1]) {
    const [year, month, date] = isoDateMatch[1].split('-').map(Number)
    day = `${year}-${pad2(month)}-${pad2(date)}`
  } else if (/\btomorrow\b/.test(normalized)) {
    day = addDays(selectedDate, 1)
  } else {
    const weekdayMatch = /\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(normalized)
    if (weekdayMatch?.[2]) {
      day = weekdayDate(selectedDate, weekdayIndex[weekdayMatch[2]] ?? 0, Boolean(weekdayMatch[1]))
    }
  }

  let startMinutes = 9 * 60
  let explicitEndMinutes: number | null = null
  const rangeMatch = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(sourceText)
  if (rangeMatch) {
    const firstMarker = rangeMatch[3] ?? rangeMatch[6]
    startMinutes = parseTimeParts(rangeMatch[1] ?? '9', rangeMatch[2], firstMarker)
    explicitEndMinutes = parseTimeParts(rangeMatch[4] ?? '10', rangeMatch[5], rangeMatch[6] ?? firstMarker)
    if (explicitEndMinutes <= startMinutes) {
      explicitEndMinutes += 12 * 60
    }
  } else if (/\bnoon\b/i.test(sourceText)) {
    startMinutes = 12 * 60
  } else if (/\bmidnight\b/i.test(sourceText)) {
    startMinutes = 0
  } else {
    const timeMatch = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(sourceText)
    if (timeMatch) {
      startMinutes = parseTimeParts(timeMatch[1] ?? '9', timeMatch[2], timeMatch[3])
    }
  }

  let duration = DEFAULT_EVENT_MINUTES
  const durationMatch = /\bfor\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|min|mins|minute|minutes)\b/i.exec(sourceText)
  if (durationMatch?.[1] && durationMatch[2]) {
    const amount = Number(durationMatch[1])
    duration = durationMatch[2].startsWith('h') ? Math.round(amount * 60) : Math.round(amount)
  }

  const startTime = isoFromDayMinutes(day, startMinutes)
  const endTime = isoFromDayMinutes(day, explicitEndMinutes ?? startMinutes + Math.max(MIN_EVENT_MINUTES, duration))
  const title = cleanDraftTitle(sourceText) || sourceText || 'New event'

  return {
    title,
    startTime,
    endTime,
    isAllDay: /\ball[-\s]?day\b/i.test(sourceText),
    location: '',
    sourceText,
  }
}

export default function CalendarView() {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useWorkspaceStore((state) =>
    state.vaults.find((vault) => vault.id === state.activeVaultId)
  )
  const isLocalVaultActive = activeVault?.vault_type === 'local'

  const events = useCalendarStore((state) => state.events)
  const timeBlocks = useCalendarStore((state) => state.timeBlocks)
  const isLoading = useCalendarStore((state) => state.isLoading)
  const error = useCalendarStore((state) => state.error)
  const selectedDate = useCalendarStore((state) => state.selectedDate)
  const setSelectedDate = useCalendarStore((state) => state.setSelectedDate)
  const activeView = useCalendarStore((state) => state.activeView)
  const setActiveView = useCalendarStore((state) => state.setActiveView)
  const use24Hour = useCalendarStore((state) => state.use24Hour)
  const setUse24Hour = useCalendarStore((state) => state.setUse24Hour)
  const activeEventId = useCalendarStore((state) => state.activeEventId)
  const setActiveEventId = useCalendarStore((state) => state.setActiveEventId)
  const goToToday = useCalendarStore((state) => state.goToToday)
  const createEvent = useCalendarStore((state) => state.createEvent)
  const updateEvent = useCalendarStore((state) => state.updateEvent)
  const loadEventsForRange = useCalendarStore((state) => state.loadEventsForRange)
  const loadTimeBlocksForRange = useCalendarStore((state) => state.loadTimeBlocksForRange)
  const toggleTimeBlockCompleted = useCalendarStore((state) => state.toggleTimeBlockCompleted)

  const [nlpInput, setNlpInput] = useState('')
  const [quickDraft, setQuickDraft] = useState<QuickCreateDraft | null>(null)
  const [selectionDrag, setSelectionDrag] = useState<SelectionDragState | null>(null)
  const [resizeDrag, setResizeDrag] = useState<ResizeDragState | null>(null)
  const [now, setNow] = useState(new Date())

  const visibleRange = useMemo(() => visibleRangeForView(selectedDate, activeView), [selectedDate, activeView])
  const visibleEvents = useMemo(
    () => expandEvents(events, visibleRange.start, visibleRange.end),
    [events, visibleRange.start, visibleRange.end],
  )
  const visibleTimeBlocks = useMemo(
    () => timeBlocks.filter((block) => overlapsRange(block.start_time, block.end_time, visibleRange.start, visibleRange.end)),
    [timeBlocks, visibleRange.start, visibleRange.end],
  )
  const dayItems = useMemo(
    () => itemsForDate(visibleEvents, visibleTimeBlocks, selectedDate),
    [visibleEvents, visibleTimeBlocks, selectedDate],
  )
  const agendaItems = useMemo(
    () => [...visibleEvents, ...visibleTimeBlocks.map((block): VisibleTimeBlock => ({
      kind: 'timeBlock',
      key: block.id,
      block,
      startTime: block.start_time,
      endTime: block.end_time,
    }))].sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [visibleEvents, visibleTimeBlocks],
  )
  const agendaGroups = useMemo(() => scheduleGroups(agendaItems), [agendaItems])
  const todayIso = new Date().toISOString().split('T')[0] ?? ''

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    if (!resizeDrag) {
      return undefined
    }

    const handlePointerMove = (event: PointerEvent) => {
      setResizeDrag((current) => (current ? { ...current, currentY: event.clientY } : null))
    }

    const handlePointerUp = () => {
      const current = resizeDrag
      const deltaMinutes = snapMinute(((current.currentY - current.anchorY) / HOUR_HEIGHT) * 60)
      const nextEvent = resizeEventEnd(current.item, deltaMinutes)
      const editMode: CalendarRecurrenceEditMode = current.item.isOccurrence ? 'this' : 'all'
      void updateEvent(nextEvent, editMode, current.item.occurrenceStart).catch(() => undefined)
      setResizeDrag(null)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp, { once: true })
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
    }
  }, [resizeDrag, updateEvent])

  useEffect(() => {
    if (!activeVaultId || isLocalVaultActive) return
    void Promise.all([
      loadEventsForRange(activeVaultId, visibleRange.start, visibleRange.end),
      loadTimeBlocksForRange(activeVaultId, visibleRange.start, visibleRange.end),
    ]).catch(() => undefined)
  }, [activeVaultId, isLocalVaultActive, visibleRange.start, visibleRange.end, loadEventsForRange, loadTimeBlocksForRange])

  const handlePrev = () => {
    if (activeView === 'week') {
      setSelectedDate(addDays(selectedDate, -7))
    } else if (activeView === 'month') {
      const [year, month, day] = selectedDate.split('-').map(Number)
      const date = new Date(Date.UTC(year, month - 2, day))
      setSelectedDate(date.toISOString().split('T')[0] ?? selectedDate)
    } else if (activeView === 'agenda') {
      setSelectedDate(addDays(selectedDate, -30))
    } else {
      setSelectedDate(addDays(selectedDate, -1))
    }
  }

  const handleNext = () => {
    if (activeView === 'week') {
      setSelectedDate(addDays(selectedDate, 7))
    } else if (activeView === 'month') {
      const [year, month, day] = selectedDate.split('-').map(Number)
      const date = new Date(Date.UTC(year, month, day))
      setSelectedDate(date.toISOString().split('T')[0] ?? selectedDate)
    } else if (activeView === 'agenda') {
      setSelectedDate(addDays(selectedDate, 30))
    } else {
      setSelectedDate(addDays(selectedDate, 1))
    }
  }

  const handleNlpSubmit = async () => {
    if (!nlpInput.trim() || !activeVaultId) return
    setQuickDraft(draftFromNaturalLanguage(nlpInput, selectedDate))
    setNlpInput('')
  }

  const saveQuickDraft = async () => {
    if (!quickDraft || !activeVaultId) return
    const event = await createEvent(activeVaultId, {
      title: quickDraft.title.trim() || 'New event',
      start_time: quickDraft.startTime,
      end_time: quickDraft.endTime,
      is_all_day: quickDraft.isAllDay,
      location: quickDraft.location.trim() || null,
      description: quickDraft.sourceText ? `Quick create: ${quickDraft.sourceText}` : null,
    })
    setActiveEventId(event.id)
    setQuickDraft(null)
  }

  const handleEventClick = (item: VisibleEvent) => {
    setActiveEventId(item.event.id, item.occurrenceStart)
  }

  const handleSectographClick = (eventId: string) => {
    const occurrence = visibleEvents.find((event) => event.event.id === eventId && dateKeyFromIso(event.startTime) === selectedDate)
    setActiveEventId(eventId, occurrence?.occurrenceStart ?? null)
  }

  const startSelectionDrag = (event: ReactPointerEvent<HTMLElement>, day: string) => {
    if (!activeVaultId || event.button !== 0) {
      return
    }
    const minute = pointerMinute(event)
    if (minute === null) {
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectionDrag({ day, startMinutes: minute, currentMinutes: minute + DEFAULT_EVENT_MINUTES })
  }

  const updateSelectionDrag = (event: ReactPointerEvent<HTMLElement>, day: string) => {
    if (!selectionDrag || selectionDrag.day !== day) {
      return
    }
    const minute = pointerMinute(event)
    if (minute === null) {
      return
    }
    setSelectionDrag({ ...selectionDrag, currentMinutes: Math.max(minute, selectionDrag.startMinutes + MIN_EVENT_MINUTES) })
  }

  const finishSelectionDrag = (day: string) => {
    if (!selectionDrag || selectionDrag.day !== day) {
      return
    }
    const startMinutes = Math.min(selectionDrag.startMinutes, selectionDrag.currentMinutes)
    const endMinutes = Math.max(selectionDrag.startMinutes + MIN_EVENT_MINUTES, selectionDrag.currentMinutes)
    setQuickDraft({
      title: 'New event',
      startTime: isoFromDayMinutes(day, startMinutes),
      endTime: isoFromDayMinutes(day, endMinutes),
      isAllDay: false,
      location: '',
      sourceText: '',
    })
    setSelectionDrag(null)
  }

  const handleEventDragStart = (event: DragEvent<HTMLButtonElement>, item: VisibleEvent) => {
    const payload: EventDragPayload = {
      kind: 'event',
      eventId: item.event.id,
      occurrenceStart: item.occurrenceStart,
      isOccurrence: item.isOccurrence,
    }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-synapse-calendar-event', JSON.stringify(payload))
  }

  const handleCalendarDrop = (event: DragEvent<HTMLElement>, day: string) => {
    event.preventDefault()
    const rawPayload = event.dataTransfer.getData('application/x-synapse-calendar-event')
    if (!rawPayload) {
      return
    }
    const payload = JSON.parse(rawPayload) as EventDragPayload
    if (payload.kind !== 'event') {
      return
    }
    const minute = pointerMinute(event)
    const draggedItem = visibleEvents.find((item) => item.event.id === payload.eventId && item.occurrenceStart === payload.occurrenceStart)
    if (minute === null || !draggedItem) {
      return
    }
    const nextEvent = moveEventToMinute(draggedItem, day, minute)
    const editMode: CalendarRecurrenceEditMode = payload.isOccurrence ? 'this' : 'all'
    void updateEvent(nextEvent, editMode, payload.occurrenceStart).catch(() => undefined)
  }

  const startResizeDrag = (event: ReactPointerEvent<HTMLSpanElement>, item: VisibleEvent) => {
    event.preventDefault()
    event.stopPropagation()
    setResizeDrag({
      item,
      anchorY: event.clientY,
      currentY: event.clientY,
      initialEndTime: item.endTime,
    })
  }

  const weekDays = useMemo(() => {
    const weekStart = getWeekStart(selectedDate)
    return Array.from({ length: 7 }, (_, index) => {
      const iso = addDays(weekStart, index)
      const date = new Date(`${iso}T12:00:00.000Z`)
      return {
        iso,
        abbr: date.toLocaleDateString(undefined, { weekday: 'short' }),
        num: date.getUTCDate(),
      }
    })
  }, [selectedDate])

  const [, monthStr] = selectedDate.split('-')
  const displayMonth = Number(monthStr)
  const monthCells = useMemo(
    () => Array.from({ length: 42 }, (_, index) => {
      const iso = addDays(visibleRange.startDay, index)
      const date = new Date(`${iso}T12:00:00.000Z`)
      return {
        iso,
        day: date.getUTCDate(),
        month: date.getUTCMonth() + 1,
      }
    }),
    [visibleRange.startDay],
  )

  const currentTimeTop = () => (now.getHours() + now.getMinutes() / 60) * HOUR_HEIGHT + HEADER_HEIGHT
  const resizePreviewEnd = (item: VisibleEvent): string => {
    if (resizeDrag?.item.key !== item.key) {
      return item.endTime
    }
    const deltaMinutes = snapMinute(((resizeDrag.currentY - resizeDrag.anchorY) / HOUR_HEIGHT) * 60)
    return resizeEventEnd(item, deltaMinutes).end_time
  }
  const isTodayDate = (iso: string) => iso === todayIso
  const weekHasItems = useMemo(
    () => weekDays.some((day) => itemsForDate(visibleEvents, visibleTimeBlocks, day.iso).length > 0),
    [visibleEvents, visibleTimeBlocks, weekDays],
  )
  const monthHasItems = useMemo(
    () => monthCells.some((cell) => itemsForDate(visibleEvents, visibleTimeBlocks, cell.iso).length > 0),
    [visibleEvents, visibleTimeBlocks, monthCells],
  )

  if (isLocalVaultActive) {
    return <AirGapBlocker feature="Calendar" />
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg-void)]">
      <header className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-6 py-3">
        <div className="flex items-center gap-3">
          <button
            className="rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            onClick={handlePrev}
          >
            Prev
          </button>
          <h2 className="w-48 text-center text-base font-semibold text-[var(--text-primary)]">{formatDateHeader(selectedDate)}</h2>
          <button
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] px-2.5 py-1 text-xs font-medium text-[var(--accent-blue-bright)] transition-colors hover:bg-[var(--bg-surface-2)]"
            onClick={goToToday}
          >
            Today
          </button>
          <button
            className="rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            onClick={handleNext}
          >
            Next
          </button>
        </div>

        <div className="flex items-center gap-2">
          {VIEW_MODES.map((view) => (
            <button
              key={view}
              onClick={() => setActiveView(view)}
              className={`rounded-[var(--radius-pill)] px-4 py-1.5 text-sm capitalize ${
                activeView === view
                  ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)]'
              }`}
            >
              {view === 'agenda' ? 'Schedule' : view}
            </button>
          ))}
        </div>

        <button
          className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-xl text-[var(--text-primary)] shadow-[var(--glow-blue)] hover:opacity-90"
          onClick={() => {
            if (activeVaultId) void createEvent(activeVaultId, {})
          }}
        >
          +
        </button>
      </header>

      {error ? (
        <div className="border-b border-[var(--color-danger)] bg-[var(--bg-surface-2)] px-6 py-2 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      ) : null}

      <div className="relative flex flex-1 overflow-hidden">
        <div className="relative flex flex-1 flex-col overflow-hidden">
          {isLoading ? (
            <div className="absolute right-4 top-4 z-50 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-1 text-xs text-[var(--text-secondary)]">
              Loading schedule
            </div>
          ) : null}

          {activeView === 'day' && (
            <div className="flex h-full w-full">
              <div className="w-1/2 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-base)] p-6">
                <div className="mb-6 flex items-baseline gap-2">
                  <span className={`text-4xl font-bold ${selectedDate === todayIso ? 'text-[var(--accent-blue-bright)]' : 'text-[var(--text-primary)]'}`}>
                    {new Date(`${selectedDate}T12:00:00`).getDate()}
                  </span>
                  <span className="font-[var(--font-mono)] text-xs uppercase text-[var(--text-muted)]">
                    {new Date(`${selectedDate}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}
                  </span>
                </div>
                <div className="flex flex-col gap-2">
                  {dayItems.length === 0 ? (
                    <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] px-4 py-6 text-sm text-[var(--text-muted)]">
                      No events or time blocks for this day.
                    </div>
                  ) : null}
                  {dayItems.map((item) => (
                    item.kind === 'event' ? (
                      <button
                        key={item.key}
                        className="w-full rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-3)]"
                        style={{ borderLeft: `3px solid ${itemColor(item)}` }}
                        onClick={() => handleEventClick(item)}
                      >
                        <div className="truncate font-medium">{item.renderEvent.title}</div>
                        <div className="mt-1 text-xs text-[var(--text-muted)]">{formatTimeRange(item.startTime, item.endTime)}</div>
                      </button>
                    ) : (
                      <button
                        key={item.key}
                        className="w-full rounded-[var(--radius-sm)] border border-dashed bg-[var(--bg-surface-1)] px-3 py-2 text-left text-sm transition-colors hover:bg-[var(--bg-surface-2)]"
                        style={{ borderColor: itemColor(item) }}
                        onClick={() => void toggleTimeBlockCompleted(item.block.id)}
                      >
                        <div className={`truncate font-medium ${item.block.is_completed ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'}`}>
                          {item.block.title}
                        </div>
                        <div className="mt-1 text-xs text-[var(--text-muted)]">{formatTimeRange(item.startTime, item.endTime)}</div>
                      </button>
                    )
                  ))}
                </div>
              </div>

              <div className="relative flex w-1/2 items-center justify-center bg-[var(--bg-surface-1)]">
                <div className="absolute right-4 top-4 z-10 flex items-center gap-4">
                  <button
                    onClick={() => setUse24Hour(!use24Hour)}
                    className="rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)]"
                  >
                    {use24Hour ? '24h' : '12h'}
                  </button>
                </div>
                <Sectograph
                  events={visibleEvents.filter((event) => dateKeyFromIso(event.startTime) === selectedDate).map((event) => event.renderEvent)}
                  timeBlocks={visibleTimeBlocks}
                  selectedDate={selectedDate}
                  use24Hour={use24Hour}
                  onEventClick={handleSectographClick}
                />
              </div>
            </div>
          )}

          {activeView === 'week' && (
            <div className="relative flex h-full overflow-y-auto overflow-x-hidden bg-[var(--bg-base)]">
              {!weekHasItems ? (
                <div className="pointer-events-none absolute inset-x-0 top-24 z-30 flex justify-center">
                  <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-4 py-3 text-sm text-[var(--text-muted)]">
                    No events or time blocks this week.
                  </div>
                </div>
              ) : null}
              <div className="flex w-full" style={{ height: 24 * HOUR_HEIGHT + HEADER_HEIGHT }}>
                <div className="relative z-10 w-15 flex-shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-surface-1)]">
                  <div className="h-14 border-b border-[var(--border-subtle)]" />
                  {Array.from({ length: 24 }, (_, hour) => (
                    <div key={hour} style={{ position: 'absolute', top: hour * HOUR_HEIGHT + HEADER_HEIGHT - 8, right: 8 }}>
                      <span className="font-[var(--font-mono)] text-[10px] text-[var(--text-muted)]">{formatHourLabel(hour)}</span>
                    </div>
                  ))}
                </div>

                <div className="flex flex-1">
                  {weekDays.map((day) => {
                    const dayEvents = visibleEvents.filter((event) => dateKeyFromIso(event.startTime) === day.iso && !event.renderEvent.is_all_day)
                    const dayBlocks = visibleTimeBlocks.filter((block) => dateKeyFromIso(block.start_time) === day.iso)
                    return (
                      <div
                        key={day.iso}
                        className="relative flex-1 border-r border-[var(--border-subtle)] last:border-r-0"
                        onPointerDown={(event) => startSelectionDrag(event, day.iso)}
                        onPointerMove={(event) => updateSelectionDrag(event, day.iso)}
                        onPointerUp={() => finishSelectionDrag(day.iso)}
                        onDragOver={(event) => {
                          event.preventDefault()
                          event.dataTransfer.dropEffect = 'move'
                        }}
                        onDrop={(event) => handleCalendarDrop(event, day.iso)}
                      >
                        <div className={`sticky top-0 z-20 flex h-14 flex-col items-center justify-center border-b border-[var(--border-subtle)] ${
                          isTodayDate(day.iso) ? 'border-b-2 border-b-[var(--accent-blue-bright)] bg-[var(--bg-surface-3)]' : 'bg-[var(--bg-surface-1)]'
                        }`}>
                          <span className="font-[var(--font-mono)] text-xs uppercase text-[var(--text-muted)]">{day.abbr}</span>
                          <span className={`text-sm font-semibold ${isTodayDate(day.iso) ? 'text-[var(--accent-blue-bright)]' : 'text-[var(--text-secondary)]'}`}>{day.num}</span>
                        </div>

                        {Array.from({ length: 24 }, (_, hour) => (
                          <div
                            key={hour}
                            className="absolute w-full border-t border-[var(--border-subtle)]"
                            style={{ top: hour * HOUR_HEIGHT + HEADER_HEIGHT }}
                          />
                        ))}

                        {selectionDrag?.day === day.iso ? (
                          <div
                            className="pointer-events-none absolute left-1 right-1 z-20 rounded-[var(--radius-sm)] border border-dashed border-[var(--accent-blue-bright)] bg-[var(--bg-surface-3)] opacity-80"
                            style={{
                              top: Math.min(selectionDrag.startMinutes, selectionDrag.currentMinutes) / 60 * HOUR_HEIGHT + HEADER_HEIGHT,
                              height: Math.max(Math.abs(selectionDrag.currentMinutes - selectionDrag.startMinutes) / 60 * HOUR_HEIGHT, 20),
                            }}
                          />
                        ) : null}

                        {dayEvents.map((event) => {
                          const previewEnd = resizePreviewEnd(event)
                          return (
                            <button
                              key={event.key}
                              draggable
                              className="absolute left-1 right-1 cursor-grab overflow-hidden rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs text-[var(--text-primary)] shadow-sm transition-opacity hover:opacity-90 active:cursor-grabbing"
                              style={{
                                top: (startHour(event.startTime) + startMin(event.startTime) / 60) * HOUR_HEIGHT + HEADER_HEIGHT,
                                height: Math.max(durationHours(event.startTime, previewEnd) * HOUR_HEIGHT, 20),
                                background: itemColor(event),
                              }}
                              onClick={() => handleEventClick(event)}
                              onDragStart={(dragEvent) => handleEventDragStart(dragEvent, event)}
                              onPointerDown={(pointerEvent) => pointerEvent.stopPropagation()}
                            >
                              <span className="block truncate font-medium">{event.renderEvent.title}</span>
                              <span
                                className="absolute bottom-0 left-0 right-0 h-2 cursor-ns-resize"
                                onPointerDown={(pointerEvent) => startResizeDrag(pointerEvent, event)}
                              />
                            </button>
                          )
                        })}

                        {dayBlocks.map((block) => (
                          <button
                            key={block.id}
                            className="absolute left-2 right-2 cursor-pointer overflow-hidden rounded-[var(--radius-sm)] border border-dashed bg-[var(--bg-surface-1)] px-2 py-1 text-left text-xs shadow-sm transition-opacity hover:opacity-90"
                            style={{
                              top: (startHour(block.start_time) + startMin(block.start_time) / 60) * HOUR_HEIGHT + HEADER_HEIGHT,
                              height: Math.max(durationHours(block.start_time, block.end_time) * HOUR_HEIGHT, 20),
                              borderColor: block.color ?? 'var(--color-success)',
                              opacity: block.is_completed ? 0.55 : 1,
                            }}
                            onClick={() => void toggleTimeBlockCompleted(block.id)}
                            onPointerDown={(pointerEvent) => pointerEvent.stopPropagation()}
                          >
                            <span className={`block truncate font-medium ${block.is_completed ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-secondary)]'}`}>
                              {block.title}
                            </span>
                          </button>
                        ))}

                        {isTodayDate(day.iso) ? (
                          <div className="pointer-events-none absolute left-0 right-0 z-10 border-t-2 border-[var(--color-danger)]" style={{ top: currentTimeTop() }}>
                            <div className="absolute -left-1 -top-1.5 h-2.5 w-2.5 rounded-full bg-[var(--color-danger)]" />
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )}

          {activeView === 'month' && (
            <div className="relative flex-1 overflow-hidden bg-[var(--bg-base)] p-4">
              {!monthHasItems ? (
                <div className="pointer-events-none absolute inset-x-0 top-20 z-30 flex justify-center">
                  <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-4 py-3 text-sm text-[var(--text-muted)]">
                    No events or time blocks in this month view.
                  </div>
                </div>
              ) : null}
              <div className="grid h-full grid-cols-7 overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)]" style={{ gridTemplateRows: '40px repeat(6, 1fr)' }}>
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
                  <div key={day} className="flex items-center justify-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] font-[var(--font-mono)] text-xs uppercase tracking-wider text-[var(--text-muted)]">{day}</div>
                ))}

                {monthCells.map((cell) => {
                  const isCurrentMonth = cell.month === displayMonth
                  const isTodayCell = cell.iso === todayIso
                  const cellItems = itemsForDate(visibleEvents, visibleTimeBlocks, cell.iso)
                  return (
                    <div
                      key={cell.iso}
                      className={`cursor-pointer overflow-hidden border-b border-r border-[var(--border-subtle)] p-1 transition-colors hover:bg-[var(--bg-surface-2)] ${
                        isTodayCell ? 'bg-[var(--bg-surface-3)] ring-1 ring-inset ring-[var(--accent-blue-bright)]' : ''
                      }`}
                      onClick={() => { setSelectedDate(cell.iso); setActiveView('day') }}
                    >
                      <div className={`p-1 text-right font-[var(--font-mono)] text-xs ${
                        isTodayCell ? 'font-bold text-[var(--accent-blue-bright)]' :
                          isCurrentMonth ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)] opacity-50'
                      }`}>{cell.day}</div>

                      <div className="flex flex-col gap-0.5">
                        {cellItems.slice(0, 3).map((item) => (
                          item.kind === 'event' ? (
                            <button
                              key={item.key}
                              className="truncate rounded-[2px] px-1.5 py-0.5 text-left text-[10px] text-[var(--text-primary)] shadow-sm transition-opacity hover:opacity-90"
                              style={{ background: itemColor(item) }}
                              onClick={(event) => { event.stopPropagation(); handleEventClick(item) }}
                            >
                              {item.renderEvent.title}
                            </button>
                          ) : (
                            <button
                              key={item.key}
                              className="truncate rounded-[2px] border border-dashed bg-[var(--bg-surface-1)] px-1.5 py-0.5 text-left text-[10px] text-[var(--text-secondary)] transition-opacity hover:opacity-90"
                              style={{ borderColor: itemColor(item) }}
                              onClick={(event) => { event.stopPropagation(); void toggleTimeBlockCompleted(item.block.id) }}
                            >
                              {item.block.title}
                            </button>
                          )
                        ))}
                        {cellItems.length > 3 ? (
                          <div className="mt-0.5 px-1 text-[10px] font-medium text-[var(--text-muted)]">
                            +{cellItems.length - 3} more
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {activeView === 'agenda' && (
            <div className="h-full overflow-y-auto bg-[var(--bg-base)] px-6 py-5">
              {agendaGroups.length === 0 ? (
                <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-4 py-8 text-center text-sm text-[var(--text-muted)]">
                  No upcoming events or time blocks in this schedule window.
                </div>
              ) : (
                <div className="mx-auto flex max-w-3xl flex-col gap-5">
                  {agendaGroups.map((group) => (
                    <section key={group.date}>
                      <h3 className="sticky top-0 z-10 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] py-2 text-sm font-semibold text-[var(--text-primary)]">
                        {formatShortDate(group.date)}
                      </h3>
                      <div className="mt-2 flex flex-col gap-2">
                        {group.items.map((item) => (
                          item.kind === 'event' ? (
                            <button
                              key={item.key}
                              className="flex items-center gap-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-surface-2)]"
                              onClick={() => handleEventClick(item)}
                            >
                              <span className="h-10 w-1.5 rounded-full" style={{ background: itemColor(item) }} />
                              <span className="min-w-28 font-[var(--font-mono)] text-xs text-[var(--text-muted)]">{formatTimeRange(item.startTime, item.endTime)}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium text-[var(--text-primary)]">{item.renderEvent.title}</span>
                                {item.isOccurrence ? <span className="text-xs text-[var(--text-muted)]">Recurring event</span> : null}
                              </span>
                            </button>
                          ) : (
                            <button
                              key={item.key}
                              className="flex items-center gap-3 rounded-[var(--radius-sm)] border border-dashed bg-[var(--bg-surface-1)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-surface-2)]"
                              style={{ borderColor: itemColor(item) }}
                              onClick={() => void toggleTimeBlockCompleted(item.block.id)}
                            >
                              <span className="h-10 w-1.5 rounded-full" style={{ background: itemColor(item) }} />
                              <span className="min-w-28 font-[var(--font-mono)] text-xs text-[var(--text-muted)]">{formatTimeRange(item.startTime, item.endTime)}</span>
                              <span className={`min-w-0 flex-1 truncate text-sm font-medium ${item.block.is_completed ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'}`}>
                                {item.block.title}
                              </span>
                            </button>
                          )
                        ))}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="absolute bottom-6 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-3">
            {quickDraft ? (
              <div className="w-[460px] rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4 shadow-lg">
                <div className="flex items-center justify-between gap-3">
                  <input
                    value={quickDraft.title}
                    onChange={(event) => setQuickDraft({ ...quickDraft, title: event.target.value })}
                    className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm font-semibold text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                  />
                  <label className="flex flex-shrink-0 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      className="accent-[var(--accent-blue-bright)]"
                      checked={quickDraft.isAllDay}
                      onChange={(event) => setQuickDraft({ ...quickDraft, isAllDay: event.target.checked })}
                    />
                    All day
                  </label>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2">
                  <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
                    Start
                    <input
                      type="datetime-local"
                      value={datetimeLocalValue(quickDraft.startTime)}
                      onChange={(event) => setQuickDraft({ ...quickDraft, startTime: isoFromDatetimeLocal(event.target.value) })}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
                    End
                    <input
                      type="datetime-local"
                      value={datetimeLocalValue(quickDraft.endTime)}
                      onChange={(event) => setQuickDraft({ ...quickDraft, endTime: isoFromDatetimeLocal(event.target.value) })}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                    />
                  </label>
                </div>

                <input
                  value={quickDraft.location}
                  onChange={(event) => setQuickDraft({ ...quickDraft, location: event.target.value })}
                  placeholder="Location"
                  className="mt-2 w-full rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                />

                <div className="mt-3 flex items-center justify-end gap-2">
                  <button
                    className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
                    onClick={() => setQuickDraft(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="rounded-[var(--radius-sm)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:opacity-50"
                    disabled={!quickDraft.title.trim() || new Date(quickDraft.endTime).getTime() <= new Date(quickDraft.startTime).getTime()}
                    onClick={() => void saveQuickDraft()}
                  >
                    Save event
                  </button>
                </div>
              </div>
            ) : null}

            <input
              value={nlpInput}
              onChange={(event) => setNlpInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void handleNlpSubmit() }}
              placeholder="Add event..."
              className="w-[420px] rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-5 py-3 text-sm text-[var(--text-primary)] shadow-lg transition-all placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:shadow-[var(--glow-blue)] focus:outline-none"
            />
          </div>
        </div>

        {activeEventId ? (
          <div className="w-96 flex-shrink-0 overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-surface-1)]">
            <EventDetailPanel />
          </div>
        ) : null}
      </div>
    </div>
  )
}
