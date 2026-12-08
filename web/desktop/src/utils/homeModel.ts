import type { CalendarEvent } from '../types/workspace'
import { addCalendarDays, dateKeyAt, expandCalendarEvents, startOfDateIso, type VisibleCalendarEvent } from './calendarModel'

export function homeDate(value: string, timeZone: string, withTime = true): string {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(undefined, {
    timeZone, month: 'short', day: 'numeric', ...(withTime ? { hour: 'numeric', minute: '2-digit' as const } : {}),
  }).format(date) : 'Date unavailable'
}

export function homeDueDay(value: string | null, timeZone: string): string | null {
  if (!value) return null
  try { return dateKeyAt(value, timeZone) } catch { return null }
}

export function homeDueLabel(value: string | null, today: string, timeZone: string): string | null {
  if (!value) return null
  const day = homeDueDay(value, timeZone)
  if (!day) return 'Invalid saved due date'
  if (day < today) return 'Overdue'
  if (day === today) return 'Due today'
  return `Due ${homeDate(value, timeZone, false)}`
}

/** Reuse Calendar occurrence/exception semantics; Home never edits a recurrence root. */
export function homeUpcoming(events: CalendarEvent[], vaultId: string, now: number, timeZone: string): {
  items: VisibleCalendarEvent[]; unavailable: string[];
} {
  const today = dateKeyAt(new Date(now), timeZone)
  const start = startOfDateIso(today, timeZone)
  const end = startOfDateIso(addCalendarDays(today, 8), timeZone)
  const unavailable: string[] = []
  const scoped = events.filter(event => event.vault_id === vaultId)
  const valid = scoped.filter(event => {
    if (event.is_deleted) return true // Deleted recurrence exceptions still suppress their occurrence.
    if (Number.isFinite(Date.parse(event.start_time)) && Date.parse(event.end_time) > Date.parse(event.start_time)) return true
    unavailable.push(event.id)
    return false
  })
  const items = expandCalendarEvents(valid, start, end, event => { unavailable.push(event.id) })
    .filter(item => Date.parse(item.endTime) > now)
    .slice(0, 4)
  return { items, unavailable }
}
