import { Temporal } from 'temporal-polyfill'

/** Offset-less database timestamps are UTC; civil date/time entry is separate. */
export function syncInstant(value: string): Temporal.Instant {
  const naiveUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/.test(value)
  return Temporal.Instant.from(naiveUtc ? `${value}Z` : value)
}

export function formatSyncTime(value: string, locale?: string, timeZone?: string): string {
  try {
    return new Date(syncInstant(value).epochMilliseconds).toLocaleString(locale, {
      dateStyle: 'medium', timeStyle: 'short', timeZone,
    })
  } catch {
    return value
  }
}

export function formatSyncDate(value: string, locale?: string, timeZone?: string): string {
  try {
    return new Date(syncInstant(value).epochMilliseconds).toLocaleDateString(locale, { dateStyle: 'medium', timeZone })
  } catch {
    return value
  }
}
