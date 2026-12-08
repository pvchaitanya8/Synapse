import { useId } from 'react'
import DateField from './DateField'
import { validDateTimeValue } from '../../utils/civilDate'

type Props = {
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  ariaLabel: string
  timeZone?: string
  invalid?: boolean
  describedBy?: string
  dateLabel?: string
  timeLabel?: string
}

function parts(value: string): { date: string; time: string } {
  const [date = '', time = ''] = value.split('T')
  return { date, time }
}

export default function DateTimeField({ value, onValueChange, disabled = false, ariaLabel, timeZone, invalid: externalInvalid = false, describedBy, dateLabel, timeLabel }: Props) {
  const descriptionId = useId()
  const { date, time } = parts(value)
  const invalid = externalInvalid || (Boolean(date || time) && !validDateTimeValue(value))
  const descriptions = [descriptionId, describedBy].filter(Boolean).join(' ')
  const update = (nextDate: string, nextTime: string) => onValueChange(nextDate || nextTime ? `${nextDate}T${nextTime}` : '')

  return <div className="synapse-datetime" role="group" aria-label={ariaLabel} aria-describedby={descriptions}>
    <DateField value={date} onValueChange={next => update(next, time)} ariaLabel={`${ariaLabel} date`} label={dateLabel} disabled={disabled} invalid={invalid} describedBy={descriptions} timeZone={timeZone} />
    <label><span>{timeLabel ?? `${ariaLabel} time`}</span><input aria-label={`${ariaLabel} time`} value={time} inputMode="numeric" autoComplete="off" placeholder="HH:MM" disabled={disabled} aria-invalid={invalid} aria-describedby={descriptions} onChange={(event) => update(date, event.target.value)} /></label>
    <small id={descriptionId}>{invalid ? 'Enter a valid date and 24-hour time.' : timeZone ?? 'Local time'}</small>
  </div>
}
