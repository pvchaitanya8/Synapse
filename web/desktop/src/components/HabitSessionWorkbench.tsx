import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './ui/Button'
import Select from './ui/Select'
import DateField from './ui/DateField'
import DateTimeField from './ui/DateTimeField'
import ConfirmDialog from './ConfirmDialog'
import { browserSessionGuard, type BrowserDraftLease } from '../platform/browserSession'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import { HabitSessionCheckpoint, habitIntent, loadHabitHistory, loadHabitProfile, newHabitSessionForm, previewHabitIntent,
  readHabitIntent, readHabitSessionForm, reopenRejectedHabitForm, retainedHabitSession, stageHabitIntent, stageHabitUndo,
  submitHabitIntent, type HabitHistory, type HabitIntent, type HabitProfile, type HabitReview,
  type HabitSession, type HabitSessionForm } from '../platform/habitSessions'
import type { Habit } from '../types/workspace'
import { addCalendarDays } from '../utils/calendarModel'
import { isDateValue } from '../utils/civilDate'
import '../styles/habitSessions.css'
import '../styles/pageQuests.css'

type Props = { habitId: string; vaultId: string; habit?: Habit; draft?: RecoveryDraft; embedded?: boolean
  returnFocus?: HTMLElement | null; discardPending?: boolean; onClose: () => void; onSaved: () => Promise<void>
  onBusyChange?: (busy: boolean) => void; onBeforeLeave?: (callback: (() => Promise<void>) | null) => void
  onDiscard?: (draft: RecoveryDraft) => void }
const today = () => new Date().toISOString().slice(0, 10)
const message = (failure: unknown) => failure instanceof Error ? failure.message : 'Habit history is unavailable. Keep any original request for retry.'
const periodNames = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' } as const
const stateNames: Record<string, string> = { in_progress: 'In progress', pause: 'Paused', rest: 'Rest', grace: 'Grace',
  unscheduled: 'Unscheduled', missed: 'Missed', upcoming: 'Upcoming', completed: 'Completed', retired_open: 'Retired before due date' }
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const number = (value: string) => Number(value).toLocaleString(undefined, { maximumFractionDigits: 6 })

