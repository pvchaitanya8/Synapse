import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { readCalendarRestore, reviewCalendarSeries, initialRestoreChoices, restoreRequest, stageCalendarRestore, submitCalendarRestore, type OccurrenceState, type RestoreChoice, type SeriesRestoreReview } from '../platform/calendarSeriesRestore'
import type { RecoveryDraft } from '../platform/drafts'
import { useCalendarStore } from '../store/calendarStore'
import { Button } from './ui/Button'
import Select from './ui/Select'
import { CalendarDays, Download, LoaderCircle, Search, X } from './ui/icons'
import { exportRecoveryDrafts } from './recoveryExport'

const states: Record<OccurrenceState, string> = {
  deleted_with_series: 'Deleted with this series', previously_cancelled: 'Cancelled before series deletion',
  unknown: 'Deletion history unavailable', active: 'Already active',
}

function schedule(event: SeriesRestoreReview['event']): string {
  try {
    const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', ...(event.is_all_day ? {} : { timeStyle: 'short' as const }), timeZone: event.timezone })
    return `${format.format(new Date(event.start_time))} - ${format.format(new Date(event.end_time))}${event.is_all_day ? ' · All day' : ''} · ${event.timezone}`
  } catch { return `${event.start_time} - ${event.end_time} · ${event.timezone}` }
}

type Props = { eventId: string; vaultId: string; onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>; onDiscard: (draft: RecoveryDraft) => void }

