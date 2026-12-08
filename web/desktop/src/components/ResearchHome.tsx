import SapphireDashboard from './SapphireDashboard'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Bell, CalendarDays, CheckSquare, FileText, Inbox, Plus, SquarePen } from './ui/icons'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { addCalendarDays, dateKeyAt, startOfDateIso } from '../utils/calendarModel'
import { homeDate, homeDueDay, homeDueLabel, homeUpcoming } from '../utils/homeModel'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { FOCUS_HISTORY_CHANGED, loadFocusSummary, type FocusSummary } from '../platform/focusHistory'
import { loadConfirmedSynixActions } from '../platform/synixConnected'

type Props = {
  vaultId: string
  userName?: string
  busy: boolean
  onCreatePage: () => void
  onCreateCanvas: () => void
  onNavigate: (route: string) => void
}

type Resource = 'quests' | 'captures' | 'events'
type LoadState = { state: 'loading' | 'ready' | 'error'; error?: string }
type HomeLoad = { scope: string; resources: Record<Resource, LoadState>; retryErrors?: string[] }
const loadingResources: HomeLoad['resources'] = { quests: { state: 'loading' }, captures: { state: 'loading' }, events: { state: 'loading' } }

function SectionFeedback({ state, label, hasItems }: { state: LoadState; label: string; hasItems: boolean }) {
  if (state.state === 'ready') return null
  return <p className={state.state === 'error' ? 'research-error' : 'research-subtitle'} role={state.state === 'loading' ? 'status' : undefined}>
    {state.state === 'loading' ? `Loading ${label}...` : `Could not refresh ${label}. ${hasItems ? 'Shown items may be out of date.' : 'This list is unavailable, not empty.'}`}
  </p>
}

