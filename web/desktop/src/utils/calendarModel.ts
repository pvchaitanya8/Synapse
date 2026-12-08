import { Temporal } from 'temporal-polyfill'
import type { CalendarEvent } from '../types/workspace'
import type { CalendarViewMode } from '../store/calendarStore'
import { occurrenceEnd, recurrenceStarts } from './calendarRecurrence'

export type VisibleCalendarEvent = {
  key: string
  event: CalendarEvent
  renderEvent: CalendarEvent
  startTime: string
  endTime: string
  occurrenceStart: string
  isOccurrence: boolean
}

export type CalendarVisibleRange = {
  startDay: string
  endDay: string
  start: string
  end: string
}

const EXCEPTION_PREFIX = 'recurrence-exception:'

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function supportedTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return ['UTC']
  }
}

export function todayDateKey(timeZone = systemTimeZone()): string {
  return Temporal.Now.plainDateISO(timeZone).toString()
}

export function dateKeyAt(value: string | Date, timeZone = systemTimeZone()): string {
  const instant = value instanceof Date
    ? Temporal.Instant.fromEpochMilliseconds(value.getTime())
    : Temporal.Instant.from(value)
  return instant.toZonedDateTimeISO(timeZone).toPlainDate().toString()
}

export function addCalendarDays(dateKey: string, days: number): string {
  return Temporal.PlainDate.from(dateKey).add({ days }).toString()
}

export function addCalendarMonths(dateKey: string, months: number): string {
  return Temporal.PlainDate.from(dateKey).add({ months }, { overflow: 'constrain' }).toString()
}

export function startOfDateIso(dateKey: string, timeZone = systemTimeZone()): string {
  return Temporal.PlainDate.from(dateKey).toZonedDateTime(timeZone).toInstant().toString()
}

export function allDayEventDates(event: CalendarEvent): { start: string; end: string } {
  const start = dateKeyAt(event.start_time, event.timezone)
  const last = Temporal.Instant.from(event.end_time).subtract({ nanoseconds: 1 })
  const end = last.toZonedDateTimeISO(event.timezone).toPlainDate().add({ days: 1 }).toString()
  return { start, end }
}

export function eventAppearsOnDay(event: CalendarEvent, day: string, displayZone: string): boolean {
  if (!event.is_all_day) return dateKeyAt(event.start_time, displayZone) === day
  const { start, end } = allDayEventDates(event)
  return day >= start && day < end
}

export function endOfDateIso(dateKey: string, timeZone = systemTimeZone()): string {
  return Temporal.PlainDate.from(dateKey)
    .add({ days: 1 })
    .toZonedDateTime(timeZone)
    .toInstant()
    .subtract({ nanoseconds: 1 })
    .toString()
}

export function clipToCalendarDay(start: string, end: string, day: string, timeZone: string) {
  try {
    const first = Temporal.Instant.from(start)
    const last = Temporal.Instant.from(end)
    const lower = Temporal.Instant.from(startOfDateIso(day, timeZone))
    const upper = Temporal.Instant.from(startOfDateIso(addCalendarDays(day, 1), timeZone))
    if (Temporal.Instant.compare(last, first) <= 0 || Temporal.Instant.compare(last, lower) <= 0
      || Temporal.Instant.compare(first, upper) >= 0) return null
    return {
      start: (Temporal.Instant.compare(first, lower) < 0 ? lower : first).toString(),
      end: (Temporal.Instant.compare(last, upper) >= 0 ? upper.subtract({ nanoseconds: 1 }) : last).toString(),
    }
  } catch { return null }
}

export function isoFromDateMinutes(dateKey: string, minutes: number, timeZone = systemTimeZone()): string {
  const normalized = Math.max(0, Math.round(minutes))
  const dayOffset = Math.floor(normalized / (24 * 60))
  const minutesInDay = normalized % (24 * 60)
  const hour = Math.floor(minutesInDay / 60)
  const minute = minutesInDay % 60
  const date = Temporal.PlainDate.from(dateKey).add({ days: dayOffset })
  return Temporal.ZonedDateTime.from({
    timeZone,
    year: date.year,
    month: date.month,
    day: date.day,
    hour,
    minute,
  }, { disambiguation: 'compatible' }).toInstant().toString()
}

