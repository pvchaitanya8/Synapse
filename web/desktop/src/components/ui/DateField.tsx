import { useId, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { DayPicker, TZDate } from 'react-day-picker'
import { Temporal } from 'temporal-polyfill'
import { CalendarDays, ChevronRight } from './icons'
import { useOverlayIsolation } from './overlayIsolation'
import { isDateValue } from '../../utils/civilDate'

function pickerDate(value: string): Date | undefined {
  if (!isDateValue(value)) return undefined
  // Picker dates represent civil days, not instants in the host's time zone.
  return new TZDate(`${value}T12:00:00Z`, 'UTC')
}

export default function DateField({ value, onValueChange, ariaLabel, label, disabled = false, invalid = false, describedBy, timeZone }: {
  value: string
  onValueChange: (value: string) => void
  ariaLabel: string
  label?: string
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  timeZone?: string
}) {
  const inputId = useId()
  const [open, setOpen] = useState(false)
  const { attach, release } = useOverlayIsolation()
  const selected = pickerDate(value)
  const today = pickerDate(Temporal.Now.plainDateISO(timeZone).toString())
  return <div className="synapse-date-field">
    <label htmlFor={inputId}>{label ?? ariaLabel}</label>
    <div className="synapse-date-input">
      <input id={inputId} value={value} onChange={event => onValueChange(event.target.value)}
        inputMode="numeric" autoComplete="off" placeholder="YYYY-MM-DD" disabled={disabled}
        aria-label={ariaLabel} aria-invalid={invalid || Boolean(value && !selected)} aria-describedby={describedBy} />
      <Popover.Root open={open} onOpenChange={setOpen} modal>
        <Popover.Trigger className="synapse-date-trigger" type="button" disabled={disabled}
          aria-label={`${ariaLabel} calendar`} title={`${ariaLabel} calendar`}>
          <CalendarDays size={16} aria-hidden="true" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content ref={attach} onCloseAutoFocus={release} className="synapse-date-popover"
            aria-label={`Choose ${ariaLabel.toLowerCase()}`} align="start" sideOffset={6} collisionPadding={12}>
            <DayPicker mode="single" timeZone="UTC" selected={selected} defaultMonth={selected ?? today} today={today}
              autoFocus fixedWeeks showOutsideDays className="synapse-date-calendar"
              components={{ Chevron: ({ orientation, className }) => <ChevronRight size={16} className={className} data-orientation={orientation} aria-hidden="true" /> }}
              onSelect={date => {
                if (!date) return
                const next = `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
                onValueChange(next)
                setOpen(false)
              }} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  </div>
}
