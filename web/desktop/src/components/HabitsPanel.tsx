import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useHabitStore } from '../store/habitStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import type { Habit, HabitCompletion } from '../types/workspace'
import ConfirmDialog from './ConfirmDialog'
import { useToast } from './ui/toastContext'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Check, Plus, RefreshCw, SquarePen, Trash2, X } from './ui/icons'
import { HabitFields } from './HabitFields'
import { emptyHabitDraft, habitColors, habitDraftValues, invalidHabitField, type HabitDraft } from '../utils/habitDraft'
import { habitEditForm, newHabitFormIdentity } from '../platform/habitFormRecovery'
import { useHabitFormCheckpoint } from '../platform/useHabitFormCheckpoint'
import { isDesktop } from '../platform/runtime'
import { equalRecoveryValue } from '../platform/recoveryMerge'
import HabitSessionWorkbench from './HabitSessionWorkbench'

type EffectiveFrequency = 'daily' | 'weekly' | 'monthly'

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


function draftFromHabit(habit: Habit): HabitDraft {
  return { name: habit.name, targetFrequency: habit.target_frequency, targetCount: String(habit.target_count),
    recurrenceRule: habit.recurrence_rule ?? '', colorKey: habit.color || 'default' }
}

function currentScope(vaultId: string | null) {
  const guard = workspaceSessionGuard()
  return () => {
    try { guard(); return vaultId === useWorkspaceStore.getState().activeVaultId } catch { return false }
  }
}

function focusInvalid(form: HTMLFormElement | null, draft: HabitDraft) {
  const field = invalidHabitField(draft)
  form?.querySelector<HTMLInputElement>(`input[name="${field}"]`)?.focus()
}

function focusHabitEditor(id: string, current: () => boolean) {
  requestAnimationFrame(() => {
    if (current()) document.querySelector<HTMLButtonElement>(`[data-habit-id="${CSS.escape(id)}"] button[aria-label="Edit habit"]`)?.focus()
  })
}