export default function HabitSessionWorkbench({ habitId, vaultId, habit, draft: supplied, embedded = false, returnFocus,
  discardPending = false, onClose, onSaved, onBusyChange, onBeforeLeave, onDiscard }: Props) {
  const [profile, setProfile] = useState<HabitProfile | null>(null), [history, setHistory] = useState<HabitHistory | null>(null)
  const [previous, setPrevious] = useState<RecoveryDraft | null>(null), [form, setForm] = useState<HabitSessionForm | null>(null)
  const [operation, setOperation] = useState<RecoveryDraft | null>(null), [undo, setUndo] = useState<HabitSession | null>(null)
  const [review, setReview] = useState<{ intent: HabitIntent; review: HabitReview } | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [composing, setComposing] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [acknowledged, setAcknowledged] = useState(false)
  const [start, setStart] = useState(() => addCalendarDays(today(), -14)), [end, setEnd] = useState(today)
  const [displayedRange, setDisplayedRange] = useState<{ start: string; end: string } | null>(null)
  const sequence = useRef(0), controller = useRef<AbortController | null>(null), writing = useRef(false)
  const errorElement = useRef<HTMLParagraphElement>(null)
  const create = useCallback((lease: BrowserDraftLease, vault: string, editor: string) =>
    // A kept form can be adopted after an Undo within this still-open dialog.
    // Retain its editor identity across the shared hook's later form cycles.
    new HabitSessionCheckpoint(lease, vault, habitId, previous?.editorId ?? editor, previous), [habitId, previous])
  const dirty = Boolean(form && !operation && !acknowledged)
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId, entityId: habitId, values: form, dirty, composing,
    frozen: loading || busy || Boolean(operation) || acknowledged || Boolean(review) || discardPending,
    label: 'Habit session or schedule input', prefix: 'habit-session', onLeave: onClose,
    create, previous, registerNavigation: !embedded })
  const blocked = loading || busy || checkpoint.paused || discardPending
  const change = (fields: Partial<HabitSessionForm['fields']>) => {
    if (blocked || operation || !form) return
    setReview(null); setUndo(null); setError(''); setForm({ ...form, fields: { ...form.fields, ...fields } })
  }
  async function load(retained?: RecoveryDraft) {
    const request = ++sequence.current, guard = browserSessionGuard(), abort = new AbortController()
    controller.current?.abort(); controller.current = abort
    const current = () => { try { guard(); return request === sequence.current && !abort.signal.aborted } catch { return false } }
    setLoading(true); setError(''); setProfile(null); setHistory(null); setReview(null); setUndo(null)
    try {
      const stored = retained ?? await retainedHabitSession(vaultId, habitId)
      if (!current()) return
      if (stored) {
        const latest = await readDraft(stored.key)
        if (!current()) return
        if (!latest || latest.generation !== stored.generation || latest.vaultId !== vaultId || latest.entityId !== habitId) throw new Error('This Habit record changed. Reopen Recovery drafts.')
        if (latest.workflow === 'habit_session_operation') {
          readHabitIntent(latest); setOperation(latest); setPrevious(null); setForm(null); return
        }
        readHabitSessionForm(latest); setPrevious(latest)
      }
      const [next, records] = await Promise.all([loadHabitProfile(habitId, vaultId, abort.signal), loadHabitHistory(habitId, start, end, undefined, abort.signal)])
      if (!current()) return
      const retainedForm = stored ? readHabitSessionForm(stored) : null
      setProfile(next); setHistory(records); setDisplayedRange({ start, end }); setOperation(null); setAcknowledged(false)
      setForm(retainedForm ?? newHabitSessionForm(next, next.history_version === 2 ? 'session' : 'schedule', habit))
      if (retainedForm && retainedForm.revision !== next.revision) setNotice('This Habit changed while the input was kept. Your fields remain; inspect current rules and request a fresh preview.')
    } catch (failure) { if (current()) setError(message(failure)) }
    finally { if (current()) setLoading(false) }
  }
  useEffect(() => {
    const requests = sequence
    void load(supplied)
    return () => { requests.current++; controller.current?.abort() }
    // The parent pins the account, Vault, Habit and selected recovery generation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [habitId, vaultId, supplied])
  useEffect(() => { onBusyChange?.(busy || checkpoint.paused); return () => onBusyChange?.(false) }, [busy, checkpoint.paused, onBusyChange])
  const keep = checkpoint.keep
  useEffect(() => {
    onBeforeLeave?.(async () => { if (writing.current) throw new Error('Wait for the current Habit request.'); if (dirty) await keep() })
    return () => onBeforeLeave?.(null)
  }, [onBeforeLeave, dirty, keep])
  useEffect(() => { if (error) errorElement.current?.focus() }, [error])
  async function close() {
    if (writing.current || checkpoint.paused || discardPending) return
    try { if (dirty) await checkpoint.close(); else onClose() }
    catch (failure) { setError(message(failure)) }
  }
  async function preview() {
    if (blocked || writing.current || !form || !profile || composing) return
    const request = sequence.current, guard = browserSessionGuard()
    writing.current = true; setBusy(true); setError(''); setNotice('')
    try {
      const intent = habitIntent(form, profile)
      if (intent.kind === 'undo') return
      const result = await previewHabitIntent(habitId, intent)
      guard(); if (request !== sequence.current) return
      setReview(result)
    } catch (failure) { try { guard(); if (request === sequence.current) setError(message(failure)) } catch { /* Retired private scope. */ } }
    finally { writing.current = false; try { guard(); if (request === sequence.current) setBusy(false) } catch { /* Retired scope. */ } }
  }
  async function submit() {
    if (blocked || writing.current || composing || (!operation && !review && !undo)) return
    const request = sequence.current, guard = browserSessionGuard()
    const current = () => { try { guard(); return request === sequence.current } catch { return false } }
    writing.current = true; setBusy(true); setError(''); setNotice('')
    let original = operation
    try {
      if (!acknowledged || original) {
        if (!original) {
          if (undo) {
            // Undo is independent of this input, so keep the raw form rather
            // than transferring or discarding it with the Undo operation.
            if (dirty) {
              await checkpoint.beforeSubmit()
              if (!current()) return
            }
            original = await stageHabitUndo(vaultId, habitId, profile?.name ?? habit?.name ?? 'Habit', undo)
          }
          else {
            if (!review) return
            await checkpoint.beforeSubmit()
            if (!current()) return
            const raw = checkpoint.retainedDraft()
            if (!raw) throw new Error('Keep the original Habit input before saving.')
            original = await stageHabitIntent(raw, review.intent)
            checkpoint.transferred(raw)
          }
          if (!current()) return
          setOperation(original); setForm(null); setReview(null); setUndo(null); setPrevious(null)
        }
        const result = await submitHabitIntent(original)
        if (!current()) return
        setAcknowledged(true); setNotice(result.cleanupWarning ?? 'Habit change saved.')
        if (result.cleanupWarning) return
      }
      try { await onSaved() } catch { if (current()) setNotice('Habit change saved. The workspace could not refresh; refresh history to inspect the saved result.') }
      if (!current()) return
      setOperation(null); setAcknowledged(false); checkpoint.reset()
      writing.current = false; setBusy(false)
      await load()
    } catch (failure) {
      if (!current()) return
      setError(message(failure))
      if (original) {
        const latest = await readDraft(original.key).catch(() => undefined)
        if (current() && latest && latest.generation === original.generation) setOperation(latest)
      } else checkpoint.resume()
    } finally { writing.current = false; if (current()) setBusy(false) }
  }
  async function refresh() {
    if (blocked || writing.current || operation) return
    if (!isDateValue(start) || !isDateValue(end) || end < start) { setError('Choose a valid inclusive history interval.'); return }
    try { if (dirty) await checkpoint.keep(); await load(checkpoint.retainedDraft() ?? undefined) }
    catch (failure) { setError(message(failure)) }
  }
  async function more() {
    if (blocked || !history?.next_cursor || !displayedRange || operation) return
    const request = sequence.current, guard = browserSessionGuard()
    setBusy(true); writing.current = true; setError('')
    try {
      const next = await loadHabitHistory(habitId, displayedRange.start, displayedRange.end, history.next_cursor, controller.current?.signal)
      guard(); if (request !== sequence.current) return
      if (next.next_cursor === history.next_cursor || next.items.some(item => history.items.some(old => old.id === item.id))) throw new Error('Habit history changed. Refresh the interval before continuing.')
      setHistory({ ...next, items: [...history.items, ...next.items] })
    } catch (failure) { try { guard(); if (request === sequence.current) setError(message(failure)) } catch { /* Retired scope. */ } }
    finally { writing.current = false; try { guard(); if (request === sequence.current) setBusy(false) } catch { /* Retired scope. */ } }
  }
  async function reopen() {
    if (blocked || !operation || writing.current) return
    const guard = browserSessionGuard(), request = sequence.current
    writing.current = true; setBusy(true); setError('')
    try {
      const next = await reopenRejectedHabitForm(operation)
      guard(); if (request !== sequence.current) return
      setOperation(null); writing.current = false; setBusy(false); await load(next)
    } catch (failure) { try { guard(); if (request === sequence.current) setError(message(failure)) } catch { /* Retired scope. */ } }
    finally { writing.current = false; try { guard(); if (request === sequence.current) setBusy(false) } catch { /* Retired scope. */ } }
  }
  let intent: HabitIntent | null = null
  if (operation) { try { intent = readHabitIntent(operation) } catch { /* Keep unverified records exportable through Recovery. */ } }
  const fields = form?.fields
  const content = <section className={`habit-session-workbench sapphire ${embedded ? 'page-quest-embedded' : 'page-quest-content'}`} aria-label="Habit sessions and history">
    {loading && <p role="status">Loading current schedule and recorded history…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p ref={errorElement} role="alert" tabIndex={-1}>{error}</p>}
    {!loading && !profile && !operation && <Button onClick={() => { void load(supplied) }}>Retry Habit history</Button>}
    {operation ? <div className="habit-session-review">
      <h3>{operation.title}</h3>
      <p>{acknowledged ? 'This Habit change is saved.' : operation.payload.outcome === 'rejected'
        ? 'The server rejected this request before saving. Review current rules before entering another request.'
        : 'The outcome may be unknown. Retry the original request to resolve it without creating another session or award.'}</p>
      {intent && <dl><div><dt>Original action</dt><dd>{intent.kind === 'schedule' ? 'New schedule version' : intent.kind === 'session' ? 'Record session' : 'Undo selected session'}</dd></div>
        {intent.kind !== 'schedule' && <div><dt>{intent.kind === 'undo' ? 'Exact XP reversal' : 'Reviewed XP award'}</dt><dd>{number(intent.award ?? '0')} XP</dd></div>}</dl>}
      <div className="research-dialog-actions">
        <Button disabled={blocked || !intent || operation.payload.outcome === 'rejected'} onClick={() => { void submit() }}>{acknowledged ? 'Check saved request' : 'Retry original Habit request'}</Button>
        {operation.payload.outcome === 'rejected' && operation.payload.form !== undefined && <Button disabled={blocked} onClick={() => { void reopen() }}>Review current rules with kept input</Button>}
        {onDiscard && <Button variant="ghost" disabled={blocked} onClick={() => onDiscard(operation)}>Discard local request</Button>}
      </div>
    </div> : profile && fields && form && <>
      <header className="habit-session-heading"><div><p className="habit-session-eyebrow">Private practice · confirmed history</p><h3>{profile.name}</h3>
        <p>Distinct sessions retain their original date, unit, schedule and award. Schedule changes never silently rewrite them.</p></div></header>
      {profile.versions.length > 0 && <details><summary>Reviewed schedule versions</summary><ul>{profile.versions.map(version =>
        <li key={version.id}>Version {version.version} · from {version.effective_from} · {version.configuration.timezone} · {number(version.configuration.target)} {version.configuration.unit_label} per {version.configuration.period} period</li>)}</ul></details>}
      <div className="habit-session-mode" role="group" aria-label="Habit workflow">
        <Button variant={form.kind === 'session' ? 'primary' : 'ghost'} aria-pressed={form.kind === 'session'} disabled={blocked || profile.versions.length === 0}
          onClick={() => { setReview(null); setUndo(null); setForm({ ...form, kind: 'session' }) }}>Record a session</Button>
        <Button variant={form.kind === 'schedule' ? 'primary' : 'ghost'} aria-pressed={form.kind === 'schedule'} disabled={blocked}
          onClick={() => { setReview(null); setUndo(null); setForm({ ...form, kind: 'schedule' }) }}>Review schedule</Button>
      </div>
      <fieldset className="habit-session-fields" disabled={blocked || Boolean(review) || Boolean(undo)} onCompositionStartCapture={() => setComposing(true)} onCompositionEndCapture={() => setComposing(false)}>
        <legend>{form.kind === 'schedule' ? 'Schedule version' : 'Recorded session'}</legend>
        {form.kind === 'schedule' ? <>
          <label><span>Period</span><Select key="habit-period" value={fields.period} onValueChange={period => change({ period })} ariaLabel="Habit period"
            options={Object.entries(periodNames).map(([value, label]) => ({ value, label }))} layer="dialog" /></label>
          <label><span>Schedule timezone</span><input value={fields.timezone} onChange={event => change({ timezone: event.target.value })} aria-label="Schedule timezone" autoComplete="off" /></label>
          <label><span>Unit</span><Select value={fields.unit} onValueChange={unit => change({ unit, unitLabel: unit === 'quantity' ? fields.unitLabel : unit })}
            ariaLabel="Habit unit" options={[{ value: 'sessions', label: 'Distinct sessions' }, { value: 'quantity', label: 'Quantity' }, { value: 'minutes', label: 'Completed minutes' }]} layer="dialog" /></label>
          <label><span>Unit name</span><input value={fields.unitLabel} onChange={event => change({ unitLabel: event.target.value })} aria-label="Unit name" maxLength={40} /></label>
          <label><span>Period target</span><input value={fields.target} onChange={event => change({ target: event.target.value })} aria-label="Period target" inputMode="decimal" /></label>
          <DateField value={fields.effectiveFrom} onValueChange={effectiveFrom => change({ effectiveFrom })} ariaLabel="Schedule effective date" label="Effective from" />
          <fieldset className="habit-session-full"><legend>Scheduled days</legend><div className="habit-session-weekdays">{weekdays.map((day, index) =>
            <label key={day}><input type="checkbox" checked={fields.weekdays.includes(index)} onChange={event => change({ weekdays: event.target.checked ? [...fields.weekdays, index].sort() : fields.weekdays.filter(value => value !== index) })} />{day}</label>)}</div></fieldset>
          <div className="habit-session-full"><h4>Explicit rest, grace and pause</h4><p>None applies until configured. These intervals create no completion or XP.</p>
            {fields.exceptions.map((interval, index) => <div className="habit-session-exception" key={index}>
              <Select value={interval.kind} ariaLabel={'Exception ' + (index + 1) + ' type'} layer="dialog"
                options={[{ value: 'rest', label: 'Rest' }, { value: 'grace', label: 'Grace' }, { value: 'pause', label: 'Pause' }]}
                onValueChange={kind => change({ exceptions: fields.exceptions.map((old, at) => at === index ? { ...old, kind } : old) })} />
              <DateField value={interval.start} ariaLabel={'Exception ' + (index + 1) + ' start'} onValueChange={start => change({ exceptions: fields.exceptions.map((old, at) => at === index ? { ...old, start } : old) })} />
              <DateField value={interval.end} ariaLabel={'Exception ' + (index + 1) + ' end'} onValueChange={end => change({ exceptions: fields.exceptions.map((old, at) => at === index ? { ...old, end } : old) })} />
              <Button variant="ghost" onClick={() => change({ exceptions: fields.exceptions.filter((_, at) => at !== index) })}>Remove interval {index + 1}</Button>
            </div>)}
            <Button variant="ghost" disabled={fields.exceptions.length >= 1000} onClick={() => change({ exceptions: [...fields.exceptions, { kind: 'pause', start: fields.effectiveFrom, end: fields.effectiveFrom }] })}>Add explicit interval</Button>
          </div>
        </> : <>
          <label className="habit-session-full"><span>Recorded schedule</span><Select key="recorded-schedule" value={form.scheduleId ?? ''} ariaLabel="Recorded schedule" layer="dialog"
            options={profile.versions.map(row => ({ value: row.id, label: 'Version ' + row.version + ' · ' + row.configuration.timezone + ' · from ' + row.effective_from }))}
            onValueChange={scheduleId => { setReview(null); setForm({ ...form, scheduleId }) }} /></label>
          <div className="habit-session-full"><DateTimeField value={fields.completedAt} onValueChange={completedAt => change({ completedAt })} ariaLabel="Recorded UTC" timeZone="UTC" />
            <p>The instant is entered in UTC. Preview shows its civil date in the selected schedule timezone.</p></div>
          <label><span>Recorded amount</span><input value={fields.amount} onChange={event => change({ amount: event.target.value })} aria-label="Recorded amount" inputMode="decimal" /></label>
          <label><span>Reward basis</span><Select value={fields.basis} onValueChange={basis => change({ basis })} ariaLabel="Reward basis" layer="dialog"
            options={[{ value: 'difficulty', label: 'Selected effort' }, { value: 'duration', label: 'Confirmed minutes' }]} /></label>
          {fields.basis === 'duration' ? <label><span>Confirmed completed minutes</span><input value={fields.minutes} onChange={event => change({ minutes: event.target.value })} aria-label="Confirmed completed minutes" inputMode="numeric" /></label>
            : <label><span>Effort</span><Select value={fields.effort} onValueChange={effort => change({ effort })} ariaLabel="Session effort" layer="dialog"
              options={[{ value: 'light', label: 'Light · 10 XP' }, { value: 'standard', label: 'Standard · 20 XP' }, { value: 'demanding', label: 'Demanding · 40 XP' }]} /></label>}
          <label><span>Activity weight</span><input value={fields.weight} onChange={event => change({ weight: event.target.value })} aria-label="Activity weight" inputMode="decimal" /></label>
          <p className="habit-session-full">One selected basis × activity weight. Zero disables the award; valid sessions below or above target are allowed.</p>
        </>}
      </fieldset>
      {review ? <section className="habit-session-review" aria-label="Reviewed Habit change"><h4>{review.intent.kind === 'schedule' ? 'Review new schedule version' : 'Review recorded session'}</h4>
        <p>{review.review.notice}</p>
        {review.intent.kind === 'schedule' && <p>Effective from {review.intent.body.effective_from} · {review.intent.body.configuration.timezone} · {number(review.intent.body.configuration.target)} {review.intent.body.configuration.unit_label} per {review.intent.body.configuration.period} period.</p>}
        {review.review.affected && <p>{review.review.affected.recorded_sessions} recorded sessions and {review.review.affected.legacy_completions} legacy completions in the affected date range. Their original records remain intact.</p>}
        {review.review.reward && <dl><div><dt>Recorded civil date</dt><dd>{review.review.completed_date} · {review.review.timezone}</dd></div>
          <div><dt>Recorded amount</dt><dd>{number(review.review.amount ?? '0')}</dd></div><div><dt>Exact XP award</dt><dd>{number(review.review.reward.award)} XP</dd></div></dl>}
        <div className="research-dialog-actions"><Button variant="ghost" disabled={blocked} onClick={() => setReview(null)}>Edit input</Button>
          <Button disabled={blocked} onClick={() => { void submit() }}>{review.intent.kind === 'schedule' ? 'Apply reviewed schedule' : 'Record reviewed session'}</Button></div>
      </section> : !undo && <Button disabled={blocked || composing} onClick={() => { void preview() }}>Preview {form.kind === 'schedule' ? 'schedule' : 'session and award'}</Button>}
      {checkpoint.state.status === 'pending' && <p role="status">Keeping protected input on this device…</p>}
      {checkpoint.state.status === 'kept' && <p role="status">Input kept on this device. It has not been submitted.</p>}
      {checkpoint.state.status === 'error' && <div role="alert"><p>{checkpoint.state.error}</p><Button variant="ghost" onClick={() => { void checkpoint.keep().catch(failure => setError(message(failure))) }}>Retry keeping input</Button></div>}
      <section className="habit-session-history" aria-label="Recorded Habit history"><h4>History and adherence</h4>
        <p>{profile.legacy.scope} {profile.legacy.retained_total === undefined ? 'Retained counter unavailable.'
          : `${profile.legacy.retained_total} retained total ${profile.legacy.counter_provenance === 'before_adoption' ? 'before adoption'
            : profile.legacy.counter_provenance === 'retained_after_adoption' ? 'at the first preserved baseline'
              : 'in the current legacy counter'}. ${profile.legacy.completion_count} legacy rows available.`}
          {profile.legacy.counter_provenance === 'retained_after_adoption' && ' Original pre-adoption provenance was not recorded; no missing history was guessed.'}</p>
        {profile.adherence.state === 'available' ? <div className="habit-session-review"><dl>
          <div><dt>Current run</dt><dd>{profile.adherence.current_streak} completed periods</dd></div>
          <div><dt>Longest run</dt><dd>{profile.adherence.longest_streak} completed periods</dd></div>
          <div><dt>Earned periods</dt><dd>{profile.adherence.completed_periods}</dd></div></dl>
          <p>{profile.adherence.scope}</p><p>From {profile.adherence.from ?? 'the first reviewed schedule'}. Recorded sessions and units remain separate below.</p></div>
          : <p role="status">{profile.adherence.reason}</p>}
        <div className="habit-session-fields"><DateField value={start} onValueChange={setStart} ariaLabel="Habit history start" /><DateField value={end} onValueChange={setEnd} ariaLabel="Habit history end" />
          <Button disabled={blocked || Boolean(review) || Boolean(undo)} onClick={() => { void refresh() }}>Refresh interval</Button></div>
        <p>Inclusive civil dates; period readings include their whole period. Different schedule versions and units remain separate.</p>
        {displayedRange && <p>Displayed interval: {displayedRange.start} through {displayedRange.end}.</p>}
        {history && <>
          <p>{history.streak_scope}</p>
          <ul className="habit-session-periods">{history.periods.map(row => <li key={row.schedule_id + ':' + row.period_key}>
            <span>{row.period_key} · v{row.version}</span><strong>{number(row.amount)} / {number(row.target)} {row.unit_label}</strong><span>{stateNames[row.state]}</span></li>)}</ul>
          {history.items.length === 0 ? <p>No recorded sessions in this civil interval.</p> : <ol className="habit-session-log">{history.items.map(row => <li key={row.id}>
            <div><strong>{number(row.amount)} {row.unit_label}</strong><span>{row.completed_date} · {row.timezone} · v{row.version}</span>
              <span>{row.reversed_at ? 'Reversed · ' : 'Awarded · '}{number(row.award)} XP{row.reversed_at ? ' removed once' : ''}</span></div>
            {!row.reversed_at && <Button variant="ghost" disabled={blocked || Boolean(review)} onClick={() => { setUndo(row); setReview(null) }}>Review undo session</Button>}
          </li>)}</ol>}
          {history.next_cursor && <Button variant="ghost" disabled={blocked} onClick={() => { void more() }}>Load more recorded sessions</Button>}
          {history.legacy.items.length > 0 && <details><summary>Retained legacy history ({history.legacy.items.length}{history.legacy.more ? '+' : ''})</summary><p>{history.legacy.notice}</p>
            <ul>{history.legacy.items.map(row => <li key={row.id}>{row.completed_date} · {row.timezone} · {row.is_deleted ? 'Retained correction' : 'Legacy completion'} · award unknown</li>)}</ul></details>}
        </>}
      </section>
      {undo && <section className="habit-session-review" aria-label="Undo selected Habit session"><h4>Undo this recorded session?</h4>
        <p>Reverse {number(undo.amount)} {undo.unit_label} from {undo.completed_date} ({undo.timezone}) and exactly {number(undo.award)} XP once. Other sessions, dates and later edits remain.</p>
        <div className="research-dialog-actions"><Button variant="ghost" disabled={blocked} onClick={() => setUndo(null)}>Keep session</Button><Button disabled={blocked} onClick={() => { void submit() }}>Undo reviewed session</Button></div>
      </section>}
    </>}
    {embedded && <div className="research-dialog-actions"><Button variant="ghost" disabled={blocked} onClick={() => { void close() }}>{dirty ? 'Keep input and close' : 'Close Habit history'}</Button></div>}
  </section>
  return embedded ? content : <ConfirmDialog workspace title="Habit sessions and history" body="Your practice, attributed to the rules you reviewed."
    contentClassName="page-quest-dialog sapphire" confirmLabel={dirty ? 'Keep input and close' : 'Close Habit history'} cancelLabel="Close"
    isBusy={busy} confirmDisabled={checkpoint.paused || discardPending} returnFocus={returnFocus}
    onConfirm={() => { void close() }} onCancel={() => { void close() }}>{content}</ConfirmDialog>
}
