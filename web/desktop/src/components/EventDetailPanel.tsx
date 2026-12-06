import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { recurrenceDeleteBaseline, recurrenceExceptionIdentity, useCalendarStore, type CalendarRecurrenceEditMode, type RecurrenceDeleteBaseline } from '../store/calendarStore'
import type { CalendarEvent } from '../types/workspace'
import ConfirmDialog from './ConfirmDialog'
import { BellPlus, Check, LoaderCircle, RefreshCw, Trash2, X } from './ui/icons'
import DateField from './ui/DateField'
import DateTimeField from './ui/DateTimeField'
import ChoiceField from './ui/Select'
import MultilineField from './ui/Textarea'
import { dateKeyAt, dateTimeLocalValue, exceptionFor, resolveCalendarSchedule, supportedTimeZones } from '../utils/calendarModel'
import CalendarOffsetChoice from './CalendarOffsetChoice'
import { occurrenceEnd } from '../utils/calendarRecurrence'
import { isDesktop } from '../platform/runtime'
import { workspaceNavigationGuard, workspaceSessionGuard } from '../store/workspaceMutation'
import { useWorkspaceStore } from '../store/workspaceStore'

type PendingEventDelete =
  | { type: 'reminder'; reminderId: string; label: string; eventTitle: string }
  | { type: 'event'; eventId: string; eventTitle: string; mode: CalendarRecurrenceEditMode; occurrenceStart: string; recurring: boolean; customized: boolean; baseline?: RecurrenceDeleteBaseline }

type RecurringEdit = {
  event: CalendarEvent
  fields: Partial<CalendarEvent>
  mode: CalendarRecurrenceEditMode
  slot: string
  selection: string | null
  exceptions: string
  settle: (saved: boolean) => void
  guard: () => void
  hasSelection: () => boolean
}

const EVENT_COLORS = [
  'var(--event-color-1)',
  'var(--event-color-2)',
  'var(--event-color-3)',
  'var(--event-color-4)',
  'var(--event-color-5)',
  'var(--event-color-6)',
  'var(--event-color-7)',
  'var(--event-color-8)',
]

const EVENT_CATEGORIES = [
  { label: 'Focus', color: EVENT_COLORS[0] },
  { label: 'Planning', color: EVENT_COLORS[1] },
  { label: 'Personal', color: EVENT_COLORS[2] },
  { label: 'Health', color: EVENT_COLORS[3] },
  { label: 'Learning', color: EVENT_COLORS[4] },
  { label: 'Social', color: EVENT_COLORS[5] },
  { label: 'Travel', color: EVENT_COLORS[6] },
  { label: 'Admin', color: EVENT_COLORS[7] },
]

const REMINDER_PRESETS = [
  { label: '5 min before', minutes: 5 },
  { label: '15 min before', minutes: 15 },
  { label: '30 min before', minutes: 30 },
  { label: '1 hour before', minutes: 60 },
  { label: '1 day before', minutes: 1440 },
]

