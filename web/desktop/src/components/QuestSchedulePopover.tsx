import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Temporal } from 'temporal-polyfill'
import DateTimeField from './ui/DateTimeField'
import { Button } from './ui/Button'
import { CalendarDays, Bell, LoaderCircle } from './ui/icons'
import { useOverlayIsolation } from './ui/overlayIsolation'
import { questLocalTime, questScheduleInstant, questSchedulePresets, type QuestScheduleKind } from '../utils/questSchedule'

export default function QuestSchedulePopover({ kind, value, label, children, onApply, allowClear = true, disabled = false }: {
  kind: QuestScheduleKind
  value: string | null
  label: string
  children?: ReactNode
  onApply: (value: string | null) => boolean | void | Promise<boolean | void>
  allowClear?: boolean
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [retryOnly, setRetryOnly] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const lock = useRef(false)
  const alive = useRef(true)
  const original = useRef(value)
  const timeZone = useRef(Temporal.Now.timeZoneId()).current
  const errorId = useId()
  const form = useRef<HTMLFormElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const { attach, release } = useOverlayIsolation()
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (error && !invalid && body.current) body.current.scrollTop = body.current.scrollHeight
  }, [error, invalid])
  const changeOpen = (next: boolean) => {
    if (lock.current) return
    if (next) { original.current = value; setDraft(questLocalTime(value, timeZone) || value || ''); setError(null); setRetryOnly(false); setInvalid(false) }
    setOpen(next)
  }
  const apply = async () => {
    if (lock.current) return
    let instant: string | null
    try {
      if (!draft && !allowClear) throw new Error('Choose a reminder date and time.')
      instant = questScheduleInstant(draft, timeZone, original.current)
    } catch (failure) {
      setInvalid(true)
      setError(failure instanceof Error ? failure.message : 'Choose a valid date and time.')
      form.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"], input')?.focus()
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      const saved = await onApply(instant)
      if (!alive.current) return
      if (saved === false) { setRetryOnly(true); setError('Save was not acknowledged. Retry Apply with the retained date, or Cancel and review recovery drafts.') }
      else setOpen(false)
    } catch (failure) {
      if (alive.current) { setRetryOnly(true); setError(`${failure instanceof Error ? failure.message : 'Save was not acknowledged.'} Retry Apply with the retained date, or Cancel and review recovery drafts.`) }
    } finally {
      lock.current = false
      if (alive.current) setBusy(false)
    }
  }
  const Icon = kind === 'reminder' ? Bell : CalendarDays
  const fieldLabel = kind === 'start' ? 'Start' : kind === 'due' ? 'Due' : 'Reminder'
  return <Popover.Root open={open} onOpenChange={changeOpen} modal>
    <Popover.Trigger type="button" disabled={disabled} className="quest-schedule-trigger" aria-label={label}>
      <Icon size={16} aria-hidden="true" /><span>{children ?? label}</span>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content ref={attach} onCloseAutoFocus={release} className="quest-schedule-popover"
        aria-label={label} align="end" sideOffset={6} collisionPadding={12}
        onEscapeKeyDown={event => { if (lock.current) event.preventDefault() }}
        onInteractOutside={event => { if (lock.current) event.preventDefault() }}>
        <form ref={form} noValidate aria-busy={busy} onSubmit={event => { event.preventDefault(); event.stopPropagation(); void apply() }}
          onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }}>
          <div ref={body} className="quest-schedule-body" role="region" aria-label={`${label} schedule`} tabIndex={0}>
            <h3>{label}</h3>
            <span className="sr-only" role="status">{busy ? 'Saving schedule.' : ''}</span>
            <div className="quest-schedule-presets">
              {questSchedulePresets(kind, timeZone).map(preset => <Button key={preset.label} type="button" variant="ghost" size="sm" disabled={busy || retryOnly}
                onClick={() => { setDraft(preset.value); setError(null); setInvalid(false) }}>{preset.label}</Button>)}
          </div>
          <DateTimeField value={draft} onValueChange={next => { setDraft(next); setError(null); setInvalid(false) }} ariaLabel={fieldLabel}
            disabled={busy || retryOnly} timeZone={timeZone} invalid={invalid} describedBy={error ? errorId : undefined} />
          {error && <p id={errorId} role="alert" className="quest-inline-error">{error}</p>}
          </div>
          <div className="quest-schedule-actions">
            {allowClear && <Button type="button" variant="ghost" size="sm" disabled={busy || retryOnly} onClick={() => { setDraft(''); setError(null); setInvalid(false) }}>Clear</Button>}
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => changeOpen(false)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy} aria-describedby={error ? errorId : undefined}>
              <span className="quest-schedule-busy">{busy && <LoaderCircle size={14} aria-hidden="true" />}</span>Apply
            </Button>
          </div>
        </form>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
