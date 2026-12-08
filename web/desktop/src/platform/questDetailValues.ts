import type { Quest } from '../types/workspace'
import { questRecurrenceParts } from '../utils/questRecurrence'

export interface QuestDetailValues {
  title: string
  description: string
  category: string
  icon_emoji: string
  estimate_minutes: string
  priority: Quest['priority']
  energy_level: Quest['energy_level']
  collection_id: Quest['collection_id']
  start_date: Quest['start_date']
  due_date: Quest['due_date']
  rrule: Quest['rrule']
  exclude_from_ai: boolean
}

/** Recovery inputs are persisted records, not trusted TypeScript entity assertions. */
export function isQuestDetailSnapshot(value: unknown): value is Record<string, unknown> & Quest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const strings = ['id', 'vault_id', 'title', 'ordering_index', 'hlc_timestamp', 'created_at', 'updated_at']
  const nullable = ['collection_id', 'description', 'start_date', 'due_date', 'category', 'icon_emoji', 'my_day_date', 'completed_at', 'rrule']
  return strings.every(field => typeof record[field] === 'string')
    && nullable.every(field => record[field] === null || typeof record[field] === 'string')
    && ['is_pinned', 'is_starred', 'exclude_from_ai', 'is_deleted'].every(field => typeof record[field] === 'boolean')
    && typeof record.status === 'string' && ['backlog', 'todo', 'in_progress', 'done'].includes(record.status)
    && typeof record.priority === 'string' && ['none', 'low', 'medium', 'high', 'urgent'].includes(record.priority)
    && (record.energy_level === null || (typeof record.energy_level === 'string' && ['low', 'medium', 'high'].includes(record.energy_level)))
    && (record.estimate_minutes === null || (typeof record.estimate_minutes === 'number'
      && Number.isSafeInteger(record.estimate_minutes) && record.estimate_minutes >= 0 && record.estimate_minutes <= 1440))
}

export function questDetailValues(quest: Quest | null): QuestDetailValues {
  return {
    title: quest?.title ?? '', description: quest?.description ?? '', category: quest?.category ?? '',
    icon_emoji: quest?.icon_emoji ?? '', estimate_minutes: quest?.estimate_minutes == null ? '' : String(quest.estimate_minutes),
    priority: quest?.priority ?? 'none', energy_level: quest?.energy_level ?? null, collection_id: quest?.collection_id ?? null,
    start_date: quest?.start_date ?? null, due_date: quest?.due_date ?? null, rrule: quest?.rrule ?? null,
    exclude_from_ai: quest?.exclude_from_ai ?? false,
  }
}

// Invalid raw estimates remain exportable/reviewable; only validated values can be submitted.
export function questDetailPayload(baseline: Quest, values: QuestDetailValues): Record<string, unknown> {
  const original = questDetailValues(baseline)
  const estimate = values.estimate_minutes.trim()
  return { ...baseline, ...values,
    description: values.description === original.description ? baseline.description : values.description,
    category: values.category === original.category ? baseline.category : values.category,
    icon_emoji: values.icon_emoji === original.icon_emoji ? baseline.icon_emoji : values.icon_emoji,
    estimate_minutes: values.estimate_minutes === original.estimate_minutes ? baseline.estimate_minutes
      : !estimate ? null : /^\d+$/.test(estimate) && Number.isSafeInteger(Number(estimate)) ? Number(estimate) : values.estimate_minutes,
  }
}

export type QuestDetailError = { field: keyof QuestDetailValues; message: string }
export function validateQuestDetails(baseline: Quest, values: QuestDetailValues): QuestDetailError | null {
  if (!values.title.trim()) return { field: 'title', message: 'Enter a task title before saving.' }
  const estimate = values.estimate_minutes.trim()
  if (estimate && (!/^\d+$/.test(estimate) || !Number.isSafeInteger(Number(estimate)) || Number(estimate) > 1440)) {
    return { field: 'estimate_minutes', message: 'Enter whole minutes from 0 to 1440, or leave Estimate empty.' }
  }
  for (const field of ['start_date', 'due_date'] as const) {
    const value = values[field]
    if (value !== null && Number.isNaN(new Date(value).getTime())) return { field, message: `Choose a valid ${field === 'due_date' ? 'due' : 'start'} date.` }
  }
  if (values.rrule !== baseline.rrule && values.rrule !== null) {
    try { questRecurrenceParts(values.rrule) }
    catch (failure) { return { field: 'rrule', message: failure instanceof Error ? failure.message : 'Choose a valid repeat schedule.' } }
  }
  return null
}

export function submittedQuestDetails(baseline: Quest, values: QuestDetailValues): Quest {
  const failure = validateQuestDetails(baseline, values)
  if (failure) throw new Error(failure.message)
  const original = questDetailValues(baseline)
  return { ...baseline, ...values, title: values.title === original.title ? baseline.title : values.title.trim(),
    description: values.description === original.description ? baseline.description : values.description || null,
    category: values.category === original.category ? baseline.category : values.category.trim() || null,
    icon_emoji: values.icon_emoji === original.icon_emoji ? baseline.icon_emoji : values.icon_emoji.trim() || null,
    estimate_minutes: values.estimate_minutes === original.estimate_minutes ? baseline.estimate_minutes
      : values.estimate_minutes.trim() ? Number(values.estimate_minutes) : null,
  }
}
