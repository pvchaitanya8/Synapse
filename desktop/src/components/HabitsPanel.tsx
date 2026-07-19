import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { CheckIcon, CloseIcon, EditIcon, PlusIcon, TrashIcon } from './icons'
import { useHabitStore } from '../store/habitStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Habit, HabitCompletion } from '../types/workspace'
import ConfirmDialog from './ConfirmDialog'
import { useToast } from './ui/toastContext'

type HabitFrequency = Habit['target_frequency']
type EffectiveFrequency = 'daily' | 'weekly' | 'monthly'

const FREQUENCY_OPTIONS: Array<{ value: HabitFrequency; label: string }> = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'custom', label: 'Custom' },
]

const COLOR_OPTIONS = [
  { value: 'default', label: 'Default', token: 'var(--capture-color-default)' },
  { value: 'red', label: 'Red', token: 'var(--capture-color-red)' },
  { value: 'orange', label: 'Orange', token: 'var(--capture-color-orange)' },
  { value: 'yellow', label: 'Yellow', token: 'var(--capture-color-yellow)' },
  { value: 'green', label: 'Green', token: 'var(--capture-color-green)' },
  { value: 'blue', label: 'Blue', token: 'var(--capture-color-blue)' },
  { value: 'purple', label: 'Purple', token: 'var(--capture-color-purple)' },
  { value: 'pink', label: 'Pink', token: 'var(--capture-color-pink)' },
]

type HabitDraft = {
  name: string
  targetFrequency: HabitFrequency
  targetCount: number
  recurrenceRule: string
  colorKey: string
}

function emptyDraft(): HabitDraft {
  return {
    name: '',
    targetFrequency: 'daily',
    targetCount: 1,
    recurrenceRule: '',
    colorKey: 'default',
  }
}

function dateKeyInTimezone(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  return year && month && day ? `${year}-${month}-${day}` : date.toISOString().slice(0, 10)
}