export default function ResearchHome({ vaultId, userName, busy, onCreatePage, onCreateCanvas, onNavigate }: Props) {
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const quests = useQuestStore((state) => state.quests)
  const loadQuests = useQuestStore((state) => state.loadQuests)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const setCaptureOpen = useCaptureStore((state) => state.setOverlayOpen)
  const events = useCalendarStore((state) => state.events)
  const loadEventsForRange = useCalendarStore((state) => state.loadEventsForRange)
  const setActiveEventId = useCalendarStore((state) => state.setActiveEventId)
  const setSelectedDate = useCalendarStore((state) => state.setSelectedDate)
  const timeZone = useCalendarStore((state) => state.displayTimezone)
  const [now, setNow] = useState(() => Date.now())
  const today = dateKeyAt(new Date(now), timeZone)
  const scope = `${vaultId}:${timeZone}:${today}`
  const [focus, setFocus] = useState<{ scope: string; state: 'loading' | 'ready' | 'error'; value?: FocusSummary }>({ scope, state: 'loading' })
  const [confirmedActions, setConfirmedActions] = useState<{ scope: string; value: number | 'loading' | null }>({ scope, value: 'loading' })
  const [loadState, setLoadState] = useState<HomeLoad>({ scope, resources: loadingResources })
  const request = useRef(0)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  const resources = loadState.scope === scope ? loadState.resources : loadingResources
  const loading = Object.values(resources).some(resource => resource.state === 'loading')
  const failures = [...Object.values(resources).flatMap(resource => resource.error ? [resource.error] : []),
    ...(loading && loadState.scope === scope ? loadState.retryErrors ?? [] : [])]

  useEffect(() => {
    let current = true, sequence = 0
    let controller: AbortController | null = null
    const guard = workspaceSessionGuard()
    const refreshFocus = async () => {
      const request = ++sequence
      controller?.abort(); controller = new AbortController()
      setFocus({ scope, state: 'loading' })
      try {
        const value = await loadFocusSummary(vaultId, startOfDateIso(today, timeZone), startOfDateIso(addCalendarDays(today, 1), timeZone), controller.signal)
        guard(); if (current && sequence === request) setFocus({ scope, state: 'ready', value })
      } catch {
        try { guard(); if (current && sequence === request) setFocus({ scope, state: 'error' }) } catch { /* Retired readings cannot publish. */ }
      }
    }
    void refreshFocus()
    const changed = () => { void refreshFocus() }
    window.addEventListener(FOCUS_HISTORY_CHANGED, changed)
    return () => { current = false; sequence++; controller?.abort(); window.removeEventListener(FOCUS_HISTORY_CHANGED, changed) }
  }, [scope, vaultId, today, timeZone])

  useEffect(() => {
    let request: AbortController | null = null
    const guard = workspaceSessionGuard()
    const refresh = async () => {
      request?.abort()
      const current = new AbortController()
      request = current
      setConfirmedActions({ scope, value: 'loading' })
      const result = await loadConfirmedSynixActions(vaultId, startOfDateIso(today, timeZone),
        startOfDateIso(addCalendarDays(today, 1), timeZone), current.signal).catch(() => null)
      try {
        guard()
        if (!current.signal.aborted) setConfirmedActions({ scope, value: result })
      } catch { /* Retired readings cannot publish. */ }
    }
    const visible = () => {
      if (document.visibilityState === 'visible') void refresh()
      else request?.abort()
    }
    void refresh()
    document.addEventListener('visibilitychange', visible)
    return () => { request?.abort(); document.removeEventListener('visibilitychange', visible) }
  }, [scope, timeZone, today, vaultId])

  useEffect(() => {
    const update = () => setNow(Date.now())
    const visible = () => { if (document.visibilityState === 'visible') update() }
    const timer = window.setInterval(update, 60_000)
    document.addEventListener('visibilitychange', visible)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', visible) }
  }, [])

  const load = useCallback(async () => {
    if (inFlight.current || !mounted.current) return
    const sequence = ++request.current
    const guard = workspaceSessionGuard()
    const current = () => { guard(); return mounted.current && request.current === sequence }
    inFlight.current = true
    setLoadState(state => {
      const previous = state.scope === scope ? state.resources : loadingResources
      return { scope, retryErrors: Object.values(previous).flatMap(resource => resource.error ? [resource.error] : []), resources: {
        quests: { state: 'loading', error: previous.quests.error },
        captures: { state: 'loading', error: previous.captures.error },
        events: { state: 'loading', error: previous.events.error },
      } }
    })
    const tasks: Array<[Resource, () => Promise<void>]> = [
      ['quests', () => loadQuests(vaultId)], ['captures', loadCaptures],
      ['events', () => loadEventsForRange(vaultId, startOfDateIso(today, timeZone), startOfDateIso(addCalendarDays(today, 8), timeZone), { refresh: true })],
    ]
    try {
      await Promise.all(tasks.map(async ([key, action]) => {
        let result: LoadState
        try { await action(); result = { state: 'ready' } }
        catch (failure) { result = { state: 'error', error: failure instanceof Error ? failure.message : 'Workspace data is unavailable.' } }
        try {
          if (current()) setLoadState(state => state.scope !== scope ? state : { ...state, resources: { ...state.resources, [key]: result } })
        } catch { /* Retired reads cannot publish Home feedback. */ }
      }))
    } finally {
      if (request.current === sequence) inFlight.current = false
    }
  }, [loadCaptures, loadEventsForRange, loadQuests, vaultId, today, timeZone, scope])

  const retireLoad = useCallback(() => { mounted.current = false; request.current++; inFlight.current = false }, [])

  useEffect(() => {
    mounted.current = true
    inFlight.current = false
    const frame = window.requestAnimationFrame(() => { void load() })
    return () => { retireLoad(); window.cancelAnimationFrame(frame) }
  }, [load, retireLoad])

  const actionableQuests = useMemo(() => quests
    .filter((quest) => quest.vault_id === vaultId && !quest.is_deleted && quest.status !== 'done')
    .sort((left, right) => {
      const leftUrgency = homeDueDay(left.due_date, timeZone) ?? '9999-12-31'
      const rightUrgency = homeDueDay(right.due_date, timeZone) ?? '9999-12-31'
      return leftUrgency.localeCompare(rightUrgency) || Number(right.is_starred) - Number(left.is_starred) || left.ordering_index.localeCompare(right.ordering_index)
    })
    .slice(0, 5), [quests, vaultId, timeZone])

  const inboxCaptures = useMemo(() => captures
    .filter((capture) => capture.vault_id === vaultId && !capture.is_deleted && !capture.is_triaged)
    .sort((left, right) => Number(Boolean(right.is_pinned)) - Number(Boolean(left.is_pinned)) || new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime())
    .slice(0, 4), [captures, vaultId])

  const upcoming = useMemo(() => homeUpcoming(events, vaultId, now, timeZone), [events, now, vaultId, timeZone])
  const upcomingEvents = upcoming.items

  const recentWork = useMemo(() => [
    ...pages.filter((page) => page.vault_id === vaultId && !page.is_deleted).map((page) => ({ id: page.id, title: page.title, updatedAt: page.updated_at, type: 'page' as const })),
    ...canvases.filter((canvas) => canvas.vault_id === vaultId && !canvas.is_deleted).map((canvas) => ({ id: canvas.id, title: canvas.title, updatedAt: canvas.updated_at, type: 'canvas' as const })),
  ].sort((left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()).slice(0, 6), [canvases, pages, vaultId])

  const beginCapture = () => {
    setCaptureOpen(true)
    onNavigate('inbox')
  }

  const questRail = (
    <section className="research-home-section" aria-labelledby="home-quests"><header><div><CheckSquare size={17} /><h2 id="home-quests">Next actions</h2>{(resources.quests.state === 'ready' || actionableQuests.length > 0) && <span>{actionableQuests.length}</span>}</div><button type="button" onClick={() => onNavigate('quests')}>View quests<ArrowUpRight size={14} /></button></header><div className="research-home-list"><SectionFeedback state={resources.quests} label="quests" hasItems={actionableQuests.length > 0} />{actionableQuests.map((quest) => { const due = homeDueLabel(quest.due_date, today, timeZone); return <button key={quest.id} type="button" onClick={() => { setActiveQuestId(quest.id); onNavigate('quests') }}><span className="research-home-status" data-priority={quest.priority} /><span><strong>{quest.title}</strong><small>{quest.category ?? 'Quest'}{due ? ` · ${due}` : ''}</small></span><ArrowUpRight size={14} /></button> })}{!actionableQuests.length && resources.quests.state === 'ready' && <p>No active quests. Your day is clear.</p>}</div></section>
  )
  const questDeadlineCount = quests.filter(quest => {
    const due = homeDueDay(quest.due_date, timeZone)
    return quest.vault_id === vaultId && !quest.is_deleted && quest.status !== 'done'
      && due !== null && due >= today && due < addCalendarDays(today, 7)
  }).length

  return <div>
    <SapphireDashboard name={userName?.split(' ')[0] || 'Welcome back'} headingPrefix={userName ? 'Welcome back, ' : undefined}
      workspaceDate={<time dateTime={today}>{new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(now))}</time>}
      questRail={questRail} persistPreferences onCapture={beginCapture} captureDisabled={busy} onNavigate={route => onNavigate(route === 'pages' ? 'databank' : route)}
      readings={{
        synix: confirmedActions.scope !== scope || confirmedActions.value === 'loading' ? 'loading'
          : confirmedActions.value === null ? undefined : { value: confirmedActions.value, detail: 'Reviewed Quests and time blocks saved today · this vault' },
        focus: focus.scope !== scope || focus.state === 'loading' ? 'loading' : focus.state === 'ready' && focus.value
          ? { value: focus.value.completed_seconds / 60, detail: 'Completed minutes today · this vault' } : undefined,
        quests: resources.quests.state === 'ready'
          ? { value: quests.filter(quest => quest.vault_id === vaultId && !quest.is_deleted && quest.status === 'done').length, detail: 'In this vault' }
          : resources.quests.state === 'loading' ? 'loading' : undefined,
        captures: resources.captures.state === 'ready'
          ? { value: captures.filter(capture => capture.vault_id === vaultId && !capture.is_deleted).length, detail: 'In this vault' }
          : resources.captures.state === 'loading' ? 'loading' : undefined,
        deadlines: resources.quests.state === 'ready'
          ? { value: questDeadlineCount, detail: 'Quest due dates · 7 days from today' }
          : resources.quests.state === 'loading' ? 'loading' : undefined,
      }} />
    <div className="research-home research-home-dashboard">
      <div className="research-quick-actions">
        <button type="button" disabled={busy} onClick={onCreatePage}><FileText size={19} /><span><strong>New page</strong><small>Start writing</small></span><Plus size={16} /></button>
        <button type="button" disabled={busy} onClick={onCreateCanvas}><SquarePen size={19} /><span><strong>New canvas</strong><small>Map an idea</small></span><Plus size={16} /></button>
      </div>

      {failures.length > 0 && <div className="research-home-error" role="alert" aria-busy={loading}><span>Some workspace data could not be refreshed: {Array.from(new Set(failures)).join(' ')}</span><button type="button" aria-disabled={loading} onClick={() => void load()}>Try again</button></div>}
      {loading && failures.length === 0 && <div className="research-home-loading" role="status">Refreshing your workspace...</div>}

      <div className="research-home-grid">

        <section className="research-home-section" aria-labelledby="home-captures"><header><div><Inbox size={17} /><h2 id="home-captures">Capture inbox</h2>{(resources.captures.state === 'ready' || inboxCaptures.length > 0) && <span>{inboxCaptures.length}</span>}</div><button type="button" onClick={() => onNavigate('inbox')}>Open capture<ArrowUpRight size={14} /></button></header><div className="research-home-list"><SectionFeedback state={resources.captures} label="captures" hasItems={inboxCaptures.length > 0} />{inboxCaptures.map((capture) => <button key={capture.id} type="button" onClick={() => onNavigate(`inbox?capture=${capture.id}`)}><span className="research-home-kind"><FileText size={15} /></span><span><strong>{capture.title.trim() || 'Untitled capture'}</strong><small>{capture.body.replace(/^- \[[xX ]\]\s?/gm, '').replace(/\s+/g, ' ').trim() || 'Empty note'}</small></span>{capture.reminder_at ? <Bell size={14} /> : <ArrowUpRight size={14} />}</button>)}{!inboxCaptures.length && resources.captures.state === 'ready' && <p>Nothing waiting to be filed.</p>}</div></section>

        <section className="research-home-section" aria-labelledby="home-events"><header><div><CalendarDays size={17} /><h2 id="home-events">Upcoming</h2>{(resources.events.state === 'ready' || upcomingEvents.length > 0) && <span>{upcomingEvents.length}</span>}</div><button type="button" onClick={() => onNavigate('calendar')}>Open calendar<ArrowUpRight size={14} /></button></header><div className="research-home-list"><SectionFeedback state={resources.events} label="calendar events" hasItems={upcomingEvents.length > 0} />{upcoming.unavailable.length > 0 && <p className="research-error">Some saved events have an invalid schedule. Open Calendar to review them.</p>}{upcomingEvents.map((item) => <button key={item.key} type="button" onClick={() => { setSelectedDate(dateKeyAt(item.startTime, timeZone)); setActiveEventId(item.event.id, item.isOccurrence ? item.occurrenceStart : null); onNavigate('calendar') }}><span className="research-home-date"><strong>{new Intl.DateTimeFormat(undefined, { timeZone, day: '2-digit' }).format(new Date(item.startTime))}</strong><small>{new Intl.DateTimeFormat(undefined, { timeZone, month: 'short' }).format(new Date(item.startTime))}</small></span><span><strong>{item.event.title}</strong><small>{item.event.is_all_day ? `All day · ${homeDate(item.startTime, timeZone, false)}` : homeDate(item.startTime, timeZone)}</small></span><ArrowUpRight size={14} /></button>)}{!upcomingEvents.length && !upcoming.unavailable.length && resources.events.state === 'ready' && <p>No upcoming events in the next week.</p>}</div></section>

        <section className="research-home-section" aria-labelledby="home-recent"><header><div><FileText size={17} /><h2 id="home-recent">Continue working</h2><span>{recentWork.length}</span></div><button type="button" onClick={() => onNavigate('pages')}>Browse library<ArrowUpRight size={14} /></button></header><div className="research-home-list">{recentWork.map((item) => <button key={`${item.type}-${item.id}`} type="button" onClick={() => onNavigate(`${item.type}/${item.id}`)}><span className="research-home-kind">{item.type === 'canvas' ? <SquarePen size={15} /> : <FileText size={15} />}</span><span><strong>{item.title || `Untitled ${item.type}`}</strong><small>Updated {homeDate(item.updatedAt, timeZone)}</small></span><ArrowUpRight size={14} /></button>)}{!recentWork.length && <p>Your recent pages and canvases will appear here.</p>}</div></section>
      </div>
    </div>
  </div>
}
