import { Temporal } from 'temporal-polyfill'

export function isDateValue(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  try { return Temporal.PlainDate.from(value).toString() === value } catch { return false }
}

export function validDateTimeValue(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false
  try { return Temporal.PlainDateTime.from(value).toString({ smallestUnit: 'minute' }) === value } catch { return false }
}
