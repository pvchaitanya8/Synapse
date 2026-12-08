import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/Button'
import DateField from './ui/DateField'
import { useCalendarStore } from '../store/calendarStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { browserSessionGuard } from '../platform/browserSession'
import { currentSynixEvidenceVersion, previewSynixCalendar, watchSynixEvidenceChanges, type SynixCalendarPreview } from '../platform/synixConnected'
import { addCalendarDays, startOfDateIso, todayDateKey } from '../utils/calendarModel'
import { isDateValue } from '../utils/civilDate'

export default function SynixCalendarScopePreview({ vaultId, modeGeneration, onPreview }: {
  vaultId: string; modeGeneration: number; onPreview: (value: SynixCalendarPreview | null) => void
}) {
  const zone = useCalendarStore(state => state.displayTimezone)
  const [day, setDay] = useState(() => todayDateKey(zone))
  const [checks, setChecks] = useState<{ key: string; value: SynixCalendarPreview | null } | null>(null)
  const [binding, setBinding] = useState<string | null>(null)
  const request = useRef<AbortController | null>(null)
  const key = JSON.stringify([vaultId, modeGeneration, day, zone])
  const result = checks?.key === key ? checks : null
  useEffect(() => {
    const retire = () => {
      request.current?.abort()
      setChecks(null)
      setBinding(null)
      onPreview(null)
    }
    retire()
    const hide = () => {
      if (document.visibilityState !== 'visible') retire()
    }
    const stopWatching = watchSynixEvidenceChanges(retire)
    document.addEventListener('visibilitychange', hide)
    return () => {
      stopWatching()
      request.current?.abort()
      onPreview(null)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [key, onPreview])

  const openPreview = async () => {
    const version = currentSynixEvidenceVersion()
    if (!isDateValue(day) || version === null || document.visibilityState !== 'visible') return
    request.current?.abort()
    const active = new AbortController(), guard = browserSessionGuard()
    request.current = active
    onPreview(null)
    setBinding(key); setChecks(null)
    const current = () => {
      guard()
      return !active.signal.aborted && useWorkspaceStore.getState().activeVaultId === vaultId
        && currentSynixEvidenceVersion() === version && document.visibilityState === 'visible'
    }
    try {
      const value = await previewSynixCalendar(vaultId, {
        start_time: startOfDateIso(day, zone),
        end_time: startOfDateIso(addCalendarDays(day, 1), zone),
        timezone: zone,
      }, modeGeneration, active.signal)
      if (current()) {
        setChecks({ key, value })
        onPreview(value)
      }
    } catch {
      try { if (current()) setChecks({ key, value: null }) } catch { /* The workspace retired. */ }
    } finally {
      if (request.current === active && !active.signal.aborted) setBinding(null)
    }
  }
  const format = new Intl.DateTimeFormat(undefined, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' })
  return <section className="synix-scope-question" aria-label="Calendar context preview">
    <h3>Calendar context</h3>
    <DateField ariaLabel="Calendar preview date" value={day} onValueChange={value => { onPreview(null); setDay(value) }} timeZone={zone} />
    <Button size="sm" variant="ghost" disabled={!isDateValue(day) || binding === key} onClick={() => void openPreview()}>Preview eligible events</Button>
    {binding === key && <p role="status">Checking eligible events…</p>}
    {result && (result.value ? <>
      <p>Eligible Calendar events only. Availability and time blocks are outside this preview.</p>
      {result.value.coverage === 'limited' && <p role="status">The eligible results are limited for this period.</p>}
      {result.value.occurrences.length ? <ul aria-label="Eligible Calendar events" className="synix-scope-list">
        {result.value.occurrences.map(event => <li key={event.event_id + ':' + event.original_start}>
          <div><strong>{event.title}</strong><small>{event.is_all_day ? 'All-day event' : format.format(new Date(event.start_time))}</small></div>
        </li>)}
      </ul> : result.value.coverage === 'complete_for_eligible_calendar' && <p>No eligible Calendar events in this period.</p>}
    </> : <p className="synix-errors" role="alert">Calendar context could not be verified.</p>)}
  </section>
}
