import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { inspectHabitForm, recoverHabitForm, finishHabitForm, type HabitFormReview } from '../platform/habitFormReview'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { compareRecovery, mergeRecovery, retainRecoveryChoices, type RecoveryField } from '../platform/recoveryMerge'
import { habitDraftValues, invalidHabitField, type HabitDraft } from '../utils/habitDraft'
import { HabitFields } from './HabitFields'
import RecoveryComparison from './RecoveryComparison'
import { Button } from './ui/Button'
import { useHabitFormCheckpoint } from '../platform/useHabitFormCheckpoint'
import { equalRecoveryValue } from '../platform/recoveryMerge'

export default function HabitFormRecoveryReview({ draft, onBusyChange, onSaved, onDiscard, onDraftChange, onSubmitted, onBeforeLeave }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>
  onDiscard: (draft: RecoveryDraft) => void; onDraftChange: (draft: RecoveryDraft) => void
  onSubmitted: (draft: RecoveryDraft, fields: RecoveryField[]) => Promise<unknown>
  onBeforeLeave: (callback: (() => Promise<void>) | null) => void
}) {
  const [review, setReview] = useState<HabitFormReview | null>(null)
  const [values, setValues] = useState<HabitDraft | null>(null)
  const [fields, setFields] = useState<RecoveryField[] | null>(null)
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false)
  const [composing, setComposing] = useState(false)
  const retained = useRef(draft), lock = useRef(false), mounted = useRef(true)
  const form = useRef<HTMLFormElement>(null)
  const stay = useCallback(() => undefined, [])
  const record = review && values ? { ...review.form, fields: values } : null
  const checkpoint = useHabitFormCheckpoint(draft.vaultId, record, composing, busy,
    Boolean(review && values && !equalRecoveryValue(review.form.fields, values)), stay, draft)
  const keep = async () => {
    if (!record) return
    await checkpoint.keep()
    const latest = checkpoint.retainedDraft()
    if (latest) { retained.current = latest; onDraftChange(latest) }
  }
  const keepRef = useRef(keep)
  keepRef.current = keep
  useEffect(() => { onBeforeLeave(() => keepRef.current()); return () => onBeforeLeave(null) }, [onBeforeLeave])
  const owns = (guard: () => void) => { try { guard(); return mounted.current } catch { return false } }
  const changeBusy = (value: boolean) => { lock.current = value; setBusy(value); onBusyChange(value) }
  const comparison = (next: HabitFormReview, raw: HabitDraft, previous: RecoveryField[] = []) =>
    next.state === 'edit' ? retainRecoveryChoices(compareRecovery({ ...next.draft, payload: habitDraftValues(raw) }, next.snapshot), previous) : []
  const open = async () => {
    if (lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try {
      const next = await inspectHabitForm(retained.current)
      if (owns(guard)) { setReview(next); setValues(next.form.fields); setFields(null) }
    } catch (failure) { if (owns(guard)) setError(failure instanceof Error ? failure.message : 'Could not review this Habit. Retry when connected.') }
    finally { if (owns(guard)) changeBusy(false) }
  }
  useEffect(() => {
    mounted.current = true; void open()
    return () => { mounted.current = false }
    // This review owns its retained generation until approval or confirmed discard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.key])
  const approve = async () => {
    if (!review || !values || lock.current || composing) return
    if (review.state !== 'already_saved') {
      try { habitDraftValues(values) }
      catch (failure) {
        setError(String(failure))
        form.current?.querySelector<HTMLInputElement>(`input[name="${invalidHabitField(values)}"]`)?.focus()
        return
      }
      if (review.state === 'edit' && fields === null) { setFields(comparison(review, values)); setError(null); return }
      if (fields?.some(field => field.editable && !field.choice)) return
    }
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try {
      await keep()
      if (!owns(guard)) return
      const prepared = { ...review, draft: retained.current }
      if (review.state === 'already_saved') await finishHabitForm(prepared)
      else {
        await checkpoint.beforeSubmit()
        await recoverHabitForm(prepared, values, review.state === 'edit' ? mergeRecovery(review.snapshot, fields ?? []) : undefined)
      }
      if (owns(guard)) await onSaved()
    } catch (failure) {
      if (!owns(guard)) return
      const message = failure instanceof Error ? failure.message : 'The save was not acknowledged. Your original form remains.'
      try {
        const latest = await readDraft(retained.current.key)
        if (!owns(guard)) return
        if (latest && latest.workflow !== 'habit_form') {
          changeBusy(false); onDraftChange(latest); await onSubmitted(latest, fields ?? []); return
        }
        if (latest) {
          retained.current = latest; onDraftChange(latest)
          const refreshed = await inspectHabitForm(latest)
          if (!owns(guard)) return
          checkpoint.resume()
          setReview(refreshed); setFields(comparison(refreshed, values, fields ?? []))
        }
        setError(message)
      } catch (refreshFailure) {
        if (owns(guard)) setError(`${message} ${refreshFailure instanceof Error ? refreshFailure.message : 'Reopen Recovery drafts before retrying.'}`)
      }
    } finally { if (owns(guard)) changeBusy(false) }
  }
  return <section aria-label="Habit form review" aria-busy={busy}>
    {!review ? <>{error && <p role="alert" className="research-error">{error}</p>}<Button disabled={busy} onClick={() => void open()}>{busy ? 'Loading comparison...' : 'Retry comparison'}</Button></>
      : review.state === 'deleted' || review.state === 'unavailable' ? <p>This Habit is deleted or unavailable. Export the form to preserve your input. Recovery cannot restore it.</p>
        : review.state === 'already_saved' ? <><p>This Habit is already saved as <strong>{String(review.snapshot.entity?.name)}</strong>. Finishing removes only the local form.</p>
          {error && <p role="alert" className="research-error">{error}</p>}<Button disabled={busy} onClick={() => void approve()}>Finish Habit form</Button></>
          : values && <form ref={form} noValidate onSubmit={event => { event.preventDefault(); void approve() }}
            onCompositionStartCapture={() => setComposing(true)} onCompositionEndCapture={() => setComposing(false)}>
            <HabitFields label="Recovered Habit" draft={values} onChange={next => { setValues(next); setFields(null); setError(null) }} disabled={busy || checkpoint.paused} error={error} />
            {checkpoint.state.status === 'error' && <p role="alert" className="research-error">Keep this dialog open. {checkpoint.state.error}</p>}
            {fields && <RecoveryComparison fields={fields} busy={busy} identity={draft.key} onChoice={(key, choice) => setFields(items => items?.map(field => field.key === key ? { ...field, choice } : field) ?? null)} />}
            <div className="research-dialog-actions"><Button type="submit" disabled={busy || composing || Boolean(fields?.some(field => field.editable && !field.choice))}>
              {review.state === 'new' ? 'Create reviewed habit' : fields === null ? 'Review Habit changes' : 'Save reviewed habit'}</Button></div>
          </form>}
    <div className="research-dialog-actions"><Button variant="ghost" disabled={busy} onClick={() => {
      const guard = browserSessionGuard()
      void keep().catch(() => undefined).then(() => { if (owns(guard)) onDiscard(checkpoint.retainedDraft() ?? retained.current) })
    }}>Discard form</Button></div>
  </section>
}
