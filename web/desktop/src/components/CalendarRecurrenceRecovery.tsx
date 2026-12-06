import { useEffect, useRef, useState } from 'react'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import { clearReviewedRecurrence, retireReviewedRecurrence, reviewedRecurrenceValues, verifyReviewedRecurrence } from '../platform/calendarRecurrenceReview'
import type { RecoveryDraft } from '../platform/drafts'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'

export default function CalendarRecurrenceRecovery({ draft, onBusyChange, onSaved, onDiscard }: {
  draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>; onDiscard: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(false)
  const [retired, setRetired] = useState(false)
  const [retireOpen, setRetireOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const values = reviewedRecurrenceValues(draft)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  const reconcile = async (action: 'inspect' | 'apply' | 'retire') => {
    if (request.current || (action !== 'inspect' && !retry)) return
    const active = new AbortController(), guard = browserSessionGuard()
    const current = () => { guard(); active.signal.throwIfAborted() }
    request.current = active
    setRetry(false); setRetired(false); setRetireOpen(false)
    setMessage(''); setError(''); setBusy(true); onBusyChange(true)
    try {
      if (action === 'retire') {
        await retireReviewedRecurrence(draft, active.signal)
        current()
        setRetired(true)
        setMessage('The original change is retired. You can remove its protected local copy.')
        return
      }
      await verifyReviewedRecurrence(draft, active.signal, action === 'inspect')
      current()
      setMessage('The recurring change was saved.')
      const cleared = await clearReviewedRecurrence(draft).catch(() => false)
      current()
      if (cleared) await onSaved()
      else setError('The saved change still has a protected local copy. Reopen Recovery to check it.')
    } catch (failure) {
      try {
        current()
        if (failure instanceof BrowserRequestError && failure.status === 410
          && failure.message === 'The original recurring change was retired.') {
          setRetired(true)
          setMessage('The original change is retired. You can remove its protected local copy.')
        } else if (action === 'inspect' && failure instanceof BrowserRequestError && failure.status === 404
          && failure.message === 'No receipt exists for this recurrence change.') {
          setRetry(true)
          setMessage('No saved receipt was found. Retry the original change or retire it so a delayed request cannot apply.')
        } else setError(failure instanceof Error ? failure.message : 'The original recurring change could not be verified.')
      } catch { /* The retired browser cannot show the result. */ }
    } finally {
      request.current = null
      if (!active.signal.aborted) { setBusy(false); onBusyChange(false) }
    }
  }

  return <div aria-busy={busy}>
    <p>Check whether the original recurring change was saved before trying again.</p>
    {retry && values && <dl className="calendar-recurrence-summary">
      {[['Title', values.title], ['Scope', values.recurrence_edit_mode], ['Occurrence', values.occurrence_start],
        ['Start', values.start_time], ['End', values.end_time], ['Timezone', values.timezone],
        ['Location', values.location], ['Recurrence', values.recurrence_rule]].map(([label, value]) =>
        typeof label === 'string' && typeof value === 'string' ? <div key={label}><dt>{label}</dt><dd>{value}</dd></div> : null)}
    </dl>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="research-dialog-actions">
      <Button disabled={busy} onClick={() => void reconcile('inspect')}>Check recurring change</Button>
      {retry && <>
        <Button disabled={busy} onClick={() => void reconcile('apply')}>Retry original recurring change</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setRetireOpen(true)}>Retire original recurring change</Button>
      </>}
      {retired && <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard local copy</Button>}
    </div>
    {retireOpen && <ConfirmDialog workspace title="Retire this recurring change?"
      body="A delayed copy of this request will be rejected. Saved Calendar events stay as they are."
      confirmLabel="Retire change" onCancel={() => setRetireOpen(false)} onConfirm={() => void reconcile('retire')} />}
  </div>
}
