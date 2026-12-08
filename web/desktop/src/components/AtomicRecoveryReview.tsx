import { useCallback, useEffect, useRef, useState } from 'react'
import { inspectAtomicDrafts, recoverAtomicDrafts, recoverBrowserDraft, type AtomicDraftReview } from '../platform/browserRepository'
import { listDrafts, type RecoveryDraft } from '../platform/drafts'
import { compareRecovery, mergeRecovery, retainRecoveryChoices, type RecoveryField } from '../platform/recoveryMerge'
import { browserSessionGuard } from '../platform/browserSession'
import { orderedAtomicDrafts } from '../platform/recoverySet'
import Select from './ui/Select'
import RecoveryComparison from './RecoveryComparison'

type Review = AtomicDraftReview & { fields: RecoveryField[] }

export default function AtomicRecoveryReview({ drafts, busy, onBusyChange, onSaved, onDiscard, onTrash }: {
  drafts: RecoveryDraft[]; busy: boolean; onBusyChange: (busy: boolean) => void;
  onSaved: () => Promise<void>; onDiscard: (drafts: RecoveryDraft[]) => void;
  onTrash: (vaultId: string) => void;
}) {
  const [reviews, setReviews] = useState<Review[]>([])
  const [retainedMembers, setRetainedMembers] = useState(drafts)
  const [active, setActive] = useState(drafts[0].key)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(0)
  const mounted = useRef(true)
  const submitting = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const focusTarget = useRef<HTMLDivElement>(null)
  const inspect = useCallback(async (members: RecoveryDraft[], retain: Review[] = []) => {
    const sequence = ++request.current
    const guard = browserSessionGuard()
    setLoading(true); setError(null); setReviews([]); setRetainedMembers(members)
    try {
      const inspected = await inspectAtomicDrafts(members)
      guard()
      if (sequence !== request.current) return
      setReviews(inspected.map(review => ({ ...review, fields: retainRecoveryChoices(compareRecovery(review.draft, review.snapshot),
        retain.find(old => old.draft.key === review.draft.key)?.fields ?? []) })))
      return true
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence === request.current) setError(failure instanceof Error ? failure.message : 'Could not load the saved versions.')
      return false
    } finally { try { guard(); if (sequence === request.current) setLoading(false) } catch { /* Retired sessions cannot publish. */ } }
  }, [])
  const cancelInspection = useCallback(() => { request.current++ }, [])
  useEffect(() => { void inspect(drafts); return cancelInspection }, [drafts, inspect, cancelInspection])

  const members = reviews.length ? reviews.map(review => review.draft) : retainedMembers
  const current = reviews.find(review => review.draft.key === active)
  const available = reviews.length === drafts.length && reviews.every(review => review.snapshot.state === 'available')
  const filing = members.some(member => member.captureTriage)
  const unresolved = reviews.some(review => review.fields.some(field => field.editable && !field.choice))
  const decisions = reviews.reduce((total, review) => total + review.fields.filter(field => field.editable && !field.choice).length, 0)
  const actionable = reviews.some(review => review.fields.some(field => field.editable && field.choice === 'draft'))
  let complete = true
  try { orderedAtomicDrafts(members) } catch { complete = false }
  const canRetry = complete && members.every(member => member.operationId)
    && reviews.length === drafts.length && reviews.every(review => review.snapshot.state === 'available'
      || (review.snapshot.state === 'missing' && review.draft.baseRevision === null))

  const save = async (retry: boolean) => {
    if (busy || submitting.current || loading) return
    const guard = browserSessionGuard()
    submitting.current = true
    onBusyChange(true); setError(null); focusTarget.current?.focus()
    const sequence = request.current
    try {
      if (retry) await recoverBrowserDraft(members[0])
      else await recoverAtomicDrafts(reviews.map(review => ({ ...review, payload: mergeRecovery(review.snapshot, review.fields) })))
      guard()
      if (sequence === request.current) await onSaved()
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence !== request.current) return
      const message = failure instanceof Error ? failure.message : 'The change set could not be saved.'
      try {
        const stored = await listDrafts(members[0].userId)
        guard()
        if (sequence !== request.current) return
        const latest = members.map(member => stored.find(draft => draft.key === member.key))
        if (latest.some(member => !member)) throw new Error('The complete retained change set is no longer available. Reopen Recovery drafts.')
        const retained = orderedAtomicDrafts(latest.filter((member): member is RecoveryDraft => Boolean(member)))
        setRetainedMembers(retained)
        if (message.includes('revision conflict')) {
          const compared = await inspect(retained, reviews)
          guard()
          if (compared && request.current === sequence + 1) setError('The saved versions changed again. Review the updated comparison before saving. Choices for unchanged draft values have been retained.')
        } else {
          setReviews(items => items.map(review => ({ ...review, draft: retained.find(draft => draft.key === review.draft.key) ?? review.draft })))
          setError(message)
        }
      } catch (storageFailure) {
        try { guard() } catch { return }
        if (mounted.current) { setReviews([]); setError(`${message} ${storageFailure instanceof Error ? storageFailure.message : 'Reopen Recovery drafts before retrying.'}`) }
      }
    } finally {
      submitting.current = false
      try { guard(); if (mounted.current) onBusyChange(false) } catch { /* A retired panel cannot clear another busy owner. */ }
    }
  }

  return <div ref={focusTarget} tabIndex={-1} aria-label="Change set review" aria-busy={loading || busy}>
    <p>{drafts.length} items in this change set</p>
    {filing && <p>This filing request keeps its original destination and copied text. Retry it unchanged; relationships cannot be merged.</p>}
    {busy && <p role="status">Saving the complete change set...</p>}
    {error && <div role="alert" className="research-error">{error}</div>}
    {loading ? <p role="status">Loading saved versions...</p> : !reviews.length ? <button type="button" disabled={busy} onClick={() => void inspect(members)}>Retry comparison</button> : <>
      <Select value={active} onValueChange={setActive} ariaLabel="Change set item" layer="dialog" disabled={busy}
        options={reviews.map((review, index) => {
          const count = review.fields.filter(field => field.editable && !field.choice).length
          return { value: review.draft.key, label: `${index + 1}. ${review.draft.title}${count ? ` · ${count} unresolved` : ''}` }
        })} />
      {decisions > 0 && <p role="status">{decisions} conflicting {decisions === 1 ? 'field needs' : 'fields need'} a choice before saving.</p>}
      {current && <>
        {current.draft.baseline === undefined && <p className="recovery-warning">The original version was not recorded.</p>}
        {current.snapshot.state !== 'available' ? <div>
          <p>{current.snapshot.state === 'deleted' ? 'This item is in Trash. Restore it before recovering this change set.'
            : current.draft.baseRevision === null ? 'This item has not been saved. Retry the original creation with the complete change set.'
              : 'This item is unavailable. Export the change set to preserve your work.'}</p>
          {current.snapshot.state === 'deleted' && <button type="button" disabled={busy} onClick={() => onTrash(current.draft.vaultId)}>Open Trash</button>}
        </div> : <RecoveryComparison fields={filing ? current.fields.map(field => ({ ...field, editable: false })) : current.fields} busy={busy} identity={current.draft.key}
          onChoice={(key, choice) => setReviews(items => items.map(item => item.draft.key !== active ? item
            : { ...item, fields: item.fields.map(field => field.key === key ? { ...field, choice } : field) }))} />}
      </>}
    </>}
    <div className="research-dialog-actions recovery-actions">
      <button type="button" disabled={busy} onClick={() => onDiscard(members)}>Discard change set</button>
      {canRetry && <button type="button" disabled={busy || loading} onClick={() => void save(true)}>Retry change set</button>}
      {available && !filing && <button type="button" className="research-primary" disabled={busy || loading || unresolved || !actionable} onClick={() => void save(false)}>Save reviewed change set</button>}
    </div>
  </div>
}
