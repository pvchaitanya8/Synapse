import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Focus } from './ui/icons'
import { Button } from './ui/Button'
import Select from './ui/Select'
import DateField from './ui/DateField'
import ConfirmDialog from './ConfirmDialog'
import FocusEffortReview from './FocusEffortReview'
import { useQuestStore } from '../store/questStore'
import { useCalendarStore } from '../store/calendarStore'
import { browserDraftLease, browserSessionGuard } from '../platform/browserSession'
import { useNavigationWork } from '../platform/navigationContext'
import type { RecoveryDraft } from '../platform/drafts'
import { focusCompletion, loadFocusHistory, stageFocusCompletion, submitFocusCompletion,
  type FocusCompletion, type FocusHistoryItem, type FocusHistoryPage } from '../platform/focusHistory'
import { advanceFocus, beginFocus, focusDisplay, focusMinutes, focusRemaining, pauseFocus, resumeFocus,
  type FocusClock, type FocusMode } from '../utils/focusClock'
import { addCalendarDays, dateKeyAt, startOfDateIso } from '../utils/calendarModel'
import { isDateValue } from '../utils/civilDate'
import '../styles/focus.css'

function marker(user: string, running: boolean): void {
  try {
    // Content-free interruption marker only: no Quest, duration or timer state.
    if (running) sessionStorage.setItem(`synapse.focus.interrupted.${user}`, '1')
    else sessionStorage.removeItem(`synapse.focus.interrupted.${user}`)
  } catch { /* Live time works without storage; an unfinished timer still resets. */ }
}

