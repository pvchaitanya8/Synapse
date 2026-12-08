import { calendarTimeChoices } from '../utils/calendarModel'

export default function CalendarOffsetChoice({ label, local, timeZone, value, disabled, onChange }: {
  label: string
  local: string
  timeZone: string
  value: string | null
  disabled?: boolean
  onChange: (value: string | null) => void
}) {
  const { choices } = calendarTimeChoices(local, timeZone)
  if (choices.length < 2) return null
  const instant = value ? Date.parse(value) : Number.NaN
  const selected = choices.find(choice => {
    const start = Date.parse(choice.instant)
    return instant >= start && instant < start + 60_000
  })
  return <label className="calendar-field">
    <span>{label} occurrence</span>
    <select value={selected?.instant ?? ''} disabled={disabled} onChange={event => onChange(event.target.value || null)}>
      <option value="">Choose an occurrence</option>
      {choices.map((choice, index) => <option key={choice.instant} value={choice.instant}>
        {index === 0 ? 'First occurrence' : 'Second occurrence'} · UTC{choice.offset}
      </option>)}
    </select>
  </label>
}
