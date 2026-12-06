import type { Habit } from '../types/workspace'
import { validateHabitFields } from './habitValidation'

export type HabitDraft = { name: string; targetFrequency: Habit['target_frequency']; targetCount: string; recurrenceRule: string; colorKey: string }
export const emptyHabitDraft = (): HabitDraft => ({ name: '', targetFrequency: 'daily', targetCount: '1', recurrenceRule: '', colorKey: 'default' })
export const habitColors = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'].map(value => ({
  value, label: value[0].toUpperCase() + value.slice(1), color: `var(--capture-color-${value})`,
}))

export function habitDraftValues(draft: HabitDraft) {
  const fields = { name: draft.name.trim(), target_frequency: draft.targetFrequency, target_count: Number(draft.targetCount),
    recurrence_rule: draft.targetFrequency === 'custom' ? draft.recurrenceRule.trim() : null, color: draft.colorKey }
  validateHabitFields(fields)
  return fields
}

export function invalidHabitField(draft: HabitDraft): 'name' | 'targetCount' | 'recurrenceRule' | null {
  if (!draft.name.trim()) return 'name'
  const count = Number(draft.targetCount)
  if (!Number.isInteger(count) || count < 1 || count > 2147483647) return 'targetCount'
  try { habitDraftValues(draft); return null } catch { return 'recurrenceRule' }
}