export default function CalendarSeriesRestoreReview({ eventId, vaultId, onBusyChange, onSaved, onDiscard }: Props) {
  const [review, setReview] = useState<SeriesRestoreReview | null>(null)
  const [pending, setPending] = useState<RecoveryDraft | undefined>()
  const [choices, setChoices] = useState<Record<string, RestoreChoice | ''>>({})
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(100)
  const sequence = useRef(0)
  const submitting = useRef(false)
  const search = useRef<HTMLInputElement>(null)

  const reload = async (retained?: Record<string, RestoreChoice | ''>) => {
    const request = ++sequence.current
    const guard = browserSessionGuard()
    setLoading(true); setError(null); setReview(null)
    try {
      const stored = await readCalendarRestore(vaultId, eventId)
      guard()
      if (sequence.current !== request) return
      setPending(stored)
      let previous = retained
      if (!previous && stored) previous = Object.fromEntries(restoreRequest(stored).occurrences.map(row => [row.event_id, row.action]))
      const latest = await reviewCalendarSeries(vaultId, eventId)
      guard()
      if (sequence.current !== request) return
      setReview(latest); setChoices(initialRestoreChoices(latest, previous))
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'The saved series could not be loaded.')
    } finally { if (sequence.current === request) setLoading(false) }
  }

  useEffect(() => {
    const lifecycle = sequence
    void reload()
    return () => { lifecycle.current++ }
    // This review owns only the entity selected by its parent; reload is explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, vaultId])

  const submit = async () => {
    if (submitting.current || loading) return
    submitting.current = true; setBusy(true); onBusyChange(true); setError(null); setNotice(null)
    const request = sequence.current
    const guard = browserSessionGuard()
    try {
      const draft = pending?.payload.outcome === 'pending' ? pending : review ? await stageCalendarRestore(review, choices, pending) : null
      guard()
      if (!draft || sequence.current !== request) return
      setPending(draft)
      const result = await submitCalendarRestore(draft)
      guard()
      if (sequence.current !== request) return
      useCalendarStore.setState(state => ({ eventCacheVaultId: state.eventCacheVaultId === vaultId ? null : state.eventCacheVaultId }))
      if (result.cleanupWarning) { setNotice(result.cleanupWarning); return }
      setPending(undefined)
      await onSaved()
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current !== request) return
      const stored = await readCalendarRestore(vaultId, eventId).catch(() => undefined)
      guard()
      if (sequence.current !== request) return
      if (stored) setPending(stored)
      if (stored?.payload.outcome === 'rejected') {
        await reload(choices)
        guard()
        setError('The series changed or a choice is no longer valid. Your choices are retained; review the latest saved version before restoring.')
      } else setError(failure instanceof Error ? failure.message : 'The result is uncertain. Your restore record is still available.')
    } finally {
      submitting.current = false
      if (sequence.current === request || sequence.current === request + 1) { setBusy(false); onBusyChange(false) }
    }
  }

  const awaiting = pending?.payload.outcome === 'pending'
  const invalid = review?.occurrences.some(row => !choices[row.event.id] || (choices[row.event.id] === 'restore' && ['previously_cancelled', 'active'].includes(row.state))) ?? true
  const matches = review?.occurrences.filter(row => `${row.event.title} ${schedule(row.event)} ${states[row.state]}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ?? []
  const selectedCount = review?.occurrences.filter(row => choices[row.event.id] === 'restore').length ?? 0

  return <div className="calendar-series-review" aria-busy={busy || loading}>
    <div className="calendar-series-body">
    {error && <div className="research-error" role="alert">{error}</div>}
    {notice && <p role="status" className="recovery-warning">{notice}</p>}
    {awaiting && <p className="recovery-warning">A restore is awaiting acknowledgment. Retry checks the same saved request; its choices cannot be changed yet.</p>}
    {loading ? <p role="status">Loading saved series...</p> : review ? <>
      <div className="calendar-series-summary"><CalendarDays size={20} aria-hidden="true" /><div><strong>{review.event.title}</strong><p>{schedule(review.event)}</p><code>{review.event.recurrence_rule}</code></div></div>
      <p className="recovery-warning">Previous reminders remain off for the entire series. Set new reminders after restoring.</p>
      <div className="recovery-heading"><h3>Customized occurrences</h3><span>{selectedCount} selected to restore</span></div>
      {review.occurrences.length > 0 && <div className="research-search"><Search size={17} aria-hidden="true" /><input ref={search} aria-label="Search occurrences" placeholder="Search title, date, or status" value={query} onChange={event => { setQuery(event.target.value); setLimit(100) }} />{query && <button type="button" aria-label="Clear occurrence search" onClick={() => { setQuery(''); setLimit(100); search.current?.focus() }}><X size={16} /></button>}</div>}
      <ul className="calendar-series-occurrences" aria-label="Customized occurrences">
        {matches.slice(0, limit).map(row => {
          const restricted = ['previously_cancelled', 'active'].includes(row.state)
          const invalidChoice = restricted && choices[row.event.id] === 'restore'
          return <li key={row.event.id}><div><strong>{row.event.title}</strong><p>{schedule(row.event)}</p><span className="calendar-series-state">{states[row.state]}</span>
            {row.state === 'unknown' && <p>Choose whether this occurrence returns or stays cancelled.</p>}
            {invalidChoice && <p role="alert">This occurrence can no longer be restored with the series. Choose Keep unchanged.</p>}
          </div><div className="calendar-series-choice">{restricted && !invalidChoice ? <span>{row.state === 'active' ? 'Keep active' : 'Keep cancelled'}</span> : <Select<RestoreChoice> ariaLabel={`Restore choice for ${row.event.title}`} value={choices[row.event.id] ?? ''} placeholder="Choose an action" disabled={busy || awaiting} layer="dialog" options={[{ value: 'restore', label: 'Restore occurrence', disabled: restricted }, { value: 'keep', label: restricted ? 'Keep unchanged' : 'Keep cancelled' }]} onValueChange={value => setChoices(old => ({ ...old, [row.event.id]: value }))} />}</div></li>
        })}
      </ul>
      {!matches.length && <p>{review.occurrences.length ? 'No matching occurrences.' : 'There are no customized occurrences in this series.'}</p>}
      {matches.length > limit && <Button variant="ghost" onClick={() => setLimit(value => value + 100)}>Load more occurrences ({matches.length - limit} remaining)</Button>}
    </> : <p>The saved series is unavailable. No new restore can be submitted. A pending request can still be checked, or exported and discarded.</p>}
    </div>
    <div className="research-dialog-actions calendar-series-actions">
      {pending && <><Button variant="ghost" disabled={busy} onClick={() => exportRecoveryDrafts([pending])}><Download size={16} />Export draft</Button><Button variant="ghost" disabled={busy} onClick={() => onDiscard(pending)}>Discard draft</Button></>}
      <Button variant="ghost" disabled={busy || loading} onClick={() => void reload(choices)}>Refresh review</Button>
      <Button disabled={busy || loading || (!awaiting && invalid)} aria-busy={busy} onClick={() => void submit()}><span className="calendar-series-busy-icon" aria-hidden="true">{busy && <LoaderCircle size={16} />}</span>{awaiting ? 'Retry pending restore' : 'Restore reviewed series'}</Button>
    </div>
  </div>
}
