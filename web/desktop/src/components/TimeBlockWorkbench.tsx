import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import CalendarOffsetChoice from './CalendarOffsetChoice'
import ConfirmDialog from './ConfirmDialog'
import DateTimeField from './ui/DateTimeField'
import { Button } from './ui/Button'
import { browserSessionGuard, type BrowserDraftLease } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { checkTimeBlock, previewTimeBlock, readTimeBlockForm, readTimeBlockOperation, stageTimeBlock, submitTimeBlock,
  timeBlockCheckpoint, type TimeBlockForm, type TimeBlockReview } from '../platform/timeBlockReview'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import { useWorkspaceStore } from '../store/workspaceStore'
import { resolveCalendarSchedule } from '../utils/calendarModel'
import '../styles/calendar.css'

type EditorProps = { vaultId: string; initial: TimeBlockForm; previous?: RecoveryDraft; trigger?: HTMLElement | null
  embedded?: boolean; onClose: () => void; onSaved?: () => Promise<void>; onBusyChange?: (busy: boolean) => void
  completion?: { done: boolean; toggle: () => Promise<void> }
  onBeforeLeave?: (callback: (() => Promise<void>) | null) => void }

const message = (error: unknown) => error instanceof Error ? error.message : 'The time-block action could not be verified.'

function ReviewedInterval({ start, end, zone }: { start: string; end: string; zone: string }) {
  const format = new Intl.DateTimeFormat(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
    timeZoneName: 'longOffset', timeZone: zone,
  })
  return <><span>Starts <time dateTime={start}>{format.format(new Date(start))}</time></span>
    <br /><span>Ends <time dateTime={end}>{format.format(new Date(end))}</time></span>
    <br /><small>{zone} · {start} to {end}</small></>
}

