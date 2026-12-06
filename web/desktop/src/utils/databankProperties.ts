import type { CollectionRecord, PropertyDefinition, PropertyValue } from '../platform/databank'

export const propertyLabels: Record<PropertyDefinition['kind'], string> = {
  text: 'Text', number: 'Number', date: 'Date', select: 'Select', checkbox: 'Checkbox', relation: 'Relation',
  formula: 'Formula', rollup: 'Rollup',
}

export function recordReading(property: PropertyDefinition, value: PropertyValue | undefined, unavailable = false) {
  if (unavailable) return 'Link unavailable'
  if (value == null) return '—'
  if (property.kind === 'select') return property.options.find(option => option.id === value)?.label ?? 'Option unavailable'
  if (property.kind === 'relation') return Array.isArray(value) ? value.length + ' linked items' : 'Linked ' + (property.target_kind ?? 'record')
  if (typeof value === 'boolean') return value ? 'Checked' : 'Unchecked'
  if (typeof value === 'number') return new Intl.NumberFormat(undefined, { maximumSignificantDigits: 17 }).format(value)
  return Array.isArray(value) ? 'Unsupported value' : value
}

export interface CalendarMonth { year: number; month: number }

export function groupDatabankRecords(rows: CollectionRecord[], property: PropertyDefinition) {
  const key = (value: PropertyValue | undefined) => value == null ? 'unset' : typeof value + ':' + String(value)
  const values = [...new Set(rows.map(row => row.values[property.id]).filter(value => value != null))]
  values.sort((a, b) => typeof a === 'number' && typeof b === 'number'
    ? a - b : String(a).localeCompare(String(b)))
  const categories = property.kind === 'select'
    ? property.options.map(option => ({ id: key(option.id), label: option.label }))
    : property.kind === 'checkbox'
      ? [{ id: key(true), label: 'Checked' }, { id: key(false), label: 'Unchecked' }]
      : values.map(value => ({ id: key(value), label: value === '' ? 'Empty text' : recordReading(property, value) }))
  const groups = [...categories, { id: 'unset', label: 'Unset' }].map(item => ({ ...item, records: [] as CollectionRecord[] }))
  const byId = new Map(groups.map(group => [group.id, group]))
  const unset = groups[groups.length - 1]
  for (const row of rows) {
    const group = byId.get(key(row.values[property.id])) ?? unset
    group.records.push(row)
  }
  return groups
}

export const civilDate = (day: Date) => String(day.getFullYear()).padStart(4, '0') + '-' + String(day.getMonth() + 1).padStart(2, '0')
  + '-' + String(day.getDate()).padStart(2, '0')

export function calendarRange(month: CalendarMonth) {
  return { dateFrom: civilDate(new Date(month.year, month.month, 1)), dateTo: civilDate(new Date(month.year, month.month + 1, 0)) }
}
