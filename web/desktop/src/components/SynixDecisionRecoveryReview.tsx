import { useCallback, useEffect, useRef, useState } from 'react'
import type { RecoveryDraft } from '../platform/drafts'
import { browserSessionGuard } from '../platform/browserSession'
import { inspectReviewDecision, reviewDecisionIdentity, submitReviewDecision } from '../platform/synixReviewRecovery'
import type { SynixReviewAction } from '../types/synix'
import { useSynixStore } from '../store/synixStore'
import { Button } from './ui/Button'
import { RefreshCw } from './ui/icons'

type Props = { draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onDiscard: () => void; onSaved: () => Promise<void> }

export default function SynixDecisionRecoveryReview({ draft, onBusyChange, onDiscard, onSaved }: Props) {
  const [action, setAction] = useState<SynixReviewAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  const submitting = useRef(false)
  const streaming = useSynixStore(state => state.isStreaming)
  let identity: ReturnType<typeof reviewDecisionIdentity> | null = null
  try { identity = reviewDecisionIdentity(draft) } catch { /* Malformed drafts remain exportable. */ }
  const ready = Boolean(identity && action && draft.payload.outcome === 'pending' && (action.status === identity.decision
    || (action.status === 'pending' && action.revision === draft.baseRevision))
    && (identity.decision === 'dismissed' || !action.blocked_reason))

  const reload = useCallback(async () => {
    const request = ++sequence.current
    const guard = browserSessionGuard()
    setLoading(true); setAction(null); setError(null)
    try {
      const saved = await inspectReviewDecision(draft)
      guard()
      if (sequence.current === request) setAction(saved)
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'Could not verify this proposal. Check access again.')
    } finally { if (sequence.current === request) setLoading(false) }
  }, [draft])
  useEffect(() => { void reload(); const requests = sequence; return () => { requests.current++ } }, [reload])

  const submit = async () => {
    if (!ready || loading || submitting.current || useSynixStore.getState().isStreaming) return
    submitting.current = true; setBusy(true); onBusyChange(true); setError(null)
    const request = sequence.current
    const guard = browserSessionGuard()
    try {
      const result = await submitReviewDecision(draft, () => sequence.current === request)
      guard()
      if (sequence.current !== request) return
      setAction(result.action)
      if (result.cleanupWarning) { setError(result.cleanupWarning); return }
      if (useSynixStore.getState().activeConversationId === identity?.conversationId) {
        await useSynixStore.getState().setActiveConversation(identity.conversationId)
        guard()
      }
      await onSaved()
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'The outcome is uncertain. This decision remains in Recovery drafts.')
    } finally {
      submitting.current = false
      if (sequence.current === request) { setBusy(false); onBusyChange(false) }
    }
  }

  return <div className="synix-recovery-review" aria-busy={loading || busy}>
    {error && <div className="research-error" role="alert">{error}</div>}
    {loading && <p role="status">Checking the original proposal...</p>}
    <h3>Decision status</h3>
    <p>Original decision: <strong>{identity?.decision === 'accepted' ? 'Accept' : identity?.decision === 'dismissed' ? 'Dismiss' : 'Unreadable'}</strong></p>
    {action && <p>Saved status: <strong>{action.status === 'accepted' ? 'Saved' : action.status === 'dismissed' ? 'Dismissed' : 'Awaiting decision'}</strong></p>}
    {action?.blocked_reason && <p className="recovery-warning">{action.blocked_reason}</p>}
    <p className="recovery-warning">This decision may already be saved. Retrying checks its result without creating another item. Deleted items will not be recreated.</p>
    {!loading && !ready && <p>This decision cannot be retried here. Export it before discarding it, then review the conversation's current proposals.</p>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard decision</Button>
      <Button variant="ghost" disabled={busy || loading} onClick={() => void reload()}><RefreshCw size={16} />Check access</Button>
      <Button disabled={!ready || busy || loading || streaming} aria-busy={busy} onClick={() => void submit()}>{busy ? 'Checking result...' : 'Retry original decision'}</Button>
    </div>
  </div>
}
