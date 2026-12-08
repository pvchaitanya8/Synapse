import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { finishQuestLinkForm, inspectQuestLinkForm, recoverQuestLinkForm, type QuestLinkReview } from '../platform/questLinkFormReview'
import { Button } from './ui/Button'

export default function QuestLinkFormRecoveryReview({ draft, onBusyChange, onSaved, onDiscard, onTrash, onSubmitted }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>
  onDiscard: (draft: RecoveryDraft) => void; onTrash: (vaultId: string) => void
  onSubmitted: (draft: RecoveryDraft) => Promise<unknown>
}) {
  const [review, setReview] = useState<QuestLinkReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false), mounted = useRef(true)
  const selection = `${draft.key}:${draft.generation}`, currentSelection = useRef(selection)
  currentSelection.current = selection
  const owns = (guard: () => void) => { try { guard(); return mounted.current && currentSelection.current === selection } catch { return false } }
  const changeBusy = (value: boolean) => { lock.current = value; setBusy(value); onBusyChange(value) }
  const open = async () => {
    if (lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null); setReview(null)
    try { const value = await inspectQuestLinkForm(draft); if (owns(guard)) setReview(value) }
    catch (failure) { if (owns(guard)) setError(failure instanceof Error ? failure.message : 'Could not load the original task and source. Retry when connected.') }
    finally { if (owns(guard)) changeBusy(false) }
  }
  useEffect(() => {
    mounted.current = true; lock.current = false; void open()
    return () => { mounted.current = false }
    // Each selection owns its retained generation; inspection never writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.key, draft.generation])
  const save = async () => {
    if (!review || lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try {
      if (review.state === 'already_saved' || review.state === 'already_linked') await finishQuestLinkForm(review)
      else await recoverQuestLinkForm(review)
      if (owns(guard)) await onSaved()
    } catch (failure) {
      if (!owns(guard)) return
      setError(failure instanceof Error ? failure.message : 'The save was not acknowledged. Your link selection remains available.')
      try { const latest = await inspectQuestLinkForm(draft); if (owns(guard)) setReview(latest) }
      catch { if (owns(guard)) setReview(null) }
    } finally { if (owns(guard)) changeBusy(false) }
  }
  const submitted = async () => {
    if (!review?.submitted || lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try { onBusyChange(false); await onSubmitted(review.submitted) }
    catch (failure) { if (owns(guard)) setError(failure instanceof Error ? failure.message : 'Could not open the submitted link. Retry its review.') }
    finally { if (owns(guard)) changeBusy(false) }
  }
  return <section aria-label="Task link selection review" aria-busy={busy}>
    {error && <p role="alert" className="research-error">{error}</p>}
    {!review ? <Button type="button" disabled={busy} onClick={() => void open()}>{busy ? 'Loading link...' : 'Retry link review'}</Button> : <>
      <dl className="recovery-field recovery-context">
        <div><dt>Original task</dt><dd>{review.form.parent.title}</dd></div>
        <div><dt>Current task</dt><dd>{String(review.parent.entity?.title ?? 'Unavailable task')}</dd></div>
        <div><dt>Selected source</dt><dd>{review.form.target.title}</dd></div>
        {review.target?.entity && <div><dt>Current source</dt><dd>{String(review.target.entity.title || review.form.target.title)}</dd></div>}
      </dl>
      {review.state === 'new' ? <>
        {(review.parent.revision !== review.form.parent.revision || review.target?.revision !== review.form.target.revision)
          && <p role="status">The task or source changed. This link will use the current versions shown above.</p>}
        <Button type="button" disabled={busy} onClick={() => void save()}>Create reviewed link</Button>
      </> : review.state === 'already_saved' || review.state === 'already_linked' ? <>
        <p>{review.state === 'already_saved' ? 'This link is already saved.' : 'This source is already linked to the task.'} Finishing removes only this local selection.</p>
        <Button type="button" disabled={busy} onClick={() => void save()}>Finish link selection</Button>
      </> : review.state === 'pending' && review.submitted ? <>
        <p>A submitted save for this link needs review first. It may already have reached the server.</p>
        <Button type="button" disabled={busy} onClick={() => void submitted()}>Review submitted link</Button>
      </> : review.state === 'deleted_parent' ? <>
        <p>The original task is in Trash. No task or link will be recreated automatically.</p>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => onTrash(draft.vaultId)}>Open Trash</Button>
      </> : <p>{review.state === 'deleted_target' ? 'The selected source is in Trash.' : review.state === 'deleted_link' ? 'This link was deleted.' : 'The original task, source or link identity is unavailable.'} This selection cannot restore it. Export or discard the local selection.</p>}
    </>}
    <div className="research-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => onDiscard(draft)}>Discard link selection</Button></div>
  </section>
}
