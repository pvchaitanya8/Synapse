import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { finishQuestStepForm, inspectQuestStepForm, recoverQuestStepForm, type QuestStepReview } from '../platform/questStepFormReview'
import { Button } from './ui/Button'

export default function QuestStepFormRecoveryReview({ draft, onBusyChange, onSaved, onDiscard, onTrash, onSubmitted }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>
  onDiscard: (draft: RecoveryDraft) => void; onTrash: (vaultId: string) => void
  onSubmitted: (draft: RecoveryDraft) => Promise<unknown>
}) {
  const [review, setReview] = useState<QuestStepReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const mounted = useRef(true)
  const selection = `${draft.key}:${draft.generation}`
  const currentSelection = useRef(selection)
  currentSelection.current = selection
  const owns = (guard: () => void) => { try { guard(); return mounted.current && currentSelection.current === selection } catch { return false } }
  const changeBusy = (value: boolean) => { lock.current = value; setBusy(value); onBusyChange(value) }
  const open = async () => {
    if (lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null); setReview(null)
    try { const value = await inspectQuestStepForm(draft); if (owns(guard)) setReview(value) }
    catch (failure) { if (owns(guard)) setError(failure instanceof Error ? failure.message : 'Could not load the original task. Retry when connected.') }
    finally { if (owns(guard)) changeBusy(false) }
  }
  useEffect(() => {
    mounted.current = true; lock.current = false; void open()
    return () => { mounted.current = false }
    // A selection owns this retained generation; inspection itself never writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.key, draft.generation])
  const save = async () => {
    if (!review || lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try {
      if (review.state === 'already_saved') await finishQuestStepForm(review)
      else await recoverQuestStepForm(review)
      if (owns(guard)) await onSaved()
    } catch (failure) {
      if (!owns(guard)) return
      setError(failure instanceof Error ? failure.message : 'The save was not acknowledged. Your step form remains available.')
      try { const latest = await inspectQuestStepForm(draft); if (owns(guard)) setReview(latest) }
      catch { if (owns(guard)) setReview(null) }
    } finally { if (owns(guard)) changeBusy(false) }
  }
  const submitted = async () => {
    if (!review?.submitted || lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try {
      // Inspection changes selection and retires this panel; release only the parent busy owner first.
      onBusyChange(false)
      await onSubmitted(review.submitted)
    }
    catch (failure) { if (owns(guard)) setError(failure instanceof Error ? failure.message : 'Could not open the submitted step. Retry its review.') }
    finally { if (owns(guard)) changeBusy(false) }
  }
  return <section aria-label="Task step form review" aria-busy={busy}>
    {error && <p role="alert" className="research-error">{error}</p>}
    {!review ? <Button type="button" disabled={busy} onClick={() => void open()}>{busy ? 'Loading task...' : 'Retry step review'}</Button> : <>
      <dl className="recovery-field recovery-context"><div><dt>Step title</dt><dd>{review.form.title || 'No title entered'}</dd></div>
        <div><dt>Original task</dt><dd>{String(review.parent.entity?.title ?? 'Unavailable task')}</dd></div></dl>
      {review.state === 'new' ? <>
        {!review.form.title.trim() && <p role="status">This form has no step title. Export or discard it; no step will be created.</p>}
        <Button type="button" disabled={busy || !review.form.title.trim()} onClick={() => void save()}>Create reviewed step</Button>
      </> : review.state === 'already_saved' ? <><p>The step is already saved as <strong>{String(review.step?.entity?.title)}</strong>. Finishing only removes this local form.</p>
        <Button type="button" disabled={busy} onClick={() => void save()}>Finish step form</Button></>
        : review.state === 'pending' && review.submitted ? <><p>A submitted save for this step needs review first. It may already have reached the server.</p>
          <Button type="button" disabled={busy} onClick={() => void submitted()}>Review submitted step</Button></>
          : review.state === 'deleted_parent' ? <><p>The original task is in Trash. Restore it there before reviewing this form. No task or step will be recreated automatically.</p>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => onTrash(draft.vaultId)}>Open Trash</Button></>
            : <p>{review.state === 'deleted_step' ? 'This step was deleted. This form cannot restore it.' : 'The original task or step identity is unavailable.'} Export or discard the form to preserve or remove its local text.</p>}
    </>}
    <div className="research-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => onDiscard(draft)}>Discard step form</Button></div>
  </section>
}
