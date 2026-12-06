import { RRule } from 'rrule'
import { recurrenceParts } from './calendarRecurrence'
import type { Quest } from '../types/workspace'

const order = ['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL']

export function questRecurrenceParts(rule: string): Record<string, string> {
  const parts = recurrenceParts(rule)
  if (parts.UNTIL && Number(parts.UNTIL.slice(0, 4)) < 1) throw new Error('Repeat end must be a supported UTC date and time.')
  return parts
}

export function getNextRecurringOccurrence(quest: Pick<Quest, 'rrule' | 'due_date'>): { dueDate: string; rrule: string } | null {
  if (!quest.rrule || !quest.due_date) return null
  const parts = questRecurrenceParts(quest.rrule)
  const current = new Date(quest.due_date)
  if (!Number.isFinite(current.getTime()) || current.getUTCFullYear() < 1 || current.getUTCFullYear() > 9999) {
    throw new Error('The recurring task needs a valid due date.')
  }
  if (parts.COUNT && Number(parts.COUNT) <= 1) return null
  const unbounded = { ...parts }
  delete unbounded.COUNT
  delete unbounded.UNTIL
  const serialized = order.filter(key => unbounded[key]).map(key => `${key}=${unbounded[key]}`).join(';')
  let next: Date | null
  if (parts.FREQ === 'MONTHLY' && !parts.BYDAY) {
    // RRULE chooses eligible months; retain the existing rolling month-end clamp.
    const first = new Date(current)
    first.setUTCDate(1)
    next = new RRule({ ...RRule.parseString(serialized), dtstart: first, bymonthday: 1, wkst: RRule.MO }, true).after(current)
    if (next) {
      const last = new Date(next)
      last.setUTCMonth(last.getUTCMonth() + 1, 0)
      next.setUTCDate(Math.min(current.getUTCDate(), last.getUTCDate()))
    }
  } else {
    next = new RRule({ ...RRule.parseString(serialized), dtstart: current, wkst: RRule.MO }, true).after(current)
  }
  if (!next || !Number.isFinite(next.getTime()) || next.getUTCFullYear() > 9999) return null
  next.setUTCMilliseconds(current.getUTCMilliseconds())
  if (parts.UNTIL) {
    const value = parts.UNTIL
    const until = Date.parse(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}Z`)
    if (next.getTime() > until) return null
  }
  if (parts.COUNT) parts.COUNT = String(Number(parts.COUNT) - 1)
  return { dueDate: next.toISOString(), rrule: order.filter(key => parts[key]).map(key => `${key}=${parts[key]}`).join(';') }
}