export default function FocusTool({ userId, vaultId }: { userId: string; vaultId: string }) {
  const [open, setOpen] = useState(false), [mode, setMode] = useState<FocusMode>('work')
  const [work, setWork] = useState('25'), [rest, setRest] = useState('5'), [quest, setQuest] = useState('none')
  const [clock, setClock] = useState<FocusClock | null>(null), [saving, setSaving] = useState(false), [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null), [interrupted, setInterrupted] = useState(false), [historyVersion, setHistoryVersion] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null), workInput = useRef<HTMLInputElement>(null), restInput = useRef<HTMLInputElement>(null)
  const live = useRef<FocusClock | null>(null), body = useRef<FocusCompletion | null>(null), original = useRef<RecoveryDraft | null>(null)
  const protecting = useRef<Promise<RecoveryDraft> | null>(null)
  const navigation = useNavigationWork()
  const linkedQuest = useRef<string | null>(null), mounted = useRef(false), submitting = useRef(false), checkedMarker = useRef(false)
  const scopeGuard = useRef(browserSessionGuard())
  const quests = useQuestStore(state => state.quests)
  const loadQuests = useQuestStore(state => state.loadQuests)
  const timeZone = useCalendarStore(state => state.displayTimezone)
  const assertCurrent = useCallback(() => {
    scopeGuard.current()
    if (!mounted.current || browserDraftLease()?.userId !== userId) throw new Error('The Focus account changed.')
  }, [userId])

  const protect = useCallback(async () => {
    assertCurrent()
    if (original.current) return original.current
    if (!body.current) throw new Error('The original completed timer is no longer in this tab.')
    if (protecting.current) return protecting.current
    const pending = stageFocusCompletion(vaultId, body.current).then(retained => {
      assertCurrent(); original.current = retained; return retained
    }).finally(() => { if (protecting.current === pending) protecting.current = null })
    protecting.current = pending
    return pending
  }, [assertCurrent, vaultId])

  const persist = useCallback(async () => {
    if (submitting.current || !body.current) return
    submitting.current = true
    try {
      assertCurrent(); setSaving(true); setError(null)
      const retained = await protect()
      assertCurrent(); original.current = retained
      const result = await submitFocusCompletion(retained)
      assertCurrent(); setSaved(true); setHistoryVersion(value => value + 1)
      if (result.cleanupWarning) setError(result.cleanupWarning)
    } catch (failure) {
      try { assertCurrent(); setError(failure instanceof Error ? failure.message : 'History is not confirmed. Keep this tab open and retry.') } catch { /* Protected original may settle locally, never in another account's UI. */ }
    } finally {
      submitting.current = false
      try { assertCurrent(); setSaving(false) } catch { /* Retired component. */ }
    }
  }, [assertCurrent, protect])

  useLayoutEffect(() => {
    if (!navigation || clock?.state !== 'complete' || saved || original.current || !body.current) return
    const generation = body.current.operation_id, id = `focus:${userId}:${vaultId}`
    navigation.set(id, { generation, label: 'Completed Focus history', keep: async () => {
      await protect(); assertCurrent(); navigation.remove(id, generation)
    } })
    return () => navigation.remove(id, generation)
  }, [navigation, clock, saved, saving, error, userId, vaultId, protect, assertCurrent])

  useEffect(() => {
    mounted.current = true
    if (!checkedMarker.current) {
      checkedMarker.current = true
      try { setInterrupted(sessionStorage.getItem(`synapse.focus.interrupted.${userId}`) === '1') } catch { /* Explanation below still states the reset rule. */ }
      marker(userId, false)
    }
    const tick = () => {
      const previous = live.current
      if (!previous || previous.state !== 'running') return
      try { assertCurrent() } catch { live.current = null; marker(userId, false); return }
      const current = advanceFocus(previous, performance.now())
      live.current = current; setClock(current)
      if (current.state === 'complete' && !body.current) {
        marker(userId, false)
        body.current = focusCompletion(current, linkedQuest.current)
        void persist()
      }
    }
    const timer = window.setInterval(tick, 1000)
    const visible = () => { if (!document.hidden) tick() }
    document.addEventListener('visibilitychange', visible)
    return () => {
      mounted.current = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible)
      live.current = null; body.current = null; original.current = null; linkedQuest.current = null; marker(userId, false)
    }
  }, [assertCurrent, persist, userId])

  useEffect(() => {
    if (!open) return
    const guard = browserSessionGuard()
    void loadQuests(vaultId).catch(() => { try { guard(); setError('Quest choices could not refresh. Start without a link or refresh Quests first.') } catch { /* Retired scope. */ } })
  }, [open, loadQuests, vaultId])

  const setLive = (value: FocusClock | null) => { live.current = value; setClock(value) }
  const reset = () => {
    if (submitting.current || saving || (clock?.state === 'complete' && !saved && !original.current)) return
    setLive(null); body.current = null; original.current = null; linkedQuest.current = null
    setSaved(false); setError(null); setInterrupted(false); marker(userId, false)
  }
  const act = () => {
    if (submitting.current) return
    try {
      assertCurrent()
      const currentClock = live.current
      if (!currentClock) {
        const minutes = focusMinutes(mode === 'work' ? work : rest)
        if (minutes === null) {
          setError('Choose a whole number from 1 to 180 minutes.'); (mode === 'work' ? workInput : restInput).current?.focus(); return
        }
        linkedQuest.current = quest === 'none' ? null : quest
        setLive(beginFocus(mode, minutes, Date.now(), performance.now())); marker(userId, true); setError(null); setInterrupted(false)
      } else if (currentClock.state === 'running') {
        const current = pauseFocus(currentClock, performance.now()); setLive(current)
        if (current.state === 'complete' && !body.current) {
          marker(userId, false); body.current = focusCompletion(current, linkedQuest.current); void persist()
        }
      } else if (currentClock.state === 'paused') setLive(resumeFocus(currentClock, performance.now()))
      else if (saved) { setMode(currentClock.mode === 'work' ? 'break' : 'work'); reset() }
      else void persist()
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'This timer is unavailable.') }
  }
  const seconds = clock ? focusRemaining(clock) : (focusMinutes(mode === 'work' ? work : rest) ?? 0) * 60
  const state = !clock ? 'Ready' : saved ? 'History saved' : clock.state === 'complete' ? 'Timer completed' : clock.state === 'paused' ? 'Paused' : 'Running in this tab'
  const label = !clock ? `Start ${mode === 'work' ? 'focus' : 'break'}` : clock.state === 'running' ? 'Pause timer'
    : clock.state === 'paused' ? 'Resume timer' : saved ? 'Prepare next timer' : original.current ? 'Retry original history save' : 'Save completed session'
  const ratio = clock ? Math.max(0, 1 - clock.elapsedMs / (clock.durationSeconds * 1000)) : 1

  return <>
    <button ref={trigger} type="button" aria-label="Focus timer" onClick={() => setOpen(true)}><Focus size={17} />{clock && <span className="focus-toolbar-clock" aria-hidden="true">{focusDisplay(seconds)}</span>}</button>
    {open && <ConfirmDialog workspace title="Focus timer" body="Work and break time in this tab. Completed sessions are private; starting a timer does not change Do Not Disturb."
      returnFocus={trigger.current} contentClassName="sapphire page-quest-dialog focus-dialog" confirmLabel={label} cancelLabel="Close focus" isBusy={saving}
      onCancel={() => setOpen(false)} onConfirm={act}>
      <div className="page-quest-content focus-content">
        {interrupted && <p role="status">An unfinished timer in this tab was reset. No completion was recorded.</p>}
        <div className="focus-console">
          <div className="focus-dial" role="timer" aria-label={`${focusDisplay(seconds)} remaining`} aria-live="off">
            <svg viewBox="0 0 160 160" aria-hidden="true"><circle cx="80" cy="80" r="70" /><circle className="focus-dial-progress" cx="80" cy="80" r="70" pathLength="1" strokeDasharray={`${ratio} 1`} /></svg>
            <div><small>{(clock?.mode ?? mode) === 'work' ? 'Focus' : 'Break'}</small><strong>{focusDisplay(seconds)}</strong></div>
          </div>
          <div className="focus-settings">
            <p role="status">{state}</p>
            <Select ariaLabel="Timer mode" value={mode} onValueChange={setMode} disabled={Boolean(clock) || saving} layer="dialog" options={[{ value: 'work', label: 'Focus' }, { value: 'break', label: 'Break' }]} />
            <div className="focus-durations">
              <label>Work minutes<input ref={workInput} value={work} inputMode="numeric" autoComplete="off" disabled={Boolean(clock) || saving} aria-invalid={focusMinutes(work) === null} onChange={event => setWork(event.target.value)} /></label>
              <label>Break minutes<input ref={restInput} value={rest} inputMode="numeric" autoComplete="off" disabled={Boolean(clock) || saving} aria-invalid={focusMinutes(rest) === null} onChange={event => setRest(event.target.value)} /></label>
            </div>
            <Select ariaLabel="Optional linked Quest" value={quest} onValueChange={setQuest} disabled={Boolean(clock) || saving} layer="dialog"
              options={[{ value: 'none', label: 'No linked Quest' }, ...quests.filter(item => item.vault_id === vaultId && !item.is_deleted).map(item => ({ value: item.id, label: item.title }))]}
              placeholder="No linked Quest" />
            {clock && <Button variant="ghost" disabled={saving || (clock.state === 'complete' && !saved && !original.current)} onClick={reset}>{clock.state === 'complete' ? saved ? 'New timer' : 'New timer; keep pending history' : 'Reset unfinished timer'}</Button>}
          </div>
        </div>
        <p className="focus-note">Closing this panel keeps the timer in this tab. Reloading, changing Vault, locking or signing out resets unfinished time. Reset does not complete a Quest or award XP.</p>
        {clock?.state === 'complete' && !saved && <p role="status">{original.current ? 'The original completed session remains in Recovery until its save is confirmed.' : 'Keep this tab open until completed history is protected and saved.'}</p>}
        {error && <p role="alert">{error}</p>}
        <FocusHistoryPanel vaultId={vaultId} timeZone={timeZone} version={historyVersion} />
      </div>
    </ConfirmDialog>}
  </>
}

