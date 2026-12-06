import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { loadQuestUndo, readQuestUndo, retainedQuestUndo, stageQuestUndo, submitQuestUndo, type UndoReview } from '../platform/questUndo'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import '../styles/pageQuests.css'

type Props = { questId: string; vaultId: string; title: string; draft?: RecoveryDraft; embedded?: boolean
  discardPending?: boolean; onClose: () => void; onSaved: () => Promise<void>
  onBusyChange?: (busy: boolean) => void; onDiscard?: (draft: RecoveryDraft) => void }

export default function QuestUndoReview({ questId, vaultId, title, draft, embedded = false, discardPending = false,
  onClose, onSaved, onBusyChange, onDiscard }: Props) {
  const [review, setReview] = useState<UndoReview | null>(null)
  const [operation, setOperation] = useState<RecoveryDraft | null>(draft ?? null)
  const [fresh, setFresh] = useState(!draft)
  const [keep, setKeep] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sequence = useRef(0), submitting = useRef(false)
  const load = useCallback(async (reopen = false) => {
    const request = ++sequence.current, guard = browserSessionGuard()
    setLoading(true); setError(null); setReview(null); setKeep(false)
    try {
      const retained = await retainedQuestUndo({ id: questId, vault_id: vaultId })
      guard()
      if (request !== sequence.current) return
      if (draft && !retained) throw new Error('This original undo changed or was discarded. Reopen Recovery drafts.')
      if (retained) { readQuestUndo(retained); setOperation(retained) }
      if (retained && !reopen) { setFresh(false); return }
      if (retained && retained.payload.outcome !== 'rejected') throw new Error('Resolve the original undo before reviewing new choices.')
      const current = await loadQuestUndo(questId)
      guard()
      if (request !== sequence.current) return
      setReview(current); setFresh(true)
    } catch (failure) {
      try { guard() } catch { return }
      if (request === sequence.current) setError(failure instanceof Error ? failure.message : 'The completion review is unavailable.')
    } finally { if (request === sequence.current) setLoading(false) }
  }, [draft, questId, vaultId])
  useEffect(() => { void load(); const requests = sequence; return () => { requests.current++ } }, [load])

  const save = async () => {
    if (submitting.current || discardPending || loading) return
    const guard = browserSessionGuard(), request = sequence.current
    submitting.current = true; setBusy(true); onBusyChange?.(true); setError(null)
    try {
      if (!acknowledged) {
        const original = fresh && review?.state === 'available'
          ? await stageQuestUndo({ id: questId, vault_id: vaultId, title }, review, keep, Boolean(operation)) : operation
        guard()
        if (!original) throw new Error('Load the current completion before undoing.')
        setOperation(original); setFresh(false)
        const result = await submitQuestUndo(original)
        guard()
        if (request !== sequence.current) return
        setAcknowledged(true)
        if (result.cleanupWarning) { setError(result.cleanupWarning); return }
      }
      try { await onSaved() }
      catch { guard(); setError('Undo saved, but the workspace could not refresh. Refresh the saved task again.') }
    } catch (failure) {
      try { guard() } catch { return }
      if (request !== sequence.current) return
      setError(failure instanceof Error ? failure.message : 'The undo result is uncertain. Keep its original request for retry.')
      try {
        const retained = await retainedQuestUndo({ id: questId, vault_id: vaultId })
        guard(); if (request === sequence.current && retained) setOperation(retained)
      } catch { /* Original request remains in the protected store for Recovery. */ }
    } finally {
      submitting.current = false
      if (request === sequence.current) { setBusy(false); onBusyChange?.(false) }
    }
  }

  const needsKeep = review?.state === 'available' && (review.successor?.changed || review.successor_missing)
  const disabled = discardPending || loading || (!acknowledged && (fresh ? review?.state !== 'available' || Boolean(needsKeep && !keep) : !operation || operation.payload.outcome === 'rejected'))
  const label = acknowledged ? 'Refresh saved task' : !fresh && operation ? 'Retry original undo' : 'Undo completion'
  const body = <div className="page-quest-content" aria-busy={loading || busy}>
    {loading && <p role="status">Checking the recorded completion…</p>}
    {acknowledged && <p role="status">Undo saved. Only this completion's recorded award was reversed.</p>}
    {!fresh && operation && !acknowledged && <>
      <h3>{operation.title}</h3>
      <p>{operation.payload.outcome === 'rejected' ? 'This original request was rejected. Review the current completion before approving different choices.' : 'The undo result may be unknown. Retry this original request to resolve it; a saved undo will not run twice.'}</p>
      {operation.payload.outcome === 'rejected' && <Button variant="ghost" disabled={busy || discardPending} onClick={() => { void load(true) }}>Review current completion</Button>}
    </>}
    {fresh && review?.state === 'unavailable' && <p className="recovery-warning">{review.reason} No historical reward or recurrence effect will be guessed.</p>}
    {fresh && review?.state === 'available' && <>
      <div className="page-quest-source"><small>Undo recorded completion</small><strong>{title}</strong>
        <p>Restore {review.restore_status.replaceAll('_', ' ')} and reverse exactly {review.reward.award} XP from rule version {review.reward.version}. Later text, deadlines, locations and order stay unchanged.</p></div>
      {review.successor && <div className="page-quest-source"><small>Next occurrence</small><strong>{review.successor.title}</strong>
        <p>{review.successor.changed ? 'This occurrence or its related work has changed. It will only be kept.' : 'The unchanged generated occurrence will move to Trash unless you choose to keep it.'}</p></div>}
      {review.successor_missing && <p className="recovery-warning">The original next occurrence is unavailable. Acknowledge keeping its current state; no replacement is created by undo.</p>}
      {(review.successor || review.successor_missing) && <label className="recovery-field-choice">
        <input type="checkbox" checked={keep} disabled={busy || discardPending} onChange={event => setKeep(event.target.checked)} />
        <span>Keep the next occurrence and all of its current work.</span>
      </label>}
      <p>{review.reminder_notice}</p>
    </>}
    {!loading && !review && !operation && <Button variant="ghost" disabled={busy} onClick={() => { void load() }}>Retry completion review</Button>}
    {error && <p role="alert">{error}</p>}
  </div>
  if (!embedded) return <ConfirmDialog workspace title="Undo Quest completion" body="Review the exact recorded effect before reopening this task. Unrelated work and other awards stay unchanged."
    contentClassName="sapphire page-quest-dialog" confirmLabel={label} confirmDisabled={disabled} isBusy={busy}
    resolveReturnFocus={() => document.querySelector<HTMLElement>(`[data-quest-open="${questId}"]`) ?? document.getElementById('research-main')}
    cancelLabel={operation && !fresh ? 'Keep and close' : 'Cancel review'} onCancel={onClose} onConfirm={() => { void save() }}>{body}</ConfirmDialog>
  return <div className="sapphire page-quest-embedded">{body}<div className="research-dialog-actions page-quest-actions">
    <Button disabled={busy || disabled} onClick={() => { void save() }}>{label}</Button>
    <Button variant="ghost" disabled={busy || discardPending} onClick={onClose}>{fresh ? 'Close review' : 'Keep and close'}</Button>
    {operation && onDiscard && <Button variant="ghost" disabled={busy || discardPending} onClick={() => {
      const guard = browserSessionGuard()
      void readDraft(operation.key).then(current => {
        guard()
        if (!current || current.generation !== operation.generation) throw new Error('The undo record changed. Reopen Recovery drafts.')
        onDiscard(current)
      }).catch(failure => { try { guard(); setError(failure instanceof Error ? failure.message : 'The undo record could not be checked.') } catch { /* Retired context cannot publish. */ } })
    }}>Discard undo record</Button>}
  </div></div>
}
