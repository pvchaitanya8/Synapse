import { useEffect, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import DateTimeField from './ui/DateTimeField'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import type { ConnectedAnswer, ConnectedQuestion, ScheduleProposal } from '../platform/synixConnected'
import { useSynixEvidenceEdit } from '../platform/synixEvidenceEdits'
import { validDateTimeValue } from '../utils/civilDate'
import { checkOrSendSynixSchedule, clearSynixSchedule, previewSynixSchedule, stageSynixSchedule,
  type ScheduleDecision, type ScheduleFields, type SchedulePreview } from '../platform/synixScheduleReview'

const utcInput = (value: string) =>
  /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 16) : ''
const editedInstant = (value: string) => validDateTimeValue(value) ? value + ':00Z' : value

export function SynixScheduleAnswerReview({ vaultId, original, answer }: {
  vaultId: string; original: ConnectedQuestion; answer: ConnectedAnswer
}) {
  return <>
    {answer.calendar_evidence?.length ? <ol aria-label="Calendar evidence cited by Synix">
      {answer.calendar_evidence.map(({ number, event }) => <li key={number} value={number}>
        <strong>{event.title}</strong> <time dateTime={event.start_time}>{event.start_time}</time>
      </li>)}
    </ol> : null}
    {answer.schedule_proposals?.length ? <section aria-label="Schedule proposals" className="synix-quest-proposals">
      <h4>Review time-block proposals</h4>
      <p>Eligible events inform the proposals. Review availability in Chrono.</p>
      {answer.eligible_coverage === 'limited' && <p>Calendar evidence is limited for this period.</p>}
      {answer.schedule_proposals.map(proposal => <SynixScheduleProposalReview key={proposal.number}
        vaultId={vaultId} original={original} proposal={proposal} />)}
    </section> : null}
  </>
}