export function isoFromDateTimeLocal(value: string, timeZone = systemTimeZone()): string {
  const dateTime = Temporal.PlainDateTime.from(value)
  return dateTime.toZonedDateTime(timeZone, { disambiguation: 'compatible' }).toInstant().toString()
}

export function dateTimeLocalValue(value: string, timeZone = systemTimeZone()): string {
  const dateTime = Temporal.Instant.from(value).toZonedDateTimeISO(timeZone).toPlainDateTime()
  return `${dateTime.toPlainDate()}T${String(dateTime.hour).padStart(2, '0')}:${String(dateTime.minute).padStart(2, '0')}`
}

type CalendarTimeChoice = { instant: string; offset: string }

export function calendarTimeChoices(value: string, timeZone: string): { choices: CalendarTimeChoice[]; error: string | null } {
  const invalid = 'Enter valid start and end dates and times.'
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return { choices: [], error: invalid }
  try {
    const local = Temporal.PlainDateTime.from(value)
    const choices = new Map<string, CalendarTimeChoice>()
    for (const disambiguation of ['earlier', 'later'] as const) {
      const zoned = local.toZonedDateTime(timeZone, { disambiguation })
      // Gap disambiguation moves to a different wall time. Never save that move silently.
      if (!zoned.toPlainDateTime().equals(local)) continue
      const instant = zoned.toInstant().toString()
      choices.set(instant, { instant, offset: zoned.offset })
    }
    return { choices: [...choices.values()],
      error: choices.size ? null : 'This time does not exist in the selected timezone. Choose another time.' }
  } catch { return { choices: [], error: invalid } }
}

function resolveCalendarTime(value: string, timeZone: string, preferred: string | null | undefined) {
  const { choices, error } = calendarTimeChoices(value, timeZone)
  if (error) return { instant: null, error }
  if (preferred) {
    try {
      const zoned = Temporal.Instant.from(preferred).toZonedDateTimeISO(timeZone)
      if (dateTimeLocalValue(preferred, timeZone) === value && choices.some(choice => choice.offset === zoned.offset)) {
        return { instant: preferred, error: null }
      }
    } catch { /* A retired offset selection cannot authorize a new instant. */ }
  }
  if (choices.length === 1) return { instant: choices[0].instant, error: null }
  return { instant: null, error: 'This time occurs twice. Choose the first or second occurrence.' }
}

export function resolveCalendarSchedule(
  starts: string, ends: string, timeZone: string, allDay: boolean,
  preferred: { start?: string | null; end?: string | null } = {},
): { start: string; end: string; error: null } | { start: null; end: null; error: string } {
  const invalid = 'Enter valid start and end dates and times.'
  try {
    let start: string, end: string
    if (allDay) {
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/
      const startDay = starts.split('T')[0], lastDay = ends.split('T')[0]
      if (!dateOnly.test(startDay) || !dateOnly.test(lastDay)) return { start: null, end: null, error: invalid }
      start = startOfDateIso(startDay, timeZone)
      end = startOfDateIso(addCalendarDays(lastDay, 1), timeZone)
    } else {
      const first = resolveCalendarTime(starts, timeZone, preferred.start)
      const last = resolveCalendarTime(ends, timeZone, preferred.end)
      if (first.instant === null || last.instant === null) {
        return { start: null, end: null, error: first.error ?? last.error ?? invalid }
      }
      start = first.instant
      end = last.instant
    }
    if (Temporal.Instant.compare(end, start) <= 0) return { start: null, end: null, error: 'End must be after start.' }
    return { start, end, error: null }
  } catch { return { start: null, end: null, error: invalid } }
}

export function resolveElapsedCalendarSchedule(starts: string, minutes: number, timeZone: string,
  preferredStart?: string | null): ReturnType<typeof resolveCalendarSchedule> {
  const first = resolveCalendarTime(starts, timeZone, preferredStart)
  if (first.instant === null) return { start: null, end: null, error: first.error ?? 'Enter a valid start time.' }
  if (!Number.isSafeInteger(minutes) || minutes <= 0) {
    return { start: null, end: null, error: 'Enter a positive duration in minutes.' }
  }
  try {
    const end = Temporal.Instant.from(first.instant).add({ minutes })
    if (!/^\d{4}-/.test(end.toString())) throw new RangeError('End is outside the calendar range')
    return { start: first.instant, end: end.toString(), error: null }
  } catch {
    return { start: null, end: null, error: 'The duration ends outside the supported calendar range.' }
  }
}