const RECURRENCE_PRESETS = [
  { label: 'Does not repeat', value: '' },
  { label: 'Daily', value: 'FREQ=DAILY;INTERVAL=1' },
  { label: 'Weekly', value: 'FREQ=WEEKLY;INTERVAL=1' },
  { label: 'Monthly', value: 'FREQ=MONTHLY;INTERVAL=1' },
  { label: 'Weekdays', value: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
]

const RECURRENCE_EDIT_MODES: Array<{ label: string; value: CalendarRecurrenceEditMode }> = [
  { label: 'This event', value: 'this' },
  { label: 'This and future events', value: 'this_and_future' },
  { label: 'All events', value: 'all' },
]

function recurrencePresetValue(rule: string | null): string {
  if (!rule) {
    return ''
  }
  return RECURRENCE_PRESETS.some((preset) => preset.value === rule) ? rule : 'custom'
}

function recurrenceLabel(rule: string | null): string {
  const preset = RECURRENCE_PRESETS.find((item) => item.value === (rule ?? ''))
  if (preset) {
    return preset.label
  }
  return rule ? `Custom: ${rule}` : 'Does not repeat'
}

function eventReviewFields(pending: RecurringEdit) {
  const { event, fields, mode, slot } = pending
  const timestamp = (value: string, zone: string) => dateTimeLocalValue(value, zone).replace('T', ' ') + ' · ' + new Date(value).toISOString()
  return [
    ['Event', event.title],
    ['Scope', RECURRENCE_EDIT_MODES.find(choice => choice.value === mode)?.label],
    ['Original occurrence', timestamp(slot, event.timezone)],
    ['New title', fields.title],
    ['Starts', fields.start_time ? timestamp(fields.start_time, fields.timezone ?? event.timezone) : undefined],
    ['Ends', fields.end_time ? timestamp(fields.end_time, fields.timezone ?? event.timezone) : undefined],
    ['Time zone', fields.timezone ?? (fields.start_time || fields.end_time ? event.timezone : undefined)],
    ['Schedule type', fields.is_all_day === undefined ? undefined : fields.is_all_day ? 'All day' : 'Timed'],
    ['Repeat', fields.recurrence_rule === undefined ? undefined : recurrenceLabel(fields.recurrence_rule)],
    ['Category', fields.color === undefined ? undefined : categoryLabelForColor(fields.color)],
    ['Location', fields.location === undefined ? undefined : fields.location || 'None'],
    ['Description', fields.description === undefined ? undefined : fields.description || 'None'],
    ['AI access', fields.exclude_from_ai === undefined ? undefined : fields.exclude_from_ai ? 'Excluded' : 'Eligible with a grant'],
  ].filter(([, value]) => value !== undefined)
}

function formatReminderOffset(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min before`
  }
  if (minutes < 1440) {
    const hours = minutes / 60
    return `${hours} hour${hours > 1 ? 's' : ''} before`
  }
  const days = minutes / 1440
  return `${days} day${days > 1 ? 's' : ''} before`
}

function categoryLabelForColor(color: string | null): string {
  return EVENT_CATEGORIES.find((category) => category.color === color)?.label ?? 'Default'
}

function scheduleFields(event: CalendarEvent) {
  return {
    starts: dateTimeLocalValue(event.start_time, event.timezone),
    ends: dateTimeLocalValue(event.is_all_day ? new Date(Date.parse(event.end_time) - 1).toISOString() : event.end_time, event.timezone),
    allDay: event.is_all_day,
  }
}

function EventSchedule({ event, busy, onSave, onDirtyChange }: { event: CalendarEvent; busy: boolean; onSave: (updates: Partial<CalendarEvent>) => Promise<boolean>; onDirtyChange: (eventId: string, dirty: boolean) => void }) {
  const [base, setBase] = useState(event)
  const [fields, setFields] = useState(() => scheduleFields(event))
  const [startOffset, setStartOffset] = useState<string | null>(null)
  const [endOffset, setEndOffset] = useState<string | null>(null)
  const original = scheduleFields(base)
  const dirty = fields.starts !== original.starts || fields.ends !== original.ends || fields.allDay !== original.allDay
    || startOffset !== null || endOffset !== null
  const changedElsewhere = event.start_time !== base.start_time || event.end_time !== base.end_time || event.is_all_day !== base.is_all_day || event.timezone !== base.timezone
  const startChoice = startOffset ?? (fields.starts === original.starts && !original.allDay ? base.start_time : null)
  const endChoice = endOffset ?? (fields.ends === original.ends && !original.allDay ? base.end_time : null)
  const schedule = resolveCalendarSchedule(fields.starts, fields.ends, base.timezone, fields.allDay,
    { start: startChoice, end: endChoice })
  const [resetRequested, setResetRequested] = useState(false)
  const reset = () => {
    setBase(event); setFields(scheduleFields(event)); setStartOffset(null); setEndOffset(null); setResetRequested(false)
  }

  useEffect(() => { onDirtyChange(event.id, dirty) }, [dirty, event.id, onDirtyChange])
  useEffect(() => {
    if (!dirty) return
    const warn = (unload: BeforeUnloadEvent) => { unload.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  return <section className="event-schedule-editor" aria-label="Event schedule">
    <form noValidate onSubmit={async submission => {
      submission.preventDefault()
      if (!dirty || busy || changedElsewhere || schedule.error !== null) return
      const next = { start_time: schedule.start, end_time: schedule.end, is_all_day: fields.allDay }
      if (await onSave(next)) { setBase({ ...event, ...next }); setStartOffset(null); setEndOffset(null) }
    }}>
      {fields.allDay ? <>
        <DateField ariaLabel="Event starts date" value={fields.starts.split('T')[0]} timeZone={base.timezone} disabled={busy} onValueChange={date => setFields(current => ({ ...current, starts: `${date}T00:00` }))} />
        <DateField ariaLabel="Event last day" value={fields.ends.split('T')[0]} timeZone={base.timezone} disabled={busy} onValueChange={date => setFields(current => ({ ...current, ends: `${date}T23:59` }))} />
        <small>Includes the last day. {base.timezone}</small>
      </> : <>
        <DateTimeField ariaLabel="Event starts" value={fields.starts} timeZone={base.timezone} disabled={busy}
          onValueChange={starts => { setFields(current => ({ ...current, starts })); setStartOffset(null) }} />
        <CalendarOffsetChoice label="Event start time" local={fields.starts} timeZone={base.timezone} value={startChoice} disabled={busy} onChange={setStartOffset} />
        <DateTimeField ariaLabel="Event ends" value={fields.ends} timeZone={base.timezone} disabled={busy}
          onValueChange={ends => { setFields(current => ({ ...current, ends })); setEndOffset(null) }} />
        <CalendarOffsetChoice label="Event end time" local={fields.ends} timeZone={base.timezone} value={endChoice} disabled={busy} onChange={setEndOffset} />
      </>}
      <label className="calendar-check-row"><input type="checkbox" checked={fields.allDay} disabled={busy} onChange={change => setFields(current => ({ ...current, allDay: change.target.checked }))} />All day</label>
      {schedule.error && <p className="calendar-form-error" role="status">{schedule.error}</p>}
      {changedElsewhere && <p className="calendar-form-error" role="status">The saved schedule changed. Reset to the saved schedule before editing it.</p>}
      <div className="event-schedule-actions">
        <button type="button" className="calendar-secondary-button" disabled={busy || (!dirty && !changedElsewhere)} onClick={() => dirty ? setResetRequested(true) : reset()}><RefreshCw size={14} /> Reset schedule</button>
        <button type="submit" className="calendar-primary-button calendar-save-button" aria-label="Save schedule" aria-busy={busy} disabled={!dirty || busy || Boolean(schedule.error) || changedElsewhere}>
          <span className={busy ? 'calendar-save-label is-busy' : 'calendar-save-label'}><Check size={14} /> Save schedule</span>
          {busy && <LoaderCircle size={16} className="calendar-save-spinner" aria-hidden="true" />}
        </button>
      </div>
    </form>
    {resetRequested && <ConfirmDialog title="Discard schedule changes?" body="Your unsaved schedule edits will be discarded. The saved event will not change." confirmLabel="Discard changes" onConfirm={reset} onCancel={() => setResetRequested(false)} />}
  </section>
}

export default function EventDetailPanel({ closeButtonRef }: { closeButtonRef?: Ref<HTMLButtonElement> }) {
  const events = useCalendarStore((state) => state.events)
  const eventReminders = useCalendarStore((state) => state.eventReminders)
  const activeEventId = useCalendarStore((state) => state.activeEventId)
  const activeOccurrenceStart = useCalendarStore((state) => state.activeOccurrenceStart)
  const setActiveEventId = useCalendarStore((state) => state.setActiveEventId)
  const updateEvent = useCalendarStore((state) => state.updateEvent)
  const deleteEvent = useCalendarStore((state) => state.deleteEvent)
  const loadEventReminders = useCalendarStore((state) => state.loadEventReminders)
  const addEventReminder = useCalendarStore((state) => state.addEventReminder)
  const deleteEventReminder = useCalendarStore((state) => state.deleteEventReminder)
  const [recurrenceEditDraft, setRecurrenceEditDraft] = useState<{
    eventId: string | null
    occurrenceStart: string | null
    mode: CalendarRecurrenceEditMode
  }>({ eventId: null, occurrenceStart: null, mode: 'all' })
  const [pendingDelete, setPendingDelete] = useState<PendingEventDelete | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isUpdating, setIsUpdating] = useState(false)
  const [isAddingReminder, setIsAddingReminder] = useState(false)
  const operationBusy = useRef(false)
  const [editReview, setEditReview] = useState<RecurringEdit | null>(null)
  const editOwner = useRef<RecurringEdit | null>(null)
  useEffect(() => () => { editOwner.current?.settle(false); editOwner.current = null }, [])
  const reminderIdentity = useRef<{ eventId: string; minutes: number; id: string; createdAt: string } | null>(null)
  const [reminderError, setReminderError] = useState<string | null>(null)
  const [scheduleDirty, setScheduleDirty] = useState<{ eventId: string; dirty: boolean } | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const onScheduleDirtyChange = useCallback((eventId: string, dirty: boolean) => setScheduleDirty({ eventId, dirty }), [])
  const [actionError, setActionError] = useState<string | null>(null)
  const timeZones = useMemo(() => supportedTimeZones(), [])

  const activeEvent = useMemo(
    () => events.find((event) => event.id === activeEventId && !event.is_deleted) ?? null,
    [events, activeEventId],
  )

  const reminders = useMemo(
    () =>
      eventReminders
        .filter((reminder) => reminder.event_id === activeEventId)
        .slice()
        .sort((a, b) => a.offset_minutes - b.offset_minutes),
    [eventReminders, activeEventId],
  )

  useEffect(() => {
    if (!activeEventId) {
      return
    }
    let cancelled = false
    setReminderError(null)
    void loadEventReminders(activeEventId).catch(error => {
      if (!cancelled) setReminderError(error instanceof Error ? error.message : 'Reminders could not be loaded.')
    })
    return () => { cancelled = true }
  }, [activeEventId, loadEventReminders])

  if (!activeEvent) {
    return null
  }

  const recurrenceEditMode = recurrenceEditDraft.eventId === activeEvent.id && recurrenceEditDraft.occurrenceStart === activeOccurrenceStart
    ? recurrenceEditDraft.mode
    : activeEvent.recurrence_rule && activeOccurrenceStart ? 'this' : 'all'
  const scheduleEvent = activeEvent.recurrence_rule && recurrenceEditMode !== 'all' && activeOccurrenceStart
    ? { ...activeEvent, start_time: activeOccurrenceStart, end_time: occurrenceEnd(activeEvent, activeOccurrenceStart) }
    : activeEvent

  const writeEvent = async (event: CalendarEvent, fields: Partial<CalendarEvent>,
    mode: CalendarRecurrenceEditMode, slot: string, exceptions?: string) => {
    if (operationBusy.current) return false
    operationBusy.current = true
    setIsUpdating(true)
    try {
      setActionError(null)
      const edited = { ...event, ...fields }
      const bound = (value: string | undefined) => value && edited.is_all_day ? dateKeyAt(value, edited.timezone) : value
      await updateEvent(edited, mode, slot, exceptions,
        { start_time: bound(fields.start_time), end_time: bound(fields.end_time) })
      return true
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The event could not be updated.')
      return false
    } finally {
      operationBusy.current = false
      setIsUpdating(false)
    }
  }

  const persistEvent = (fields: Partial<CalendarEvent>) => {
    if (operationBusy.current || editOwner.current) return Promise.resolve(false)
    const mode = activeEvent.recurrence_rule ? recurrenceEditMode : 'all'
    const exception = exceptionFor(activeEvent)
    const slot = exception?.occurrenceStart ?? activeOccurrenceStart ?? activeEvent.start_time
    if (isDesktop() || (!activeEvent.recurrence_rule && !exception)) return writeEvent(activeEvent, fields, mode, slot)
    return new Promise<boolean>(settle => {
      const review: RecurringEdit = {
        event: activeEvent, fields, mode: exception ? 'this' : mode, slot,
        selection: activeOccurrenceStart, settle, guard: workspaceSessionGuard(), hasSelection: workspaceNavigationGuard(),
        exceptions: recurrenceExceptionIdentity(activeEvent, useCalendarStore.getState().events),
      }
      editOwner.current = review
      setEditReview(review)
    })
  }

  const finishEditReview = async (apply: boolean) => {
    const review = editOwner.current
    if (!review || operationBusy.current) return
    let saved = false
    try {
      if (apply) {
        review.guard()
        const latest = useCalendarStore.getState()
        const event = latest.events.find(row => row.id === review.event.id && !row.is_deleted)
        if (!review.hasSelection() || useWorkspaceStore.getState().activeVaultId !== review.event.vault_id ||
          !event || event.hlc_timestamp !== review.event.hlc_timestamp ||
          latest.activeEventId !== event.id || latest.activeOccurrenceStart !== review.selection) {
          setActionError('The saved event or selected occurrence changed. Reopen it to review your changes.')
        } else saved = await writeEvent(event, review.fields, review.mode, review.slot, review.exceptions)
      }
    } catch {
      // The workspace protection boundary retires the preview.
    } finally {
      if (editOwner.current === review) {
        editOwner.current = null
        setEditReview(null)
      }
      review.settle(saved)
    }
  }

  const addReminder = async (minutes: number) => {
    if (operationBusy.current) return
    operationBusy.current = true
    setIsAddingReminder(true)
    setReminderError(null)
    const pending = reminderIdentity.current
    const identity = pending?.eventId === activeEvent.id && pending.minutes === minutes ? pending : {
      eventId: activeEvent.id, minutes, id: crypto.randomUUID(), createdAt: new Date().toISOString(),
    }
    reminderIdentity.current = identity
    try {
      await addEventReminder(activeEvent.id, minutes, identity)
      reminderIdentity.current = null
    } catch (error) {
      setReminderError(error instanceof Error ? error.message : 'The reminder could not be saved. Try again.')
    } finally {
      operationBusy.current = false
      setIsAddingReminder(false)
    }
  }

  const confirmDelete = async () => {
    if (!pendingDelete || operationBusy.current) return
    operationBusy.current = true
    setIsDeleting(true)
    setActionError(null)
    try {
      if (pendingDelete.type === 'reminder') {
        await deleteEventReminder(pendingDelete.reminderId)
      } else {
        await deleteEvent(pendingDelete.eventId, pendingDelete.mode, pendingDelete.occurrenceStart, pendingDelete.baseline)
      }
      setPendingDelete(null)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The item could not be deleted. Try again.')
    } finally {
      operationBusy.current = false
      setIsDeleting(false)
    }
  }

  const pendingDeleteTitle =
    pendingDelete?.type === 'event'
      ? `Delete "${pendingDelete.eventTitle}"?`
      : 'Delete event reminder?'
  const pendingDeleteBody =
    pendingDelete?.type === 'event'
      ? `${pendingDelete.recurring ? pendingDelete.mode === 'this' ? 'Only the selected occurrence will be removed.' : pendingDelete.mode === 'this_and_future' ? 'The selected occurrence and all later occurrences will be removed.' : 'The entire recurring series, including customized occurrences, will be removed.' : 'This calendar event will be removed from the schedule.'} ${scheduleDirty?.dirty ? 'Unsaved schedule edits will be discarded.' : ''}`
      : pendingDelete
        ? `This will remove the ${pendingDelete.label} reminder from "${pendingDelete.eventTitle}".`
        : ''

  return (
    <aside aria-label="Event details" aria-busy={isUpdating || isDeleting || isAddingReminder} className="h-full w-full border-l border-[var(--border-subtle)] bg-[var(--bg-surface-1)] transition-transform" style={{ transition: 'transform var(--transition-base)' }}>
      <div className="flex h-full flex-col overflow-y-auto p-4">
        <button
          ref={closeButtonRef}
          className="mb-3 inline-flex h-8 w-8 items-center justify-center self-end rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]"
          style={{ transition: 'color var(--transition-fast), background-color var(--transition-fast)' }}
          onClick={() => scheduleDirty?.eventId === activeEvent.id && scheduleDirty.dirty ? setConfirmClose(true) : setActiveEventId(null)}
          aria-label="Close event details"
          title="Close event details"
          disabled={isUpdating || isDeleting || isAddingReminder}
        >
          <X size={17} />
        </button>

        {actionError ? <div className="mb-3 rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[var(--danger-surface)] px-3 py-2 text-xs text-[var(--color-danger)]" role="alert">{actionError}</div> : null}

        <input
          aria-label="Event title"
          disabled={isUpdating || isDeleting || isAddingReminder}
          className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-base font-semibold text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          defaultValue={activeEvent.title}
          key={activeEvent.id}
          onBlur={(event) => {
            const title = event.target.value.trim()
            if (title && title !== activeEvent.title) {
              const input = event.currentTarget
              void persistEvent({ title }).then(saved => { if (!saved && input.isConnected) input.value = activeEvent.title })
            } else {
              event.target.value = activeEvent.title
            }
          }}
        />

        <EventSchedule key={`schedule-${activeEvent.id}-${recurrenceEditMode}-${activeOccurrenceStart}`} event={scheduleEvent} busy={isUpdating || isDeleting || isAddingReminder} onSave={persistEvent} onDirtyChange={onScheduleDirtyChange} />

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Timezone
          <input
            list="calendar-event-timezones"
            disabled={isUpdating || isDeleting || isAddingReminder}
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            defaultValue={activeEvent.timezone}
            key={`tz-${activeEvent.id}`}
            onBlur={(event) => {
              const requested = event.target.value.trim() || 'UTC'
              const timezone = timeZones.includes(requested) || requested === 'UTC' ? requested : activeEvent.timezone
              if (timezone !== requested) {
                event.target.value = activeEvent.timezone
                setActionError('Choose a valid IANA timezone.')
                return
              }
              if (timezone !== activeEvent.timezone) {
                const input = event.currentTarget
                void persistEvent({ timezone }).then(saved => { if (!saved && input.isConnected) input.value = activeEvent.timezone })
              }
            }}
          />
          <datalist id="calendar-event-timezones">{timeZones.map((timeZone) => <option key={timeZone} value={timeZone} />)}</datalist>
        </label>

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Location
          <input
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            defaultValue={activeEvent.location ?? ''}
            key={`loc-${activeEvent.id}`}
            disabled={isUpdating || isDeleting || isAddingReminder}
            onBlur={(event) => {
              const location = event.target.value.trim() || null
              if (location !== activeEvent.location) {
                const input = event.currentTarget
                void persistEvent({ location }).then(saved => { if (!saved && input.isConnected) input.value = activeEvent.location ?? '' })
              }
            }}
          />
        </label>

        <section className="mt-4">
          {!exceptionFor(activeEvent) && <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Repeat
            <ChoiceField ariaLabel="Event repeat"
              disabled={isUpdating || isDeleting || isAddingReminder || (!isDesktop() && Boolean(activeEvent.recurrence_rule) && recurrenceEditMode === 'this')}
              value={recurrencePresetValue(activeEvent.recurrence_rule) || 'none'}
              onValueChange={(value) => {
                const recurrenceRule = value === 'custom' ? activeEvent.recurrence_rule : value === 'none' ? null : value
                void persistEvent({ recurrence_rule: recurrenceRule })
              }}
              options={[...RECURRENCE_PRESETS.map(preset => ({ label: preset.label, value: preset.value || 'none' })), ...(recurrencePresetValue(activeEvent.recurrence_rule) === 'custom' ? [{ label: 'Custom rule', value: 'custom' }] : [])]}
            />
          </label>}
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{exceptionFor(activeEvent)
            ? 'Customized occurrence' : recurrenceLabel(activeEvent.recurrence_rule)}</p>

          {activeEvent.recurrence_rule ? (
            <label className="mt-3 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
              Edit
              <ChoiceField ariaLabel="Recurrence edit scope"
                disabled={isUpdating || isDeleting || isAddingReminder || (scheduleDirty?.eventId === activeEvent.id && scheduleDirty.dirty)}
                value={recurrenceEditMode}
                onValueChange={(value) =>
                  setRecurrenceEditDraft({
                    eventId: activeEvent.id,
                    occurrenceStart: activeOccurrenceStart,
                    mode: value,
                  })
                }
                options={RECURRENCE_EDIT_MODES}
              />
            </label>
          ) : null}
        </section>

        <div className="mt-4">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--text-muted)]">Category</span>
            <span className="text-xs text-[var(--text-secondary)]">{categoryLabelForColor(activeEvent.color)}</span>
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-2">
            {EVENT_CATEGORIES.map((category) => (
              <button
                key={category.label}
                disabled={isUpdating || isDeleting || isAddingReminder}
                aria-pressed={activeEvent.color === category.color}
                className={`flex items-center gap-2 rounded-[var(--radius-sm)] border px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-surface-2)] ${
                  activeEvent.color === category.color
                    ? 'border-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                    : 'border-[var(--border-input)] text-[var(--text-secondary)]'
                }`}
                style={{ transition: 'background-color var(--transition-fast), border-color var(--transition-fast)' }}
                onClick={() => void persistEvent({ color: category.color })}
              >
                <span className="h-3 w-3 flex-shrink-0 rounded-full" style={{ backgroundColor: category.color }} />
                <span className="truncate">{category.label}</span>
              </button>
            ))}
            <button
              disabled={isUpdating || isDeleting || isAddingReminder}
              aria-pressed={activeEvent.color === null}
              className={`flex items-center gap-2 rounded-[var(--radius-sm)] border px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-surface-2)] ${
                activeEvent.color === null
                  ? 'border-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                  : 'border-[var(--border-input)] text-[var(--text-secondary)]'
              }`}
              style={{ transition: 'background-color var(--transition-fast), border-color var(--transition-fast)' }}
              onClick={() => void persistEvent({ color: null })}
            >
              <span className="h-3 w-3 flex-shrink-0 rounded-full border border-[var(--border-input)] bg-[var(--bg-surface-2)]" />
              <span className="truncate">Default</span>
            </button>
          </div>
        </div>

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Description
          <MultilineField
            disabled={isUpdating || isDeleting || isAddingReminder}
            className="min-h-28 rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            defaultValue={activeEvent.description ?? ''}
            key={`desc-${activeEvent.id}`}
            onBlur={(event) => {
              const description = event.target.value.trim() || null
              if (description !== activeEvent.description) {
                const input = event.currentTarget
                void persistEvent({ description }).then(saved => { if (!saved && input.isConnected) input.value = activeEvent.description ?? '' })
              }
            }}
          />
        </label>

        <section className="mt-5">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Reminders</h2>
          <div className="flex flex-col gap-2">
            {reminders.map((reminder) => (
              <div
                key={reminder.id}
                className="flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)]"
              >
                <span className="text-[var(--text-primary)]">Reminder: {formatReminderOffset(reminder.offset_minutes)}</span>
                <button
                  disabled={isUpdating || isDeleting || isAddingReminder}
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-1)] hover:text-[var(--color-danger)]"
                  style={{ transition: 'color var(--transition-fast), background-color var(--transition-fast)' }}
                  onClick={() =>
                    setPendingDelete({
                      type: 'reminder',
                      reminderId: reminder.id,
                      label: formatReminderOffset(reminder.offset_minutes),
                      eventTitle: activeEvent.title,
                    })
                  }
                >
                  Delete
                </button>
              </div>
            ))}

            <div className="flex flex-wrap gap-1.5">
              {REMINDER_PRESETS.map((preset) => (
                <button
                  key={preset.minutes}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)]"
                  style={{ transition: 'color var(--transition-fast), border-color var(--transition-fast)' }}
                  disabled={isUpdating || isDeleting || isAddingReminder || reminders.some(reminder => reminder.offset_minutes === preset.minutes)}
                  onClick={() => void addReminder(preset.minutes)}
                >
                  <BellPlus size={12} /> {preset.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        {reminderError && <div role="alert" className="calendar-form-error">{reminderError}<button type="button" className="calendar-secondary-button" disabled={isUpdating || isDeleting || isAddingReminder} onClick={() => {
          setReminderError(null)
          void loadEventReminders(activeEvent.id).catch(error => setReminderError(error instanceof Error ? error.message : 'Reminders could not be loaded.'))
        }}>Reload reminders</button></div>}

        <button
          className="mt-6 inline-flex items-center justify-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-3 py-2 text-sm text-[var(--color-danger)] transition-colors hover:bg-[var(--bg-surface-2)]"
          style={{ backgroundColor: 'color-mix(in srgb, var(--color-danger) 15%, transparent)', transition: 'background-color var(--transition-fast)' }}
          onClick={() => {
            const exception = exceptionFor(activeEvent)
            const recurring = Boolean(activeEvent.recurrence_rule || exception)
            const baseline = isDesktop() ? undefined : recurrenceDeleteBaseline(activeEvent, useCalendarStore.getState().events)
            setPendingDelete({ type: 'event', eventId: activeEvent.id, eventTitle: activeEvent.title,
              recurring, customized: Boolean(exception), baseline, mode: recurring ? 'this' : 'all',
              occurrenceStart: exception?.occurrenceStart ?? activeOccurrenceStart ?? activeEvent.start_time })
          }}
          disabled={isUpdating || isDeleting || isAddingReminder}
        >
          <Trash2 size={15} /> Delete event
        </button>
      </div>

      {editReview && <ConfirmDialog title="Review recurring event change"
        body="Confirm the selected scope and proposed changes." confirmLabel="Apply reviewed change"
        isBusy={isUpdating} onConfirm={() => void finishEditReview(true)} onCancel={() => void finishEditReview(false)}>
        <dl className="calendar-recurrence-summary">
          {eventReviewFields(editReview).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </ConfirmDialog>}
      {confirmClose && <ConfirmDialog title="Discard schedule changes?" body="Your unsaved schedule edits will be discarded. The saved event will not change." confirmLabel="Discard changes" onConfirm={() => { setConfirmClose(false); setActiveEventId(null) }} onCancel={() => setConfirmClose(false)} />}

      {pendingDelete && (
        <ConfirmDialog
          title={pendingDeleteTitle}
          body={pendingDeleteBody}
          confirmLabel="Delete"
          isDanger
          isBusy={isDeleting}
          error={actionError}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        >
          {pendingDelete.type === 'event' && pendingDelete.recurring && !pendingDelete.customized && <ChoiceField ariaLabel="Delete recurrence scope" value={pendingDelete.mode} options={RECURRENCE_EDIT_MODES} layer="dialog" disabled={isDeleting} onValueChange={mode => setPendingDelete(current => current?.type === 'event' ? { ...current, mode } : current)} />}
        </ConfirmDialog>
      )}
    </aside>
  )
}