function SynixScheduleProposalReview({ vaultId, original, proposal }: {
  vaultId: string; original: ConnectedQuestion; proposal: ScheduleProposal
}) {
  const suggested = { title: proposal.fields.title, start_time: proposal.fields.start_time, end_time: proposal.fields.end_time }
  const item = 'schedule:' + proposal.number
  const [fields, setFields] = useSynixEvidenceEdit<ScheduleFields>(item + ':fields', suggested)
  const [review, setReview] = useState<{ value: SchedulePreview; decision: ScheduleDecision['decision'] } | null>(null)
  const [result, setResult] = useSynixEvidenceEdit<'approved' | 'dismissed' | null>(item + ':result', null)
  const [pending, setPending] = useSynixEvidenceEdit<RecoveryDraft | null>(item + ':pending', null)
  const [retry, setRetry] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const origin = useRef<HTMLElement | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  const run = async (action: (signal: AbortSignal, current: () => void) => Promise<void>) => {
    if (request.current) return
    const active = new AbortController(), guard = browserSessionGuard()
    request.current = active
    const current = () => { guard(); active.signal.throwIfAborted() }
    setBusy(true); setError(''); setRetry(false)
    try { await action(active.signal, current) }
    catch (failure) {
      try {
        current()
        setError(failure instanceof Error ? failure.message : 'The schedule decision could not be verified.')
      } catch { /* A retired browser cannot publish an outcome. */ }
    } finally {
      if (request.current === active) request.current = null
      if (!active.signal.aborted) setBusy(false)
    }
  }

  const preview = (decision: ScheduleDecision['decision'], trigger: HTMLElement) => {
    origin.current = trigger
    void run(async (signal, current) => {
      const value = await previewSynixSchedule(vaultId, original, proposal.number,
        decision === 'approve' ? { ...fields, title: fields.title.trim() } : suggested, signal)
      current()
      setReview({ value, decision })
    })
  }
  const finish = async (draft: RecoveryDraft, checkOnly: boolean, signal: AbortSignal, current: () => void) => {
    try {
      const receipt = await checkOrSendSynixSchedule(draft, signal, checkOnly)
      current()
      setResult(receipt.time_block_id ? 'approved' : 'dismissed')
      setPending(null)
      if (!await clearSynixSchedule(draft).catch(() => false)) {
        current()
        setError('The decision is recorded. Its local copy remains in Recovery.')
      }
    } catch (failure) {
      current()
      if (checkOnly && failure instanceof BrowserRequestError && failure.status === 404) setRetry(true)
      throw failure
    }
  }
  const confirm = () => {
    if (!review) return
    void run(async (signal, current) => {
      const retained = await stageSynixSchedule(vaultId, original, review.value, review.decision)
      current()
      setPending(retained); setReview(null)
      await finish(retained, false, signal, current)
    })
  }

  const locked = busy || Boolean(pending || review || result)
  const valid = fields.title.trim() && utcInput(fields.start_time) && utcInput(fields.end_time)
    && Date.parse(fields.start_time) < Date.parse(fields.end_time)
  return <section className="synix-quest-review" aria-label={proposal.label} aria-busy={busy}>
    <header><h5>{proposal.label}</h5><p>{proposal.rationale}</p></header>
    {!result && <fieldset disabled={locked}>
      <legend>Time-block fields</legend>
      <label>Time-block title<input value={fields.title} maxLength={200}
        onChange={event => setFields({ ...fields, title: event.target.value })} /></label>
      <DateTimeField ariaLabel="Proposed start" timeZone="UTC" disabled={locked}
        value={utcInput(fields.start_time) || fields.start_time} onValueChange={start => setFields({ ...fields, start_time: editedInstant(start) })} />
      <DateTimeField ariaLabel="Proposed end" timeZone="UTC" disabled={locked}
        value={utcInput(fields.end_time) || fields.end_time} onValueChange={end => setFields({ ...fields, end_time: editedInstant(end) })} />
    </fieldset>}
    {!locked && <div className="research-dialog-actions">
      <Button variant="ghost" size="sm" onClick={event => preview('dismiss', event.currentTarget)}>Review dismissal</Button>
      <Button size="sm" disabled={!valid} onClick={event => preview('approve', event.currentTarget)}>Review time block</Button>
    </div>}
    {pending && <div className="research-dialog-actions">
      <Button variant="ghost" disabled={busy} onClick={() => void run((signal, current) => finish(pending, true, signal, current))}>Check schedule decision</Button>
      {retry && <Button disabled={busy} onClick={() => void run((signal, current) => finish(pending, false, signal, current))}>Retry exact decision</Button>}
    </div>}
    {result && <p role="status">{result === 'approved' ? 'Time block saved to Chrono.' : 'Proposal dismissed.'}</p>}
    {error && <p role="alert" className="synix-errors">{error}</p>}
    {review && <ConfirmDialog title={review.decision === 'approve' ? 'Approve this time block' : 'Dismiss this schedule proposal'}
      body={review.decision === 'approve' ? 'Save this one private time block with the reviewed UTC schedule.' : 'Record your dismissal of this proposal.'}
      confirmLabel={review.decision === 'approve' ? 'Create time block' : 'Dismiss proposal'} onConfirm={confirm}
      onCancel={() => setReview(null)} isBusy={busy} returnFocus={origin.current}>
      <dl className="synix-quest-preview">
        <div><dt>Title</dt><dd>{review.value.fields.title}</dd></div>
        <div><dt>Start (UTC)</dt><dd>{review.value.fields.start_time}</dd></div>
        <div><dt>End (UTC)</dt><dd>{review.value.fields.end_time}</dd></div>
        <div><dt>Calendar evidence</dt><dd>{review.value.eligible_coverage === 'limited' ? 'Limited results' : 'Eligible events'}</dd></div>
        <div><dt>Expires</dt><dd>{review.value.expires_at}</dd></div>
      </dl>
    </ConfirmDialog>}
  </section>
}
