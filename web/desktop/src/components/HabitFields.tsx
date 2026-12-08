import { useId } from 'react'
import type { Habit } from '../types/workspace'
import Select from './ui/Select'
import { ColorSwatches } from './ui/ColorSwatches'
import { habitColors, invalidHabitField, type HabitDraft } from '../utils/habitDraft'
const frequencyOptions: { value: Habit['target_frequency']; label: string }[] = [
  { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' }, { value: 'custom', label: 'Custom' },
]

export function HabitFields({ draft, onChange, label, disabled, error, readOnlySchedule = false }: {
  draft: HabitDraft; onChange: (draft: HabitDraft) => void; label: string; disabled: boolean; error: string | null; readOnlySchedule?: boolean
}) {
  const id = useId()
  const invalid = error ? invalidHabitField(draft) : null
  return <div className="habit-fields">
    <label className="habit-name-field">Name
      <input value={draft.name} name="name" disabled={disabled} aria-label={`${label} name`} aria-invalid={invalid === 'name' || undefined} aria-describedby={error ? `${id}-error` : undefined}
        onChange={event => onChange({ ...draft, name: event.target.value })} placeholder="New habit" />
    </label>
    <div className="habit-schedule-fields">
      <div><span>Frequency</span><Select value={draft.targetFrequency} onValueChange={targetFrequency => onChange({ ...draft, targetFrequency })}
        options={frequencyOptions} disabled={disabled || readOnlySchedule} ariaLabel={`${label} frequency`} /></div>
      <label>Target count<input type="number" name="targetCount" min={1} max={2147483647} step={1} value={draft.targetCount}
        disabled={disabled || readOnlySchedule} aria-label={`${label} target count`} aria-invalid={invalid === 'targetCount' || undefined} aria-describedby={error ? `${id}-error` : undefined}
        onChange={event => onChange({ ...draft, targetCount: event.target.value })} /></label>
    </div>
    {draft.targetFrequency === 'custom' && <label className="habit-rule-field">Recurrence rule
      <input value={draft.recurrenceRule} name="recurrenceRule" disabled={disabled} placeholder="FREQ=DAILY"
        readOnly={readOnlySchedule} aria-label={`${label} recurrence rule`} aria-invalid={invalid === 'recurrenceRule' || undefined} aria-describedby={error ? `${id}-error` : undefined}
        onChange={event => onChange({ ...draft, recurrenceRule: event.target.value })} />
    </label>}
    {readOnlySchedule && <p>These retained legacy fields do not define the active versioned schedule. Use Sessions and history to review schedule changes.</p>}
    <ColorSwatches label={`${label} color`} options={habitColors} value={draft.colorKey} disabled={disabled}
      onValueChange={colorKey => onChange({ ...draft, colorKey })} />
    <div className="habit-form-feedback" id={`${id}-error`} role={error ? 'alert' : undefined}>{error}</div>
  </div>
}