function FocusHistoryPanel({ vaultId, timeZone, version }: { vaultId: string; timeZone: string; version: number }) {
  const today = dateKeyAt(new Date(), timeZone)
  const [from, setFrom] = useState(addCalendarDays(today, -29)), [through, setThrough] = useState(today)
  const [history, setHistory] = useState<FocusHistoryPage | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const [effort, setEffort] = useState<{ item: FocusHistoryItem; trigger: HTMLElement } | null>(null)
  const sequence = useRef(0), active = useRef(true)
  const inFlight = useRef(false), controller = useRef<AbortController | null>(null)
  const load = useCallback(async (more = false) => {
    if (more && inFlight.current) return
    const current = ++sequence.current, guard = browserSessionGuard()
    inFlight.current = true; controller.current?.abort(); controller.current = new AbortController()
    setBusy(true); setError(null)
    try {
      if (!isDateValue(from) || !isDateValue(through) || through < from) throw new Error('Choose a valid history date interval.')
      const result = await loadFocusHistory(vaultId, startOfDateIso(from, timeZone), startOfDateIso(addCalendarDays(through, 1), timeZone), more ? history?.next_cursor ?? undefined : undefined, controller.current.signal)
      guard()
      if (active.current && sequence.current === current) setHistory(previous => ({ ...result, items: more ? [...(previous?.items ?? []), ...result.items] : result.items }))
    } catch (failure) {
      try {
        guard()
        if (active.current && sequence.current === current) {
          setHistory(null)
          setError(failure instanceof Error ? failure.message : 'History is unavailable.')
        }
      } catch { /* Retired scope. */ }
    }
    finally { if (active.current && sequence.current === current) { inFlight.current = false; setBusy(false) } }
  }, [vaultId, timeZone, from, through, history?.next_cursor])
  const loader = useRef(load); loader.current = load
  const historyHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    active.current = true; inFlight.current = false; setHistory(null); void loader.current()
    return () => { active.current = false; sequence.current++; controller.current?.abort() }
  }, [vaultId, timeZone, from, through, version])
  return <section className="focus-history" aria-label="Completed timer history" aria-busy={busy} onKeyDown={event => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); void load() }
  }}>
    <h3 ref={historyHeading} tabIndex={-1}>Completed history</h3>
    <p>Private to this account and Vault. Only completed Focus sessions contribute to Focus time; breaks do not.</p>
    <div className="focus-durations"><DateField value={from} onValueChange={setFrom} ariaLabel="History from" timeZone={timeZone} /><DateField value={through} onValueChange={setThrough} ariaLabel="History through" timeZone={timeZone} /></div>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Refreshing completed history…</p>}
    {!busy && !error && history?.items.length === 0 && <p>No completed sessions in this interval.</p>}
    <ul>{history?.items.map(item => <li key={item.id}><span>
      <strong>{item.mode === 'work' ? 'Focus' : 'Break'} · {item.elapsed_seconds / 60} min</strong>
      <small><time dateTime={item.completed_at}>{new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(item.completed_at))}</time>
        {item.quest ? ` · ${item.quest.title}` : item.linked_quest_unavailable ? ' · Linked Quest unavailable' : ''}</small>
      {item.confirmed_effort_minutes != null && <small>{item.confirmed_effort_minutes} min confirmed as Quest effort</small>}
    </span>
      {item.mode === 'work' && item.quest?.accepts_effort && item.confirmed_effort_minutes == null && <Button type="button"
        variant="ghost" onClick={event => setEffort({ item, trigger: event.currentTarget })}>Review Quest effort</Button>}
    </li>)}</ul>
    {effort && <FocusEffortReview vaultId={vaultId} item={effort.item} trigger={effort.trigger}
      onAcknowledged={minutes => {
        // Apply the verified receipt to the current page without dropping loaded history.
        setHistory(current => current && { ...current, items: current.items.map(item =>
          item.id === effort.item.id ? { ...item, confirmed_effort_minutes: minutes } : item) })
        // A concurrent timer save can clear the rows and start a read before this receipt.
        if (inFlight.current) void loader.current()
      }} resolveSavedFocus={() => historyHeading.current} onClose={() => setEffort(null)} />}
    <Button variant="ghost" disabled={busy} onClick={() => { void load(Boolean(history?.next_cursor)) }}>{history?.next_cursor ? 'Load more completed sessions' : 'Refresh history'}</Button>
  </section>
}