export default function TimeBlockWorkbench({ vaultId, initial, previous, trigger, embedded, onClose, onSaved,
  onBusyChange, onBeforeLeave, completion }: EditorProps) {
  const [form, setForm] = useState(initial)
  const [review, setReview] = useState<TimeBlockReview | null>(null)
  const [original, setOriginal] = useState<RecoveryDraft | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [checkedOutcome, setCheckedOutcome] = useState<'unrecorded' | 'rejected' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)
  const request = useRef<AbortController | null>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const dirty = Boolean(previous) || JSON.stringify(form) !== JSON.stringify(initial)
  const activeVault = useWorkspaceStore(state => state.activeVaultId)
  const create = useCallback((lease: BrowserDraftLease, vault: string, editor: string) =>
    timeBlockCheckpoint(lease, vault, editor, previous ?? null), [previous])
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId, entityId: form.id, values: form,
    composing, frozen: Boolean(review), dirty: dirty && !original, label: 'Time-block schedule', prefix: 'time-block',
    previous, create, onLeave: onClose, registerNavigation: !embedded })
  const keep = checkpoint.keep
  const interval = resolveCalendarSchedule(form.from, form.through, form.zone, false,
    { start: form.startOffset, end: form.endOffset })
  const valid = dirty && form.title.trim().length > 0 && interval.error === null

  useLayoutEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (!onBeforeLeave) return
    onBeforeLeave(dirty && !original ? keep : null)
    return () => onBeforeLeave(null)
  }, [dirty, keep, onBeforeLeave, original])

  const run = async (action: (signal: AbortSignal, current: () => void) => Promise<void>) => {
    if (request.current || activeVault !== vaultId || checkpoint.paused) return
    const controller = new AbortController(), guard = browserSessionGuard()
    const current = () => {
      controller.signal.throwIfAborted()
      guard()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) throw new Error('The time-block Vault changed.')
    }
    request.current = controller; setBusy(true); onBusyChange?.(true); setError(null)
    try { await action(controller.signal, current) }
    catch (failure) { try { current(); setError(message(failure)) } catch { /* The editor retired. */ } }
    finally {
      request.current = null
      try { current(); setBusy(false); onBusyChange?.(false) } catch { /* Retired UI cannot publish. */ }
    }
  }

  const confirm = () => void run(async (signal, current) => {
    if (acknowledged) { await onSaved?.(); current(); onClose(); return }
    if (original) {
      const outcome = await checkTimeBlock(original)
      current()
      if (outcome.state !== 'recorded') { setCheckedOutcome(outcome.state); return }
      setAcknowledged(true)
      if (outcome.warning) { setError(outcome.warning); return }
      await onSaved?.()
      current(); onClose()
      return
    }
    if (!valid || composing) return
    if (!review) {
      const next = await previewTimeBlock(vaultId, form, signal)
      current(); setReview(next)
      return
    }
    await checkpoint.beforeSubmit()
    current()
    const source = checkpoint.retainedDraft()
    if (!source) throw new Error('Keep the original schedule before saving.')
    const retained = await stageTimeBlock(vaultId, review, source)
    current(); checkpoint.transferred(source); setOriginal(retained)
    const warning = await submitTimeBlock(retained)
    current(); setAcknowledged(true)
    if (warning) { setError(warning); return }
    await onSaved?.()
    current(); onClose()
  })

  const cancel = () => void run(async (_signal, current) => {
    if (original || acknowledged) { onClose(); return }
    if (review) { checkpoint.resume(); current(); setReview(null); return }
    await checkpoint.close()
  })
  const title = acknowledged ? 'Time block saved' : review ? 'Confirm time block' : form.baseline ? 'Edit time block' : 'New time block'
  const action = acknowledged ? 'Done' : original ? 'Check original save' : review ? 'Save time block' : 'Review schedule'
  const disabled = busy || composing || (!acknowledged && !valid) || Boolean(checkedOutcome) || activeVault !== vaultId
  const contents = <>
    {activeVault !== vaultId ? <p role="alert">Open the original Vault to resume this schedule.</p> : review ? <dl className="calendar-block-diff">
      {review.previous && <><dt>Saved interval</dt><dd><ReviewedInterval start={review.previous.start_time} end={review.previous.end_time} zone={form.zone} /></dd></>}
      <dt>{review.schedule.title}</dt><dd><ReviewedInterval start={review.schedule.start_time} end={review.schedule.end_time} zone={form.zone} /></dd>
    </dl> : <div className="calendar-schedule-fields" onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}>
      <label className="calendar-field"><span>Title</span><input ref={titleInput} maxLength={200} disabled={busy}
        value={form.title} onChange={event => setForm(value => ({ ...value, title: event.target.value }))} /></label>
      <DateTimeField ariaLabel="Block starts" value={form.from} timeZone={form.zone} disabled={busy}
        onValueChange={from => setForm(value => ({ ...value, from, startOffset: null }))} />
      <CalendarOffsetChoice label="Block start time" local={form.from} timeZone={form.zone} value={form.startOffset} disabled={busy}
        onChange={startOffset => setForm(value => ({ ...value, startOffset }))} />
      <DateTimeField ariaLabel="Block ends" value={form.through} timeZone={form.zone} disabled={busy}
        onValueChange={through => setForm(value => ({ ...value, through, endOffset: null }))} />
      <CalendarOffsetChoice label="Block end time" local={form.through} timeZone={form.zone} value={form.endOffset} disabled={busy}
        onChange={endOffset => setForm(value => ({ ...value, endOffset }))} />
      {interval.error && <p className="calendar-form-error" role="status">{interval.error}</p>}
      {completion && <Button type="button" variant="ghost" disabled={busy || dirty} onClick={() => void run(async (_signal, current) => {
        await completion.toggle(); current(); onClose()
      })}>{completion.done ? 'Mark incomplete' : 'Mark complete'}</Button>}
    </div>}
    {original && !acknowledged && error && <p role="status">Outcome unknown. The exact schedule is kept in Recovery drafts.</p>}
    {checkedOutcome && <p role="status">{checkedOutcome === 'rejected'
      ? 'The saved schedule changed. Open Recovery drafts to export or discard this earlier review.'
      : 'No save was recorded. Open Recovery drafts to retry the exact schedule.'}</p>}
    {checkpoint.state.status === 'error' && <p className="calendar-form-error" role="alert">{checkpoint.state.error}</p>}
  </>
  if (embedded) return <section aria-label={title}>
    <h3>{title}</h3>{contents}
    {error && <p className="calendar-form-error" role="alert">{error}</p>}
    <div className="calendar-dialog-actions"><Button onClick={confirm} disabled={disabled}>{action}</Button>
      <Button variant="ghost" disabled={busy} onClick={cancel}>{review && !original ? 'Change schedule' : 'Close'}</Button></div>
  </section>
  return <ConfirmDialog workspace title={title} body="Time blocks stay private to your account and Vault."
    confirmLabel={action} cancelLabel={review && !original ? 'Change schedule' : 'Close'} confirmDisabled={disabled} isBusy={busy}
    initialFocusRef={titleInput} returnFocus={trigger} error={error} onConfirm={confirm} onCancel={cancel}>{contents}</ConfirmDialog>
}

