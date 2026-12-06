import { useCallback, useEffect, useRef, useState } from 'react'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { browserSessionGuard } from '../platform/browserSession'
import { completionComparison, completionIdentity, inspectQuestCompletion, reviewQuestCompletion, stageReviewedQuestCompletion, submitQuestCompletion, type CompletionInspection, type CompletionReview } from '../platform/questCompletion'
import { retainRecoveryChoices, type RecoveryField } from '../platform/recoveryMerge'
import RecoveryComparison from './RecoveryComparison'
import { Button } from './ui/Button'
import { RefreshCw } from './ui/icons'

type Props = { draft: RecoveryDraft; onDraftChange: (draft: RecoveryDraft) => void; onBusyChange: (value: boolean) => void; onDiscard: () => void; onSaved: () => Promise<void>; onTrash: (vaultId: string) => void }

export default function QuestCompletionRecoveryReview({ draft, onDraftChange, onBusyChange, onDiscard, onSaved, onTrash }: Props) {
  const [snapshot, setSnapshot] = useState<CompletionInspection | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<CompletionReview | null>(null)
  const [fields, setFields] = useState<RecoveryField[]>([])
  const [remindersApproved, setRemindersApproved] = useState(false)
  const sequence = useRef(0)
  const submitting = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  let identity: ReturnType<typeof completionIdentity> | null = null
  try { identity = completionIdentity(draft) } catch { /* Unreadable records remain exportable. */ }
  const unchanged = Boolean(identity && snapshot?.state === 'available' && snapshot.revision === identity.expected_revision
    && Object.keys(snapshot.reminders).length === Object.keys(identity.expected_reminders).length
    && Object.entries(snapshot.reminders).every(([id, revision]) => identity?.expected_reminders[id] === revision))
  const ready = Boolean(identity && snapshot && (snapshot.state === 'acknowledged' || unchanged || draft.payload.outcome === 'pending'))
  const canReview = Boolean(identity && draft.payload.outcome === 'rejected' && snapshot?.state === 'available' && review && !review.acknowledgment)
  const reviewedReady = canReview && remindersApproved && fields.every(field => !field.editable || field.choice !== null)
  const reload = useCallback(async () => {
    const request = ++sequence.current
    const guard = browserSessionGuard()
    setLoading(true); setSnapshot(null); setReview(null); setRemindersApproved(false)
    try {
      const current = await inspectQuestCompletion(draft)
      guard()
      if (sequence.current !== request) return
      if (draft.payload.outcome === 'rejected' && current.state === 'available') {
        const comparison = await reviewQuestCompletion(draft)
        guard()
        if (sequence.current !== request) return
        const quest = comparison.quests[0]
        setSnapshot(comparison.acknowledgment ? { state: 'acknowledged', acknowledgment: comparison.acknowledgment }
          : { state: quest.is_deleted ? 'deleted' : quest.status === 'done' ? 'completed' : 'available',
            quest, revision: quest.hlc_timestamp, reminders: Object.fromEntries(comparison.reminders
              .filter(reminder => reminder.quest_id === quest.id && !reminder.is_deleted).map(reminder => [reminder.id, reminder.hlc_timestamp])) })
        setReview(comparison)
        setFields(previous => retainRecoveryChoices(completionComparison(draft, comparison).fields, previous))
      } else setSnapshot(current)
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'Could not verify completion.')
    } finally { if (sequence.current === request) setLoading(false) }
  }, [draft])
  useEffect(() => { void reload(); const requests = sequence; return () => { requests.current++ } }, [reload])
  const retry = async (reviewed = false) => {
    if (!(reviewed ? reviewedReady : ready) || loading || submitting.current) return
    const guard = browserSessionGuard()
    const request = sequence.current
    const refreshRetained = async () => {
      const retained = await readDraft(draft.key)
      guard()
      if (retained && sequence.current === request) onDraftChange(retained)
    }
    submitting.current = true; setBusy(true); onBusyChange(true); setError(null)
    try {
      const submitted = reviewed && review ? await stageReviewedQuestCompletion(draft, review, fields, remindersApproved) : draft
      const result = await submitQuestCompletion(submitted)
      guard()
      if (sequence.current !== request) return
      if (result.cleanupWarning) { setError(result.cleanupWarning); await refreshRetained(); return }
      await onSaved()
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) {
        setError(failure instanceof Error ? failure.message : 'The outcome is uncertain. Keep this completion for retry.')
        try {
          await refreshRetained()
        } catch (storageFailure) {
          try { guard() } catch { return }
          setError(storageFailure instanceof Error ? storageFailure.message : 'Reopen Recovery drafts to review the retained completion.')
        }
      }
    } finally {
      submitting.current = false
      try { guard(); if (mounted.current) { setBusy(false); onBusyChange(false) } } catch { /* Retired sessions cannot update the recovery panel. */ }
    }
  }
  return <div className="synix-recovery-review quest-completion-review" aria-busy={loading || busy}>
    {error && <div role="alert" className="research-error">{error}</div>}
    {loading && <p role="status">Checking completion and reminders...</p>}
    <h3>Quest completion</h3>
    <p>{snapshot?.state === 'acknowledged' ? 'Completion is already saved. Recover its acknowledgment without creating another occurrence.'
      : unchanged ? 'The quest and its reminders still match your original completion.'
        : snapshot?.state === 'deleted' ? 'This quest is in Trash. It will not be restored by this completion.'
          : snapshot?.state === 'completed' ? 'The quest was completed by a different operation.'
            : snapshot ? 'The saved quest or its reminders changed. This completion cannot overwrite them.' : 'Waiting for the saved version.'}</p>
    {identity && <p>{Object.keys(identity.expected_reminders).length} reminder(s) were included in this completion.</p>}
    {canReview && review ? <>
      <h3>Review changes</h3>
      {!draft.baseline && <p className="recovery-warning">Original field values were not recorded. Choose each version explicitly.</p>}
      {fields.length ? <RecoveryComparison fields={fields} busy={busy || loading} identity={draft.key} onChoice={(key, choice) => setFields(items => items.map(item => item.key === key ? { ...item, choice } : item))} /> : <p>Other quest fields match the saved version. Only completion is requested.</p>}
      <h3>Saved reminders</h3>
      {!draft.baselineReminders && <p>Original reminder details were not recorded; only their revisions were retained.</p>}
      {draft.baselineReminders && <details><summary>Original reminders</summary><ul>{draft.baselineReminders.map((reminder, index) => <li key={index}>
        {typeof reminder.remind_at === 'string' && Number.isFinite(Date.parse(reminder.remind_at)) ? new Date(reminder.remind_at).toLocaleString() : 'Time not recorded'} · {String(reminder.reminder_type ?? 'Type not recorded')}
      </li>)}</ul>{!draft.baselineReminders.length && <p>No original reminders.</p>}</details>}
      <ul>{review.reminders.filter(reminder => reminder.quest_id === draft.entityId && !reminder.is_deleted).map(reminder => <li key={reminder.id}>
        <time dateTime={reminder.remind_at}>{new Date(reminder.remind_at).toLocaleString()}</time> · {reminder.reminder_type}
      </li>)}</ul>
      {!review.reminders.some(reminder => reminder.quest_id === draft.entityId && !reminder.is_deleted) && <p>No saved reminders.</p>}
      <label className="recovery-warning recovery-approval"><input type="checkbox" checked={remindersApproved} disabled={busy || loading} onChange={event => setRemindersApproved(event.target.checked)} />
        <span>Complete using these saved reminders. Current reminder jobs stop; a recurring quest carries their offsets to its next occurrence.</span>
      </label>
    </> : snapshot && snapshot.state !== 'acknowledged' && identity && <dl>
      {Object.entries(identity.changes).filter(([key]) => key !== 'status').map(([key, value]) => <div key={key}>
        <dt>{key.replaceAll('_', ' ')}</dt><dd>Requested: {String(value ?? 'None')}</dd>
        <dd>Saved: {String(snapshot.quest[key as keyof typeof snapshot.quest] ?? 'None')}</dd>
      </div>)}
    </dl>}
    {!loading && draft.payload.outcome === 'pending' && snapshot && snapshot.state !== 'acknowledged' && !unchanged && <p className="recovery-warning">The outcome is uncertain. Retry the original request to resolve it before reviewing new choices.</p>}
    {!loading && !ready && !canReview && <p className="recovery-warning">Export this record before discarding it. {draft.payload.outcome === 'pending' ? 'The outcome is uncertain. Only the original request can be retried; it cannot be replaced with new choices.' : 'Review the current task and reminders before starting a new completion.'}</p>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard completion</Button>
      {snapshot?.state === 'deleted' && <Button variant="ghost" disabled={busy} onClick={() => onTrash(draft.vaultId)}>Open Trash</Button>}
      <Button variant="ghost" disabled={busy || loading} onClick={() => void reload()}><RefreshCw size={16} />Check saved version</Button>
      <Button variant={canReview ? 'ghost' : 'primary'} disabled={!ready || busy || loading} onClick={() => void retry()}>{busy ? 'Checking result...' : 'Retry original completion'}</Button>
      {canReview && <Button disabled={!reviewedReady || busy || loading} onClick={() => void retry(true)}>Complete reviewed quest</Button>}
    </div>
  </div>
}