export function visibleRangeForView(
  selectedDate: string,
  activeView: CalendarViewMode,
  timeZone = systemTimeZone(),
): CalendarVisibleRange {
  let startDay = selectedDate
  let endDay = selectedDate

  if (activeView === 'week') {
    const date = Temporal.PlainDate.from(selectedDate)
    startDay = date.subtract({ days: date.dayOfWeek - 1 }).toString()
    endDay = addCalendarDays(startDay, 6)
  } else if (activeView === 'month') {
    const first = Temporal.PlainDate.from(selectedDate).with({ day: 1 })
    startDay = first.subtract({ days: first.dayOfWeek % 7 }).toString()
    endDay = addCalendarDays(startDay, 41)
  } else if (activeView === 'agenda') {
    endDay = addCalendarDays(selectedDate, 30)
  }

  return {
    startDay,
    endDay,
    start: startOfDateIso(startDay, timeZone),
    end: endOfDateIso(endDay, timeZone),
  }
}

export function overlapsRange(start: string, end: string, rangeStart: string, rangeEnd: string): boolean {
  return Date.parse(end) > Date.parse(rangeStart) && Date.parse(start) < Date.parse(rangeEnd)
}

export function exceptionFor(event: CalendarEvent): { rootId: string; occurrenceStart: string } | null {
  if (!event.external_id?.startsWith(EXCEPTION_PREFIX)) {
    return null
  }
  const withoutPrefix = event.external_id.slice(EXCEPTION_PREFIX.length)
  const separator = withoutPrefix.indexOf(':')
  if (separator < 0) {
    return null
  }
  const rootId = withoutPrefix.slice(0, separator)
  const rawStart = withoutPrefix.slice(separator + 1)
  const parsed = Date.parse(rawStart)
  return rootId && Number.isFinite(parsed)
    ? { rootId, occurrenceStart: new Date(parsed).toISOString() }
    : null
}

function visibleEvent(event: CalendarEvent, startTime: string, endTime: string, isOccurrence: boolean): VisibleCalendarEvent {
  return {
    key: isOccurrence ? `${event.id}:${startTime}` : event.id,
    event,
    renderEvent: { ...event, start_time: startTime, end_time: endTime },
    startTime,
    endTime,
    occurrenceStart: startTime,
    isOccurrence,
  }
}

export function expandCalendarEvents(
  events: CalendarEvent[],
  rangeStart: string,
  rangeEnd: string,
  onError?: (event: CalendarEvent, error: unknown) => void,
  civilRange?: Pick<CalendarVisibleRange, 'startDay' | 'endDay'>,
): VisibleCalendarEvent[] {
  const exclusions = new Map<string, Set<string>>()
  for (const event of events) {
    const exception = exceptionFor(event)
    if (!exception) continue
    const existing = exclusions.get(exception.rootId) ?? new Set<string>()
    existing.add(exception.occurrenceStart)
    exclusions.set(exception.rootId, existing)
  }

  const visible: VisibleCalendarEvent[] = []

  for (const event of events) {
    if (event.is_deleted) continue
    try {
      const dates = event.is_all_day ? civilRange : undefined
      const lower = dates ? startOfDateIso(dates.startDay, event.timezone) : rangeStart
      const upper = dates ? startOfDateIso(addCalendarDays(dates.endDay, 1), event.timezone) : rangeEnd
      if (!event.recurrence_rule) {
        if (overlapsRange(event.start_time, event.end_time, lower, upper)) {
          visible.push(visibleEvent(event, event.start_time, event.end_time, false))
        }
        continue
      }
      for (const start of recurrenceStarts(event, upper)) {
        const end = occurrenceEnd(event, start)
        if (exclusions.get(event.id)?.has(start)) continue
        if (overlapsRange(start, end, lower, upper)) visible.push(visibleEvent(event, start, end, true))
      }
    } catch (error) {
      if (!onError) throw error
      onError(event, error)
    }
  }

  return visible.sort((left, right) => left.startTime.localeCompare(right.startTime))
}
