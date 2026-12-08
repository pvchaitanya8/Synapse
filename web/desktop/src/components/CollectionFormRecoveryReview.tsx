import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { inspectCollectionForm, recoverCollectionForm, finishCollectionForm, type CollectionFormReview } from '../platform/collectionFormReview'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { compareRecovery, retainRecoveryChoices, type RecoveryField } from '../platform/recoveryMerge'
import RecoveryComparison from './RecoveryComparison'
import { Button } from './ui/Button'

function comparison(review: CollectionFormReview, previous: RecoveryField[] = []) {
  if (review.state !== 'edit') return []
  return retainRecoveryChoices(compareRecovery({ ...review.draft, payload: { name: review.form.name.trim() } }, review.snapshot), previous)
}

/** Business-named review variant; submitted requests return to the canonical receipt recovery UI. */
export default function CollectionFormRecoveryReview({ draft, onBusyChange, onSaved, onDiscard, onTrash, onDraftChange, onSubmitted }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>
  onDiscard: (draft: RecoveryDraft) => void; onTrash: (vaultId: string) => void
  onDraftChange: (draft: RecoveryDraft) => void; onSubmitted: (draft: RecoveryDraft, fields: RecoveryField[]) => Promise<unknown>
}) {
  const [review, setReview] = useState<CollectionFormReview | null>(null)
  const [fields, setFields] = useState<RecoveryField[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const retained = useRef(draft)
  const lock = useRef(false)
  const mounted = useRef(true)
  const owns = (guard: () => void) => { try { guard(); return mounted.current } catch { return false } }
  const changeBusy = (value: boolean) => { lock.current = value; setBusy(value); onBusyChange(value) }
  const open = async (previous: RecoveryField[] = []) => {
    if (lock.current) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null); setReview(null)
    try {
      const value = await inspectCollectionForm(retained.current)
      if (owns(guard)) { setReview(value); setFields(comparison(value, previous)) }
    } catch (failure) { if (owns(guard)) setError(failure instanceof Error ? failure.message : 'Could not load the saved collection. Retry when connected.') }
    finally { if (owns(guard)) changeBusy(false) }
  }
  useEffect(() => {
    mounted.current = true; void open()
    return () => { mounted.current = false }
    // Review owns this retained generation until approval or confirmed discard.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.key])
  const save = async () => {
    if (!review || lock.current || fields.some(field => field.editable && !field.choice)) return
    const guard = browserSessionGuard()
    changeBusy(true); setError(null)
    try {
      if (review.state === 'already_saved') await finishCollectionForm(review)
      else {
        const chosen = fields.find(field => field.key === 'name')
        const approved = chosen?.choice === 'saved' ? chosen.saved : review.form.name
        if (typeof approved !== 'string') throw new Error('Choose a collection name before saving.')
        await recoverCollectionForm(review, approved)
      }
      if (owns(guard)) await onSaved()
    } catch (failure) {
      if (!owns(guard)) return
      const message = failure instanceof Error ? failure.message : 'The save was not acknowledged. Your draft remains available.'
      try {
        const latest = await readDraft(retained.current.key)
        if (!owns(guard)) return
        if (latest && latest.workflow !== 'collection_form') {
          changeBusy(false); onDraftChange(latest); await onSubmitted(latest, fields)
          return
        } else if (latest) {
          retained.current = latest; onDraftChange(latest)
          const refreshed = await inspectCollectionForm(latest)
          if (!owns(guard)) return
          setReview(refreshed); setFields(comparison(refreshed, fields))
        }
        if (owns(guard)) setError(message)
      } catch (refreshFailure) {
        if (owns(guard)) setError(`${message} ${refreshFailure instanceof Error ? refreshFailure.message : 'Reopen Recovery drafts before retrying.'}`)
      }
    } finally { if (owns(guard)) changeBusy(false) }
  }
  const unresolved = fields.some(field => field.editable && !field.choice)
  const actionable = fields.some(field => field.editable && field.choice === 'draft')
  return <section aria-label="Collection form review" aria-busy={busy}>
    {error && <p role="alert" className="research-error">{error}</p>}
    {!review ? <Button type="button" disabled={busy} onClick={() => void open()}>{busy ? 'Loading comparison...' : 'Retry comparison'}</Button> : <>
      {review.state === 'already_saved' ? <p>This collection is already saved as <strong>{String(review.snapshot.entity?.name)}</strong>. Finish the local form without creating it again.</p>
        : review.state === 'deleted' ? <p>This collection is in Trash. Restore it there before recovering the rename. <Button type="button" variant="ghost" disabled={busy} onClick={() => onTrash(draft.vaultId)}>Open Trash</Button></p>
          : review.state === 'unavailable' ? <p>The collection is unavailable. Export this form to preserve your name.</p> : <>
            {review.state === 'new' ? <dl className="recovery-field"><dt>Collection name</dt><dd className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{review.form.name || 'No name entered'}</dd></dl>
              : <RecoveryComparison fields={fields} busy={busy} identity={draft.key} onChoice={(key, choice) => setFields(items => items.map(field => field.key === key ? { ...field, choice } : field))} />}
            {!review.form.name.trim() && <p role="status">This form has no collection name. Export or discard it; no collection will be created.</p>}
            <div className="research-dialog-actions"><Button type="button" disabled={busy || unresolved || !review.form.name.trim() || (review.state === 'edit' && !actionable)} onClick={() => void save()}>{review.state === 'new' ? 'Create reviewed collection' : 'Save reviewed collection'}</Button></div>
          </>}
      {review.state === 'already_saved' && <Button type="button" disabled={busy} onClick={() => void save()}>Finish collection form</Button>}
    </>}
    <div className="research-dialog-actions"><Button type="button" variant="ghost" disabled={busy} onClick={() => onDiscard(retained.current)}>Discard form</Button></div>
  </section>
}
