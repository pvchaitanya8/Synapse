import { useEffect, useMemo, useState } from 'react'
import { useCalendarStore, type CalendarRecurrenceEditMode } from '../store/calendarStore'
import type { CalendarEvent } from '../types/workspace'
import ConfirmDialog from './ConfirmDialog'

type PendingEventDelete =
  | { type: 'reminder'; reminderId: string; label: string; eventTitle: string }
  | { type: 'event'; eventId: string; eventTitle: string }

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

function toDatetimeLocalValue(isoStr: string): string {
  const date = new Date(isoStr)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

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

export default function EventDetailPanel() {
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
    mode: CalendarRecurrenceEditMode
  }>({ eventId: null, mode: 'all' })
  const [pendingDelete, setPendingDelete] = useState<PendingEventDelete | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const activeEvent = useMemo(
    () => events.find((event) => event.id === activeEventId) ?? null,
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
    void loadEventReminders(activeEventId)
  }, [activeEventId, loadEventReminders])

  if (!activeEvent) {
    return null
  }

  const recurrenceEditMode = recurrenceEditDraft.eventId === activeEvent.id ? recurrenceEditDraft.mode : 'all'

  const persistEvent = async (updates: Partial<CalendarEvent>) => {
    await updateEvent(
      { ...activeEvent, ...updates },
      activeEvent.recurrence_rule ? recurrenceEditMode : 'all',
      activeOccurrenceStart ?? activeEvent.start_time,
    )
  }

  const confirmDelete = async () => {
    if (!pendingDelete) return
    setIsDeleting(true)
    try {
      if (pendingDelete.type === 'reminder') {
        await deleteEventReminder(pendingDelete.reminderId)
      } else {
        await deleteEvent(pendingDelete.eventId)
        setActiveEventId(null)
      }
      setPendingDelete(null)
    } finally {
      setIsDeleting(false)
    }
  }

  const pendingDeleteTitle =
    pendingDelete?.type === 'event'
      ? `Delete "${pendingDelete.eventTitle}"?`
      : 'Delete event reminder?'
  const pendingDeleteBody =
    pendingDelete?.type === 'event'
      ? 'This calendar event will be removed from the schedule.'
      : pendingDelete
        ? `This will remove the ${pendingDelete.label} reminder from "${pendingDelete.eventTitle}".`
        : ''

  return (
    <aside className="h-full w-full border-l border-[var(--border-subtle)] bg-[var(--bg-surface-1)] transition-transform" style={{ transition: 'transform var(--transition-base)' }}>
      <div className="flex h-full flex-col overflow-y-auto p-4">
        <button
          className="mb-3 self-start rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
          style={{ transition: 'color var(--transition-fast), background-color var(--transition-fast)' }}
          onClick={() => setActiveEventId(null)}
        >
          Close
        </button>

        <input
          className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-base font-semibold text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          defaultValue={activeEvent.title}
          key={activeEvent.id}
          onBlur={(event) => {
            const title = event.target.value.trim()
            if (title && title !== activeEvent.title) {
              void persistEvent({ title })
            } else {
              event.target.value = activeEvent.title
            }
          }}
        />

        <div className="mt-4 grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Start
            <input
              type="datetime-local"
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
              value={toDatetimeLocalValue(activeEvent.start_time)}
              onChange={(event) => {
                const iso = new Date(event.target.value).toISOString()
                void persistEvent({ start_time: iso })
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            End
            <input
              type="datetime-local"
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
              value={toDatetimeLocalValue(activeEvent.end_time)}
              onChange={(event) => {
                const iso = new Date(event.target.value).toISOString()
                void persistEvent({ end_time: iso })
              }}
            />
          </label>
        </div>

        <label className="mt-3 flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <input
            type="checkbox"
            className="accent-[var(--accent-blue-bright)]"
            checked={activeEvent.is_all_day}
            onChange={(event) => void persistEvent({ is_all_day: event.target.checked })}
          />
          All day
        </label>

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Timezone
          <input
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            defaultValue={activeEvent.timezone}
            key={`tz-${activeEvent.id}`}
            onBlur={(event) => {
              const timezone = event.target.value.trim() || 'UTC'
              if (timezone !== activeEvent.timezone) {
                void persistEvent({ timezone })
              }
            }}
          />
        </label>

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Location
          <input
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            defaultValue={activeEvent.location ?? ''}
            key={`loc-${activeEvent.id}`}
            onBlur={(event) => {
              const location = event.target.value.trim() || null
              if (location !== activeEvent.location) {
                void persistEvent({ location })
              }
            }}
          />
        </label>

        <section className="mt-4">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Repeat
            <select
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
              value={recurrencePresetValue(activeEvent.recurrence_rule)}
              onChange={(event) => {
                const recurrenceRule = event.target.value === 'custom' ? activeEvent.recurrence_rule : event.target.value || null
                void persistEvent({ recurrence_rule: recurrenceRule })
              }}
            >
              {RECURRENCE_PRESETS.map((preset) => (
                <option key={preset.label} value={preset.value}>
                  {preset.label}
                </option>
              ))}
              {activeEvent.recurrence_rule &&
              !RECURRENCE_PRESETS.some((preset) => preset.value === activeEvent.recurrence_rule) ? (
                <option value="custom">Custom rule</option>
              ) : null}
            </select>
          </label>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">{recurrenceLabel(activeEvent.recurrence_rule)}</p>

          {activeEvent.recurrence_rule ? (
            <label className="mt-3 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
              Edit
              <select
                className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                value={recurrenceEditMode}
                onChange={(event) =>
                  setRecurrenceEditDraft({
                    eventId: activeEvent.id,
                    mode: event.target.value as CalendarRecurrenceEditMode,
                  })
                }
              >
                {RECURRENCE_EDIT_MODES.map((mode) => (
                  <option key={mode.value} value={mode.value}>
                    {mode.label}
                  </option>
                ))}
              </select>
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
          <textarea
            className="min-h-28 rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            defaultValue={activeEvent.description ?? ''}
            key={`desc-${activeEvent.id}`}
            onBlur={(event) => {
              const description = event.target.value.trim() || null
              if (description !== activeEvent.description) {
                void persistEvent({ description })
              }
            }}
          />
        </label>

        <section className="mt-5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Reminders</h3>
          <div className="flex flex-col gap-2">
            {reminders.map((reminder) => (
              <div
                key={reminder.id}
                className="flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)]"
              >
                <span className="text-[var(--text-primary)]">Reminder: {formatReminderOffset(reminder.offset_minutes)}</span>
                <button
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
                  className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)]"
                  style={{ transition: 'color var(--transition-fast), border-color var(--transition-fast)' }}
                  onClick={() => void addEventReminder(activeEvent.id, preset.minutes)}
                >
                  + {preset.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <button
          className="mt-6 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-3 py-2 text-sm text-[var(--color-danger)] transition-colors hover:bg-[var(--bg-surface-2)]"
          style={{ backgroundColor: 'color-mix(in srgb, var(--color-danger) 15%, transparent)', transition: 'background-color var(--transition-fast)' }}
          onClick={() => setPendingDelete({ type: 'event', eventId: activeEvent.id, eventTitle: activeEvent.title })}
        >
          Delete Event
        </button>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          title={pendingDeleteTitle}
          body={pendingDeleteBody}
          confirmLabel="Delete"
          isDanger
          isBusy={isDeleting}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </aside>
  )
}