export default function HabitsPanel() {
  const activeVaultId = useWorkspaceStore(state => state.activeVaultId)
  const { habits, completionsByHabitId, completionErrors, savingHabitIds, isLoading, error,
    loadHabits, loadCompletions, createHabit, updateHabit, deleteHabit, completeHabit } = useHabitStore()
  const { toast } = useToast()
  const [draft, setDraft] = useState(emptyHabitDraft)
  const [draftVaultId, setDraftVaultId] = useState<string | null>(null)
  const [createIdentity, setCreateIdentity] = useState(newHabitFormIdentity)
  const [editDraft, setEditDraft] = useState(emptyHabitDraft)
  const [editBaseline, setEditBaseline] = useState<Habit | null>(null)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [deleteCandidate, setDeleteCandidate] = useState<Habit | null>(null)
  const [discardForm, setDiscardForm] = useState<'create' | 'edit' | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [formBusy, setFormBusy] = useState(false)
  const [historyHabit, setHistoryHabit] = useState<Habit | null>(null)
  const historyTrigger = useRef<HTMLButtonElement | null>(null)
  const [createComposing, setCreateComposing] = useState(false), [editComposing, setEditComposing] = useState(false)
  const [createFrozen, setCreateFrozen] = useState(false), [editFrozen, setEditFrozen] = useState(false)
  const createSaved = useRef(false), editSaved = useRef(false)
  const createForm = useRef<HTMLFormElement>(null), editForm = useRef<HTMLFormElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement | null>(null)
  const discardTrigger = useRef<HTMLButtonElement | null>(null)
  const discardDestination = useRef<(() => HTMLElement | null) | null>(null)
  const createBusy = useRef<object | null>(null)
  const foreignDraft = draftVaultId !== null && draftVaultId !== activeVaultId
  const createDirty = !equalRecoveryValue(draft, emptyHabitDraft())
  const editDirty = Boolean(editBaseline && !equalRecoveryValue(editDraft, draftFromHabit(editBaseline)))
  const resetCreate = useCallback(() => {
    setDraft(emptyHabitDraft()); setDraftVaultId(null); setCreateIdentity(newHabitFormIdentity())
    setCreateError(null); setCreateFrozen(false); createSaved.current = false
  }, [])
  const resetEdit = useCallback(() => {
    setEditBaseline(null); setEditError(null); setEditFrozen(false); editSaved.current = false
  }, [])
  const createRecord = useMemo(() => ({ fields: draft, identity: createIdentity, baseline: null }), [draft, createIdentity])
  const editRecord = useMemo(() => editBaseline ? { ...habitEditForm(editBaseline), fields: editDraft } : null, [editBaseline, editDraft])
  const createCheckpoint = useHabitFormCheckpoint(draftVaultId ?? activeVaultId, createRecord, createComposing,
    creating || createFrozen, createDirty, resetCreate)
  const editCheckpoint = useHabitFormCheckpoint(editBaseline?.vault_id ?? activeVaultId, editRecord, editComposing,
    Boolean(editBaseline && savingHabitIds[editBaseline.id]) || editFrozen, editDirty, resetEdit)

  useEffect(() => {
    if (activeVaultId) void loadHabits(activeVaultId).catch(() => undefined)
  }, [activeVaultId, loadHabits])

  useEffect(() => {
    habits.filter(habit => !habit.is_deleted && habit.vault_id === activeVaultId).forEach(habit => {
      if (!completionsByHabitId[habit.id] && !completionErrors[habit.id]) void loadCompletions(habit.id).catch(() => undefined)
    })
  }, [activeVaultId, completionErrors, completionsByHabitId, habits, loadCompletions])

  const visibleHabits = useMemo(() => habits.filter(habit => !habit.is_deleted && habit.vault_id === activeVaultId)
    .sort((left, right) => left.created_at.localeCompare(right.created_at)), [activeVaultId, habits])

  const submitNewHabit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeVaultId || createBusy.current || foreignDraft || createComposing || createCheckpoint.paused) return
    let fields: ReturnType<typeof habitDraftValues>
    try { fields = habitDraftValues(draft) } catch (failure) { setCreateError(String(failure)); focusInvalid(createForm.current, draft); return }
    const current = currentScope(activeVaultId)
    const attempt = {}
    createBusy.current = attempt; setCreating(true); setCreateError(null)
    try {
      if (!createSaved.current) {
        await createCheckpoint.beforeSubmit()
        if (!current()) return
        setCreateFrozen(true)
        await createHabit(activeVaultId, fields.name, { targetFrequency: fields.target_frequency, targetCount: fields.target_count,
          recurrenceRule: fields.recurrence_rule, color: fields.color, timezone: createIdentity.timezone, formIdentity: createIdentity })
        if (!current()) return
        createSaved.current = true
      }
      await createCheckpoint.acknowledge()
      if (current()) { createCheckpoint.reset(); resetCreate(); toast('Habit created', 'success') }
    } catch (failure) { if (current()) setCreateError(createSaved.current ? `Habit saved. Retry local draft cleanup only. ${String(failure)}` : String(failure)) }
    finally { if (createBusy.current === attempt) { createBusy.current = null; setCreating(false) } }
  }

  const submitEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!editBaseline || savingHabitIds[editBaseline.id] || editComposing || editCheckpoint.paused) return
    let fields: ReturnType<typeof habitDraftValues>
    try { fields = habitDraftValues(editDraft) } catch (failure) { setEditError(String(failure)); focusInvalid(editForm.current, editDraft); return }
    const current = currentScope(activeVaultId)
    setEditError(null)
    try {
      if (!editSaved.current) {
        await editCheckpoint.beforeSubmit()
        if (!current()) return
        setEditFrozen(true)
        await updateHabit(editBaseline.id, fields, editBaseline)
        if (!current()) return
        editSaved.current = true
      }
      await editCheckpoint.acknowledge()
      if (current()) { editCheckpoint.reset(); resetEdit(); focusHabitEditor(editBaseline.id, current) }
    } catch (failure) { if (current()) setEditError(editSaved.current ? `Habit saved. Retry local draft cleanup only. ${String(failure)}` : String(failure)) }
  }

  const handleComplete = async (habit: Habit) => {
    const current = currentScope(activeVaultId)
    setActionError(null)
    try { await completeHabit(habit.id); if (current()) toast('Habit completed', 'success') }
    catch (failure) { if (current()) setActionError(String(failure)) }
  }

  const handleDelete = async (habit: Habit) => {
    const current = currentScope(activeVaultId)
    setActionError(null)
    try {
      await deleteHabit(habit.id)
      if (current()) { if (editBaseline?.id === habit.id) setEditBaseline(null); setDeleteCandidate(null); toast('Habit deleted', 'success') }
    } catch (failure) { if (current()) setActionError(String(failure)) }
  }

  const discard = async () => {
    if (!discardForm || formBusy) return
    const current = currentScope(activeVaultId)
    const discarded = discardForm, editedId = editBaseline?.id
    setFormBusy(true); setFormError(null)
    try {
      await (discardForm === 'create' ? createCheckpoint : editCheckpoint).discard()
      if (current()) {
        discardDestination.current = () => current() ? discarded === 'edit' && editedId
          ? document.querySelector<HTMLButtonElement>(`[data-habit-id="${CSS.escape(editedId)}"] button[aria-label="Edit habit"]`)
          : createForm.current?.querySelector<HTMLInputElement>('input[name="name"]') ?? null : null
        setDiscardForm(null)
      }
    } catch (failure) { if (current()) setFormError(String(failure)) }
    finally { if (current()) setFormBusy(false) }
  }
  const retention = (checkpoint: typeof createCheckpoint, composing: boolean) => !isDesktop() && <div className="habit-checkpoint">
    {composing ? <p role="status">Finish composing to keep your input.</p> : checkpoint.state.status === 'error' ? <>
      <p role="alert">Draft retention failed. Keep this tab open. {checkpoint.state.error}</p>
      <Button variant="ghost" disabled={checkpoint.paused} onClick={() => void checkpoint.keep().catch(() => undefined)}>Retry draft retention</Button>
    </> : checkpoint.state.status !== 'idle' && <p role="status">{checkpoint.state.status === 'pending' ? 'Keeping draft on this device...' : 'Draft kept on this device. Not saved to your vault.'}</p>}
  </div>

  return <section className="habits-panel" aria-label="Habits">
    <header className="habits-heading"><p>{visibleHabits.length} active {visibleHabits.length === 1 ? 'routine' : 'routines'}</p></header>
    <form ref={createForm} className="habit-create-form" noValidate onSubmit={event => void submitNewHabit(event)}
      onCompositionStartCapture={() => setCreateComposing(true)} onCompositionEndCapture={() => setCreateComposing(false)}>
      <HabitFields label="Habit" draft={draft} onChange={next => { if (draftVaultId === null) setDraftVaultId(activeVaultId); setDraft(next) }}
        disabled={creating || createFrozen || createCheckpoint.paused || !activeVaultId || foreignDraft} error={foreignDraft ? 'This draft belongs to another vault. Reopen that vault before saving.' : createError} />
      <div className="habit-actions"><Button type="submit" disabled={creating || createComposing || createCheckpoint.paused || !activeVaultId || foreignDraft} aria-busy={creating}><Plus size={16} aria-hidden="true" />{createSaved.current ? 'Finish draft cleanup' : 'Create habit'}</Button>
        <Button variant="ghost" disabled={!createDirty || creating || createCheckpoint.paused} onClick={event => { discardDestination.current = null; discardTrigger.current = event.currentTarget; setFormError(null); setDiscardForm('create') }}><Trash2 size={16} aria-hidden="true" />Discard new habit</Button></div>
      {retention(createCheckpoint, createComposing)}
    </form>
    {error && <div className="habit-error" role="alert"><span>{error}</span>
      <Button variant="ghost" disabled={isLoading || !activeVaultId} onClick={() => { if (activeVaultId) void loadHabits(activeVaultId).catch(() => undefined) }}>
        <RefreshCw size={16} aria-hidden="true" />Retry habits</Button></div>}
    {actionError && <div className="habit-error" role="alert">{actionError}</div>}
    {isLoading && !visibleHabits.length ? <p role="status">Loading habits</p>
      : !visibleHabits.length && !error ? <p className="habit-empty">No habits yet</p>
      : <div className="habit-list">{visibleHabits.map(habit => {
        const completions = completionsByHabitId[habit.id]
        const progress = completions ? periodProgress(habit, completions) : null
        const ratio = progress === null ? 0 : Math.min(1, progress / habit.target_count)
        const completedToday = completions ? isCompletedToday(habit, completions) : false
        const busy = savingHabitIds[habit.id] === true, editing = editBaseline?.id === habit.id
        return <article key={habit.id} data-habit-id={habit.id} className="habit-row" aria-label={habit.name}>
          <div className="habit-content">{editing ? <form ref={editForm} noValidate onSubmit={event => void submitEdit(event)}
            onCompositionStartCapture={() => setEditComposing(true)} onCompositionEndCapture={() => setEditComposing(false)}>
            <HabitFields label="Edit habit" draft={editDraft} onChange={setEditDraft} disabled={busy || editFrozen || editCheckpoint.paused} error={editError} readOnlySchedule={habit.history_version === 2} />
            <div className="habit-actions"><Button type="submit" disabled={busy || editComposing || editCheckpoint.paused} aria-busy={busy}><Check size={16} aria-hidden="true" />{editSaved.current ? 'Finish draft cleanup' : 'Save habit'}</Button>
              {!isDesktop() && editDirty && <Button variant="ghost" disabled={busy || editCheckpoint.paused} onClick={() => {
                const current = currentScope(activeVaultId)
                void editCheckpoint.close().then(() => focusHabitEditor(habit.id, current)).catch(failure => { if (current()) setEditError(String(failure)) })
              }}>Keep draft and close</Button>}
              <Button variant="ghost" disabled={busy || editCheckpoint.paused} onClick={event => {
                discardTrigger.current = event.currentTarget
                discardDestination.current = null
                if (editDirty || editFrozen) { setFormError(null); setDiscardForm('edit') } else resetEdit()
              }}><X size={16} aria-hidden="true" />Cancel edit</Button></div>
            {retention(editCheckpoint, editComposing)}
          </form> : <div className="habit-title"><span className="habit-color" style={{ background: habitColors.find(option => option.value === habit.color)?.color ?? 'var(--capture-color-default)' }} />
            <div><h3>{habit.name}</h3><p>{habit.history_version === 2 ? 'Versioned schedule · original history retained' : `${frequencyLabel(habit)} / ${targetLabel(habit)}`}</p></div></div>}</div>
      <div className="habit-progress">
            {habit.history_version === 2 ? <p>Versioned sessions · inspect current rules, period totals and corrections in History.</p> : completions ? <><div className="habit-progress-label"><span>{progress}/{habit.target_count}</span><span>{Math.round(ratio * 100)}%</span></div>
              <div className="habit-progress-track" role="progressbar" aria-label={`Progress for ${habit.name}`} aria-valuemin={0} aria-valuemax={habit.target_count} aria-valuenow={Math.min(progress ?? 0, habit.target_count)}>
                <span style={{ width: `${ratio * 100}%` }} /></div></> : <p role="status">{completionErrors[habit.id] ? 'Completion history unavailable' : 'Loading completion history'}</p>}
            {completionErrors[habit.id] && <div className="habit-history-error"><p role="alert">{completionErrors[habit.id]}</p>
              <Button variant="ghost" onClick={() => void loadCompletions(habit.id).catch(() => undefined)}><RefreshCw size={16} aria-hidden="true" />Retry history</Button></div>}
            {habit.history_version !== 2 && <dl className="habit-stats"><div><dt>Streak</dt><dd>{habit.current_streak}</dd></div><div><dt>Best</dt><dd>{habit.longest_streak}</dd></div><div><dt>Total</dt><dd>{habit.total_completions}</dd></div></dl>}
          </div>
          {!editing && <div className="habit-actions">
            {habit.history_version !== 2 && <Button disabled={!completions || completedToday || busy} aria-busy={busy} onClick={() => void handleComplete(habit)}><Check size={16} aria-hidden="true" />{completedToday ? 'Done' : 'Complete'}</Button>}
            {!isDesktop() && <Button variant={habit.history_version === 2 ? 'primary' : 'ghost'} disabled={busy} onClick={event => { historyTrigger.current = event.currentTarget; setHistoryHabit(habit) }}>{habit.history_version === 2 ? 'Sessions and history' : 'Set up rich sessions'}</Button>}
            <IconButton icon={SquarePen} label="Edit habit" disabled={busy || editBaseline !== null} onClick={() => { setEditBaseline(structuredClone(habit)); setEditDraft(draftFromHabit(habit)); setEditError(null); setEditFrozen(false); editSaved.current = false }} />
            <IconButton icon={Trash2} label="Delete habit" disabled={busy} onClick={event => { deleteTrigger.current = event.currentTarget; setActionError(null); setDeleteCandidate(habit) }} />
          </div>}
        </article>
      })}</div>}
    {historyHabit && activeVaultId && historyHabit.vault_id === activeVaultId && <HabitSessionWorkbench key={`${activeVaultId}:${historyHabit.id}`} habitId={historyHabit.id} vaultId={activeVaultId} habit={historyHabit}
      returnFocus={historyTrigger.current} onClose={() => setHistoryHabit(null)} onSaved={async () => { await loadHabits(activeVaultId) }} />}
    {deleteCandidate && <ConfirmDialog title={`Delete "${deleteCandidate.name}"?`} body="This habit and its completion history will be removed from the active list."
      error={actionError} returnFocus={deleteTrigger.current}
      confirmLabel="Delete" isDanger isBusy={savingHabitIds[deleteCandidate.id] === true} onCancel={() => setDeleteCandidate(null)} onConfirm={() => void handleDelete(deleteCandidate)} />}
    {discardForm && <ConfirmDialog title="Discard Habit input?" body="Remove this entered form and its local recovery draft? Saved Habits will not change. Requests already submitted still need separate review; this does not undo them."
      confirmLabel="Discard changes" cancelLabel="Keep editing" isDanger isBusy={formBusy} error={formError} returnFocus={discardTrigger.current}
      resolveReturnFocus={() => discardDestination.current ? discardDestination.current() : discardTrigger.current}
      onCancel={() => setDiscardForm(null)} onConfirm={() => void discard()} />}
  </section>
}
