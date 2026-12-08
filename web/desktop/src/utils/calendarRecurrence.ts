import { RRule } from 'rrule'
import { Temporal } from 'temporal-polyfill'
import type { CalendarEvent } from '../types/workspace'

const keys = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL'])
const weekdays = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])

export function recurrenceParts(rule: string): Record<string, string> {
  const parts: Record<string, string> = {}
  for (const segment of rule.trim().replace(/^RRULE:/i, '').toUpperCase().split(';')) {
    const pair = segment.split('=')
    if (pair.length !== 2 || !keys.has(pair[0]) || !pair[1] || parts[pair[0]]) throw new Error('The recurrence rule is invalid.')
    parts[pair[0]] = pair[1]
  }
  if (!['DAILY', 'WEEKLY', 'MONTHLY'].includes(parts.FREQ)) throw new Error('Repeat must be daily, weekly, or monthly.')
  for (const key of ['COUNT', 'INTERVAL']) {
    if (parts[key] && (!/^\d+$/.test(parts[key]) || !Number.isSafeInteger(Number(parts[key])) || Number(parts[key]) < 1)) throw new Error(`${key} must be a positive integer.`)
  }
  if (parts.BYDAY && parts.BYDAY.split(',').some(day => !weekdays.has(day))) throw new Error('The repeat weekdays are invalid.')
  if (parts.UNTIL) parseUntil(parts.UNTIL)
  return parts
}

function parseUntil(value: string): Temporal.Instant {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value)
  if (!match) throw new Error('Repeat end must be a UTC date and time.')
  return Temporal.Instant.from(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`)
}

function serialize(parts: Record<string, string>): string {
  return ['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL'].filter(key => parts[key]).map(key => `${key}=${parts[key]}`).join(';')
}

/** RRule enumerates civil times; Temporal owns IANA timezone conversion and DST gaps. */
export function recurrenceStarts(event: CalendarEvent, end: string, take = Number.POSITIVE_INFINITY): string[] {
  if (!event.recurrence_rule || take <= 0) return []
  const parts = recurrenceParts(event.recurrence_rule)
  const base = Temporal.Instant.from(event.start_time).toZonedDateTimeISO(event.timezone)
  const limit = Temporal.Instant.from(end)
  const until = parts.UNTIL ? parseUntil(parts.UNTIL) : null
  const count = parts.COUNT ? Number(parts.COUNT) : null
  const unbounded = { ...parts }
  delete unbounded.COUNT; delete unbounded.UNTIL
  const rule = new RRule({ ...RRule.parseString(serialize(unbounded)), dtstart: new Date(`${base.toPlainDateTime()}Z`) }, true)
  const starts: string[] = []
  let generated = 0
  rule.all((date, index) => {
    // Fail visibly instead of silently dropping distant occurrences or freezing an unbounded rule.
    if (index >= 100_000) throw new Error('This series is too large to review in one operation. Shorten the repeat range.')
    const civil = Temporal.PlainDateTime.from(date.toISOString().slice(0, -1))
    const zoned = civil.toZonedDateTime(event.timezone, { disambiguation: 'compatible' })
    if (!zoned.toPlainDateTime().equals(civil)) return true
    const instant = civil.equals(base.toPlainDateTime()) ? base.toInstant() : zoned.toInstant()
    if (Temporal.Instant.compare(instant, limit) > 0 || (until && Temporal.Instant.compare(instant, until) > 0)) return false
    generated++
    if (count !== null && generated > count) return false
    starts.push(new Date(instant.epochMilliseconds).toISOString())
    return starts.length < take
  })
  return starts
}

export function occurrenceEnd(event: CalendarEvent, start: string): string {
  if (event.is_all_day) {
    const base = Temporal.Instant.from(event.start_time).toZonedDateTimeISO(event.timezone).toPlainDate()
    const last = Temporal.Instant.from(event.end_time).toZonedDateTimeISO(event.timezone).toPlainDate()
    const days = last.since(base).days
    return Temporal.Instant.from(start).toZonedDateTimeISO(event.timezone).add({ days }).toInstant().toString()
  }
  return new Date(Date.parse(start) + Date.parse(event.end_time) - Date.parse(event.start_time)).toISOString()
}

export function splitRecurrence(event: CalendarEvent, start: string): { before: number; original: string; following: string } {
  if (!event.recurrence_rule) throw new Error('This event does not repeat.')
  const target = new Date(start).toISOString()
  const starts = recurrenceStarts(event, target)
  if (starts.at(-1) !== target) throw new Error('The selected time is not an occurrence of this series. Reload the calendar.')
  const before = starts.length - 1
  const original = recurrenceParts(event.recurrence_rule)
  const following = { ...original }
  delete original.COUNT; delete original.UNTIL
  if (following.COUNT) {
    original.COUNT = String(before)
    following.COUNT = String(Number(following.COUNT) - before)
  } else {
    original.UNTIL = new Date(Date.parse(target) - 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  }
  return { before, original: serialize(original), following: serialize(following) }
}

export function followingOverrides(original: CalendarEvent, following: CalendarEvent, start: string, events: CalendarEvent[]): CalendarEvent[] {
  const prefix = `recurrence-exception:${original.id}:`
  const overrides = events.filter(event => event.external_id?.startsWith(prefix) && Date.parse(event.external_id.slice(prefix.length)) >= Date.parse(start))
  if (!overrides.length) return []
  const last = Math.max(...overrides.map(event => Date.parse(event.external_id!.slice(prefix.length))))
  const originalStarts = recurrenceStarts(original, new Date(last).toISOString()).filter(value => Date.parse(value) >= Date.parse(start))
  const nextStarts = recurrenceStarts(following, '9999-12-31T23:59:59Z', originalStarts.length)
  return overrides.map(event => {
    const index = originalStarts.indexOf(new Date(event.external_id!.slice(prefix.length)).toISOString())
    // An override beyond a shortened rule remains a standalone event, never discarded.
    return { ...event, external_id: index >= 0 && nextStarts[index] ? `recurrence-exception:${following.id}:${nextStarts[index]}` : null }
  })
}