function isoWeekPeriod(day: string): string {
  const date = new Date(`${day}T12:00:00.000Z`)
  const dayNumber = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNumber)
  const isoYear = date.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${String(isoYear).padStart(4, '0')}-W${String(week).padStart(2, '0')}`
}

function effectiveFrequency(habit: Pick<Habit, 'target_frequency' | 'recurrence_rule'>): EffectiveFrequency {
  if (habit.target_frequency !== 'custom') {
    if (habit.target_frequency === 'weekly') return 'weekly'
    if (habit.target_frequency === 'monthly') return 'monthly'
    return 'daily'
  }

  const freq = habit.recurrence_rule
    ?.split(';')
    .map((part) => part.split('='))
    .find(([key]) => key?.trim().toUpperCase() === 'FREQ')?.[1]
    ?.trim()
    .toUpperCase()

  if (freq === 'WEEKLY') return 'weekly'
  if (freq === 'MONTHLY') return 'monthly'
  return 'daily'
}

function periodKeyForDate(day: string, frequency: EffectiveFrequency): string {
  if (frequency === 'weekly') return isoWeekPeriod(day)
  if (frequency === 'monthly') return day.slice(0, 7)
  return day
}

function currentPeriodKey(habit: Habit): string {
  const today = dateKeyInTimezone(new Date(), habit.timezone)
  return periodKeyForDate(today, effectiveFrequency(habit))
}

function periodProgress(habit: Habit, completions: HabitCompletion[]): number {
  const targetPeriod = currentPeriodKey(habit)
  const frequency = effectiveFrequency(habit)
  const completedDates = new Set(
    completions
      .filter((completion) => !completion.is_deleted)
      .filter((completion) => periodKeyForDate(completion.completed_date, frequency) === targetPeriod)
      .map((completion) => completion.completed_date),
  )
  return completedDates.size
}

function isCompletedToday(habit: Habit, completions: HabitCompletion[]): boolean {
  const today = dateKeyInTimezone(new Date(), habit.timezone)
  return completions.some((completion) => !completion.is_deleted && completion.completed_date === today)
}

function frequencyLabel(habit: Habit): string {
  if (habit.target_frequency === 'custom' && habit.recurrence_rule) {
    const freq = effectiveFrequency(habit)
    return `Custom ${freq}`
  }
  return habit.target_frequency
}

function targetLabel(habit: Habit): string {
  const frequency = effectiveFrequency(habit)
  if (frequency === 'daily') return `${habit.target_count}/day`
  if (frequency === 'weekly') return `${habit.target_count}/week`
  return `${habit.target_count}/month`
}

function colorToken(color: string): string {
  return COLOR_OPTIONS.find((option) => option.value === color)?.token ?? 'var(--capture-color-default)'
}

function draftFromHabit(habit: Habit): HabitDraft {
  return {
    name: habit.name,
    targetFrequency: habit.target_frequency,
    targetCount: habit.target_count,
    recurrenceRule: habit.recurrence_rule ?? '',
    colorKey: habit.color || 'default',
  }
}

function normalizedRecurrenceRule(draft: HabitDraft): string | null {
  if (draft.targetFrequency !== 'custom') return null
  const trimmed = draft.recurrenceRule.trim()
  return trimmed || 'FREQ=DAILY'
}

export default function HabitsPanel() {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const habits = useHabitStore((state) => state.habits)
  const completionsByHabitId = useHabitStore((state) => state.completionsByHabitId)
  const isLoading = useHabitStore((state) => state.isLoading)
  const error = useHabitStore((state) => state.error)
  const loadHabits = useHabitStore((state) => state.loadHabits)
  const loadCompletions = useHabitStore((state) => state.loadCompletions)
  const createHabit = useHabitStore((state) => state.createHabit)
  const updateHabit = useHabitStore((state) => state.updateHabit)
  const deleteHabit = useHabitStore((state) => state.deleteHabit)
  const completeHabit = useHabitStore((state) => state.completeHabit)
  const clearError = useHabitStore((state) => state.clearError)
  const { toast } = useToast()

  const [draft, setDraft] = useState<HabitDraft>(() => emptyDraft())
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<HabitDraft>(() => emptyDraft())
  const [busyHabitId, setBusyHabitId] = useState<string | null>(null)
  const [deleteCandidate, setDeleteCandidate] = useState<Habit | null>(null)

  useEffect(() => {
    if (!activeVaultId) return
    void loadHabits(activeVaultId)
  }, [activeVaultId, loadHabits])

  useEffect(() => {
    habits.forEach((habit) => {
      if (!completionsByHabitId[habit.id]) {
        void loadCompletions(habit.id)
      }
    })
  }, [completionsByHabitId, habits, loadCompletions])

  const visibleHabits = useMemo(
    () =>
      habits
        .filter((habit) => !habit.is_deleted)
        .slice()
        .sort((left, right) => left.created_at.localeCompare(right.created_at)),
    [habits],
  )

  const submitNewHabit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeVaultId) return
    const name = draft.name.trim()
    if (!name) return

    const created = await createHabit(activeVaultId, name, {
      targetFrequency: draft.targetFrequency,
      targetCount: draft.targetCount,
      recurrenceRule: normalizedRecurrenceRule(draft),
      color: draft.colorKey,
    })
    setDraft(emptyDraft())
    void loadCompletions(created.id)
  }

  const startEditing = (habit: Habit) => {
    setEditingHabitId(habit.id)
    setEditDraft(draftFromHabit(habit))
  }

  const cancelEditing = () => {
    setEditingHabitId(null)
    setEditDraft(emptyDraft())
  }

  const submitEdit = async (habitId: string) => {
    const name = editDraft.name.trim()
    if (!name) return

    await updateHabit(habitId, {
      name,
      target_frequency: editDraft.targetFrequency,
      target_count: editDraft.targetCount,
      recurrence_rule: normalizedRecurrenceRule(editDraft),
      color: editDraft.colorKey,
    })
    cancelEditing()
  }

  const handleComplete = async (habit: Habit) => {
    setBusyHabitId(habit.id)
    try {
      await completeHabit(habit.id)
      toast('Habit completed', 'success')
    } catch (completionError) {
      toast(String(completionError), 'error')
    } finally {
      setBusyHabitId(null)
    }
  }

  const handleDelete = async (habit: Habit) => {
    setBusyHabitId(habit.id)
    try {
      await deleteHabit(habit.id)
      if (editingHabitId === habit.id) cancelEditing()
      setDeleteCandidate(null)
    } finally {
      setBusyHabitId(null)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex flex-col gap-4 [border:var(--border-panel)] bg-[var(--bg-surface-1)] p-4 shadow-[var(--shadow-card)] sm:flex-row sm:items-end">
        <div className="flex-1">
          <h2 className="font-[var(--font-ui)] text-lg font-semibold text-[var(--text-primary)]">Habits</h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {visibleHabits.length} active {visibleHabits.length === 1 ? 'routine' : 'routines'}
          </p>
        </div>
        <form className="grid flex-1 gap-2 sm:grid-cols-[minmax(160px,1fr)_120px_88px_112px_44px]" onSubmit={submitNewHabit}>
          <input
            value={draft.name}
            onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            placeholder="New habit"
            className="min-w-0 rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--border-focus)]"
          />
          <select
            value={draft.targetFrequency}
            onChange={(event) =>
              setDraft((current) => ({ ...current, targetFrequency: event.target.value as HabitFrequency }))
            }
            className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          >
            {FREQUENCY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <input
            type="number"
            min={1}
            value={draft.targetCount}
            onChange={(event) =>
              setDraft((current) => ({ ...current, targetCount: Math.max(1, Number(event.target.value) || 1) }))
            }
            className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            aria-label="Target count"
          />
          <select
            value={draft.colorKey}
            onChange={(event) => setDraft((current) => ({ ...current, colorKey: event.target.value }))}
            className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            aria-label="Habit color"
          >
            {COLOR_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={!activeVaultId || !draft.name.trim()}
            className="inline-flex h-10 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-blue-mid)] text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            aria-label="Create habit"
          >
            <PlusIcon size={16} />
          </button>
        </form>
      </div>

      {draft.targetFrequency === 'custom' && (
        <input
          value={draft.recurrenceRule}
          onChange={(event) => setDraft((current) => ({ ...current, recurrenceRule: event.target.value }))}
          placeholder="FREQ=DAILY"
          className="w-full rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--border-focus)]"
        />
      )}

      {error && (
        <div className="flex items-center justify-between rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--color-danger)]">
          <span>{error}</span>
          <button type="button" onClick={clearError} className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {isLoading && visibleHabits.length === 0 ? (
        <div className="rounded-[var(--radius-sm)] [border:var(--border-subtle)] bg-[var(--bg-surface-1)] p-6 text-sm text-[var(--text-secondary)]">
          Loading habits
        </div>
      ) : visibleHabits.length === 0 ? (
        <div className="rounded-[var(--radius-sm)] [border:var(--border-subtle)] bg-[var(--bg-surface-1)] p-6 text-sm text-[var(--text-secondary)]">
          No habits yet
        </div>
      ) : (
        <div className="grid gap-3">
          {visibleHabits.map((habit) => {
            const completions = completionsByHabitId[habit.id] ?? []
            const progress = periodProgress(habit, completions)
            const progressRatio = Math.min(1, progress / Math.max(1, habit.target_count))
            const completedToday = isCompletedToday(habit, completions)
            const isEditing = editingHabitId === habit.id
            const isBusy = busyHabitId === habit.id

            return (
              <div
                key={habit.id}
                className="grid gap-4 rounded-[var(--radius-sm)] [border:var(--border-panel)] bg-[var(--bg-surface-1)] p-4 shadow-[var(--shadow-card)] lg:grid-cols-[minmax(0,1fr)_280px_auto]"
              >
                <div className="min-w-0">
                  {isEditing ? (
                    <div className="grid gap-2 sm:grid-cols-[minmax(160px,1fr)_120px_88px_112px]">
                      <input
                        value={editDraft.name}
                        onChange={(event) => setEditDraft((current) => ({ ...current, name: event.target.value }))}
                        className="min-w-0 rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                      />
                      <select
                        value={editDraft.targetFrequency}
                        onChange={(event) =>
                          setEditDraft((current) => ({
                            ...current,
                            targetFrequency: event.target.value as HabitFrequency,
                          }))
                        }
                        className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                      >
                        {FREQUENCY_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        value={editDraft.targetCount}
                        onChange={(event) =>
                          setEditDraft((current) => ({
                            ...current,
                            targetCount: Math.max(1, Number(event.target.value) || 1),
                          }))
                        }
                        className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                        aria-label="Target count"
                      />
                      <select
                        value={editDraft.colorKey}
                        onChange={(event) => setEditDraft((current) => ({ ...current, colorKey: event.target.value }))}
                        className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
                        aria-label="Habit color"
                      >
                        {COLOR_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        className="h-3 w-3 shrink-0 rounded-[var(--radius-pill)] [border:var(--border-subtle)]"
                        style={{ background: colorToken(habit.color) }}
                      />
                      <div className="min-w-0">
                        <h3 className="truncate text-base font-semibold text-[var(--text-primary)]">{habit.name}</h3>
                        <p className="mt-1 text-xs uppercase tracking-normal text-[var(--text-muted)]">
                          {frequencyLabel(habit)} / {targetLabel(habit)}
                        </p>
                      </div>
                    </div>
                  )}

                  {isEditing && editDraft.targetFrequency === 'custom' && (
                    <input
                      value={editDraft.recurrenceRule}
                      onChange={(event) =>
                        setEditDraft((current) => ({ ...current, recurrenceRule: event.target.value }))
                      }
                      placeholder="FREQ=DAILY"
                      className="mt-2 w-full rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--border-focus)]"
                    />
                  )}
                </div>

                <div className="grid gap-2">
                  <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                    <span>{progress}/{habit.target_count}</span>
                    <span>{Math.round(progressRatio * 100)}%</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--bg-surface-3)]">
                    <div
                      className="h-full rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] transition-[width] duration-200"
                      style={{ width: `${progressRatio * 100}%` }}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-2 py-1 text-[var(--text-secondary)]">
                      <span className="block text-[var(--text-primary)]">{habit.current_streak}</span>
                      Streak
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-2 py-1 text-[var(--text-secondary)]">
                      <span className="block text-[var(--text-primary)]">{habit.longest_streak}</span>
                      Best
                    </div>
                    <div className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-2 py-1 text-[var(--text-secondary)]">
                      <span className="block text-[var(--text-primary)]">{habit.total_completions}</span>
                      Total
                    </div>
                  </div>
                </div>

                <div className="flex items-start justify-end gap-2">
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void submitEdit(habit.id)}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-blue-mid)] text-[var(--text-primary)] hover:opacity-90"
                        aria-label="Save habit"
                      >
                        <CheckIcon size={16} />
                      </button>
                      <button
                        type="button"
                        onClick={cancelEditing}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        aria-label="Cancel edit"
                      >
                        <CloseIcon size={16} />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={completedToday || isBusy}
                        onClick={() => void handleComplete(habit)}
                        className="inline-flex h-9 items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--accent-blue-mid)] px-3 text-sm text-[var(--text-primary)] hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[var(--bg-surface-3)] disabled:text-[var(--text-muted)]"
                      >
                        <CheckIcon size={16} />
                        {completedToday ? 'Done' : 'Complete'}
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditing(habit)}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        aria-label="Edit habit"
                      >
                        <EditIcon size={15} />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setDeleteCandidate(habit)}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-[var(--color-danger)] hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label="Delete habit"
                      >
                        <TrashIcon size={15} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {deleteCandidate && (
        <ConfirmDialog
          title={`Delete "${deleteCandidate.name}"?`}
          body="This habit and its completion history will be removed from the active list."
          confirmLabel="Delete"
          isDanger
          isBusy={busyHabitId === deleteCandidate.id}
          onCancel={() => setDeleteCandidate(null)}
          onConfirm={() => void handleDelete(deleteCandidate)}
        />
      )}
    </div>
  )
}
