import { formatSyncTime } from './syncTimestamp'

export function formatPageVersionTime(value: string, locale?: string, timeZone?: string): string {
  return formatSyncTime(value, locale, timeZone)
}
