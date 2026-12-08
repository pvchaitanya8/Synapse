import { useCallback, useEffect, useRef, useState } from 'react'
import type { RecoveryDraft } from '../platform/drafts'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import { agentRetryIdentity, reviewAgentRun, submitAgentRun } from '../platform/synixAgentRecovery'
import type { SynixAgentResponse, SynixCalendarWindow } from '../types/synix'
import { Button } from './ui/Button'
import { LoaderCircle, RefreshCw } from './ui/icons'
import { useSynixStore } from '../store/synixStore'
import SynixCalendarWindowSummary from './SynixCalendarWindowSummary'

type Props = { draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onDiscard: () => void;
  onRecovered: (response: SynixAgentResponse, draft: RecoveryDraft) => void }

export default function SynixRecoveryReview({ draft, onBusyChange, onDiscard, onRecovered }: Props) {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const sequence = useRef(0)
  const submitting = useRef(false)
  const streaming = useSynixStore(state => state.isStreaming)
  let prompt: string | null = null
  let calendarWindow: SynixCalendarWindow | undefined
  try { const retained = agentRetryIdentity(draft); prompt = retained.content; calendarWindow = retained.calendarWindow } catch { /* Keep malformed records exportable. */ }

  const reload = useCallback(async () => {
    const request = ++sequence.current
    const guard = browserSessionGuard()
    setLoading(true); setReady(false); setError(null)
    try {
      const conversation = await reviewAgentRun(draft)
      guard()
      if (sequence.current !== request) return
      setTitle(conversation.title); setReady(true)
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'Could not verify this AI request. Try checking access again.')
    } finally { if (sequence.current === request) setLoading(false) }
  }, [draft])

  useEffect(() => {
    const requests = sequence
    void reload()
    return () => { requests.current++ }
  }, [reload])

  const submit = async () => {
    if (submitting.current || loading || !ready || useSynixStore.getState().isStreaming) return
    submitting.current = true; setBusy(true); onBusyChange(true); setError(null)
    const request = sequence.current
    const guard = browserSessionGuard()
    try {
      const result = await submitAgentRun(draft, undefined, () => sequence.current === request)
      guard()
      if (sequence.current !== request) return
      if (result.cleanupWarning) { setError(result.cleanupWarning); return }
      onRecovered(result.response, draft)
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) {
        if (failure instanceof BrowserRequestError && [409, 422].includes(failure.status)) setReady(false)
        setError(failure instanceof Error ? failure.message : 'The outcome is uncertain. Your request remains in Recovery drafts.')
      }
    } finally {
      submitting.current = false
      if (sequence.current === request) { setBusy(false); onBusyChange(false) }
    }
  }

  return <div className="synix-recovery-review" aria-busy={busy || loading}>
    {error && <div className="research-error" role="alert">{error}</div>}
    {loading && <p role="status">Checking the original conversation and cloud vault...</p>}
    {title && <p className="synix-recovery-meta">Conversation: <strong>{title}</strong></p>}
    <h3>Original prompt</h3>
    {prompt ? <pre className="synix-recovery-prompt">{prompt}</pre> : <p>This request is unreadable. Export it before discarding it.</p>}
    <SynixCalendarWindowSummary window={calendarWindow} />
    <p className="recovery-warning">This request may already have saved a conversation turn. Retry uses the same operation; it does not accept any AI proposals. If no turn was saved, retry may generate a response.</p>
    {!loading && !ready && <p>The original request cannot be submitted until access is verified. Deleted conversations will not be recreated.</p>}
    {streaming && <p>Wait for the current Synix response or stop it before recovering this request.</p>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard request</Button>
      <Button variant="ghost" disabled={busy || loading} onClick={() => void reload()}><RefreshCw size={16} />Check access</Button>
      <Button disabled={busy || loading || !ready || !prompt || streaming} aria-busy={busy} onClick={() => void submit()}>
        <span className="synix-recovery-busy" aria-hidden="true">{busy && <LoaderCircle size={16} />}</span>{busy ? 'Checking result...' : 'Retry and open conversation'}
      </Button>
    </div>
  </div>
}