export function ResumeTimeBlockForm({ draft, onClose, onSaved, onBusyChange, onBeforeLeave }: {
  draft: RecoveryDraft; onClose: () => void; onSaved: () => Promise<void>; onBusyChange: (busy: boolean) => void
  onBeforeLeave: (callback: (() => Promise<void>) | null) => void
}) {
  let form: TimeBlockForm
  try { form = readTimeBlockForm(draft) }
  catch (error) { return <p role="alert">{message(error)}</p> }
  return <TimeBlockWorkbench vaultId={draft.vaultId} initial={form} previous={draft} embedded
    onClose={onClose} onSaved={onSaved} onBusyChange={onBusyChange} onBeforeLeave={onBeforeLeave} />
}

export function TimeBlockRecovery({ draft, onSaved, onBusyChange, onDiscard }: {
  draft: RecoveryDraft; onSaved: () => Promise<void>; onBusyChange: (busy: boolean) => void; onDiscard: () => void
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null)
  const [state, setState] = useState<'unknown' | 'unrecorded' | 'rejected' | 'recorded'>('unknown')
  const active = useRef(false)
  const run = (retry: boolean) => {
    if (active.current || (retry && state !== 'unrecorded')) return
    active.current = true; setBusy(true); onBusyChange(true); setError(null)
    const current = browserSessionGuard()
    void (async () => {
      try {
        if (state === 'recorded') { await onSaved(); return }
        setState('unknown')
        const outcome = retry ? { state: 'recorded' as const, warning: await submitTimeBlock(draft) }
          : await checkTimeBlock(draft)
        current(); setState(outcome.state)
        if (outcome.state !== 'recorded') return
        if (outcome.warning) { setError(outcome.warning); return }
        await onSaved()
      } catch (failure) {
        try { current(); setError(message(failure)) } catch { /* Retired UI. */ }
      } finally {
        active.current = false
        try { current(); setBusy(false); onBusyChange(false) } catch { /* Retired UI. */ }
      }
    })()
  }
  let input: ReturnType<typeof readTimeBlockOperation>
  try { input = readTimeBlockOperation(draft) } catch (failure) { return <p role="alert">{message(failure)}</p> }
  return <section aria-label="Time-block recovery">
    <h3>{input.title}</h3>
    <p><ReviewedInterval start={input.start_time} end={input.end_time} zone="UTC" /></p>
    <p role="status">{{
      unknown: 'Outcome unknown. Check the original save or export the exact schedule.',
      recorded: 'The time block was saved.',
      unrecorded: 'No save was recorded. You can retry the exact reviewed schedule.',
      rejected: 'This review can no longer be applied. Export or discard it, then open the current schedule for a new review.',
    }[state]}</p>
    {error && <p className="calendar-form-error" role="alert">{error}</p>}
    {state === 'recorded' && <Button disabled={busy} onClick={() => run(false)}>Refresh Recovery list</Button>}
    {state !== 'rejected' && state !== 'recorded' &&
      <Button disabled={busy} onClick={() => run(false)}>Check original time-block save</Button>}
    {state === 'unrecorded' && <Button disabled={busy} onClick={() => run(true)}>Retry exact schedule</Button>}
    {state === 'rejected' && <Button disabled={busy} onClick={onDiscard}>Discard rejected schedule</Button>}
  </section>
}
