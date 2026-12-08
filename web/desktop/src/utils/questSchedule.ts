import { Temporal } from 'temporal-polyfill'
import { validDateTimeValue } from './civilDate'
import { syncInstant } from './syncTimestamp'

export type QuestScheduleKind = 'start' | 'due' | 'reminder'

export function questLocalTime(value: string | null, timeZone = Temporal.Now.timeZoneId()): string {
  if (!value) return ''
  try {
    return syncInstant(value).toZonedDateTimeISO(timeZone).toPlainDateTime().toString({ smallestUnit: 'minute' })
  } catch { return '' }
}

export function questScheduleInstant(value: string, timeZone = Temporal.Now.timeZoneId(), original: string | null = null): string | null {
  if (!value) return null
  if (!validDateTimeValue(value)) throw new Error('Enter a valid date and 24-hour time.')
  // Preserve sub-minute precision and the chosen offset of an unchanged saved instant.
  if (original && questLocalTime(original, timeZone) === value) return original
  try {
    return Temporal.PlainDateTime.from(value).toZonedDateTime(timeZone, { disambiguation: 'reject' }).toInstant().toString()
  } catch {
    throw new Error('This time is skipped or occurs twice when the clocks change. Choose another time.')
  }
}

export function questSchedulePresets(kind: QuestScheduleKind, timeZone = Temporal.Now.timeZoneId(), now = Temporal.Now.instant()) {
  const current = now.toZonedDateTimeISO(timeZone)
  const day = current.toPlainDate()
  const at = (days: number, hour = 0) => day.add({ days }).toPlainDateTime({ hour }).toString({ smallestUnit: 'minute' })
  const weekend = (6 - day.dayOfWeek + 7) % 7 || 7
  if (kind !== 'reminder') return [
    { label: 'Today', value: at(0) }, { label: 'Tomorrow', value: at(1) },
    { label: 'Next Saturday', value: at(weekend) }, { label: 'In one week', value: at(7) },
  ]
  const later = current.add({ hours: 2 }).with({ minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 })
  return [
    { label: later.toPlainDate().equals(day) ? 'Later today' : 'After midnight', value: later.toPlainDateTime().toString({ smallestUnit: 'minute' }) },
    { label: 'Tomorrow 9 AM', value: at(1, 9) }, { label: 'Next Saturday 10 AM', value: at(weekend, 10) },
  ]
}

export function questScheduleLabel(value: string | null): string {
  if (!value) return 'Not set'
  try {
    return new Date(syncInstant(value).epochMilliseconds).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  } catch { return 'Invalid saved date' }
}
