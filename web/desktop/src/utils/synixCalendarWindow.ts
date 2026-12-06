import { Temporal } from 'temporal-polyfill'
import type { SynixCalendarWindow } from '../types/synix'
import { addCalendarDays, dateKeyAt, startOfDateIso } from './calendarModel'

export type SynixCalendarSelection = { startDay: string; endDay: string; timezone: string }

export function readCalendarWindow(value: unknown): SynixCalendarWindow {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Choose a valid Calendar window.')
  const fields = value as Record<string, unknown>
  if (Object.keys(fields).length !== 3 || typeof fields.start_time !== 'string' || typeof fields.end_time !== 'string'
    || typeof fields.timezone !== 'string' || !fields.timezone || /^[+-]/.test(fields.timezone)) throw new Error('Choose a valid Calendar window.')
  try {
    new Intl.DateTimeFormat('en', { timeZone: fields.timezone })
    const start = Temporal.Instant.from(fields.start_time), end = Temporal.Instant.from(fields.end_time)
    const duration = end.epochMilliseconds - start.epochMilliseconds
    if (duration <= 0 || duration > 31 * 86_400_000) throw new Error('Window out of range')
  } catch { throw new Error('Calendar windows need valid timestamps, a named timezone, and a duration of at most 31 days.') }
  return { start_time: fields.start_time, end_time: fields.end_time, timezone: fields.timezone }
}

export function calendarWindowFromSelection(selection: SynixCalendarSelection): SynixCalendarWindow {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(selection.startDay) || !/^\d{4}-\d{2}-\d{2}$/.test(selection.endDay)) throw new Error('Choose the first and last Calendar dates.')
  return readCalendarWindow({ start_time: startOfDateIso(selection.startDay, selection.timezone),
    end_time: startOfDateIso(addCalendarDays(selection.endDay, 1), selection.timezone), timezone: selection.timezone })
}

export function calendarSelectionFromWindow(window: SynixCalendarWindow): SynixCalendarSelection {
  const checked = readCalendarWindow(window)
  return { startDay: dateKeyAt(checked.start_time, checked.timezone),
    endDay: dateKeyAt(Temporal.Instant.from(checked.end_time).subtract({ nanoseconds: 1 }).toString(), checked.timezone), timezone: checked.timezone }
}

export function sameCalendarWindow(left?: SynixCalendarWindow | null, right?: SynixCalendarWindow | null): boolean {
  return !left || !right ? !left && !right : left.start_time === right.start_time && left.end_time === right.end_time && left.timezone === right.timezone
}
