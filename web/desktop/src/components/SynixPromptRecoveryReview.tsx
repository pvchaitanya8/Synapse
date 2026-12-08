import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { inspectSynixPrompt, readSynixPrompt, type SynixPrompt } from '../platform/synixPromptRecovery'
import { useSynixStore } from '../store/synixStore'
import { Button } from './ui/Button'
import { RefreshCw } from './ui/icons'
import SynixCalendarWindowSummary from './SynixCalendarWindowSummary'

type Props = { draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onDiscard: () => void;
  onResume?: (draft: RecoveryDraft) => Promise<void> }

export default function SynixPromptRecoveryReview({ draft, onBusyChange, onDiscard, onResume }: Props) {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const sequence = useRef(0)
  const writing = useRef(false)
  const streaming = useSynixStore(state => state.isStreaming)
  let text: string | null = null
  let retained: SynixPrompt | null = null
  try { retained = readSynixPrompt(draft); text = retained.text } catch { /* Unknown records remain exportable. */ }
  const check = useCallback(async () => {
    const request = ++sequence.current, guard = browserSessionGuard()
    setLoading(true); setReady(false); setError(null)
    try {
      const conversation = await inspectSynixPrompt(draft)
      guard()
      if (sequence.current !== request) return
      setTitle(conversation?.title ?? 'New conversation'); setReady(true)
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'Could not check access. Your question remains retained.')
    } finally { if (sequence.current === request) setLoading(false) }
  }, [draft])
  useEffect(() => { const requests = sequence; void check(); return () => { requests.current++ } }, [check])
  const resume = async () => {
    if (!ready || loading || writing.current || !onResume || useSynixStore.getState().isStreaming) return
    const request = sequence.current, guard = browserSessionGuard()
    writing.current = true; setBusy(true); onBusyChange(true); setError(null)
    try {
      await onResume(draft)
      guard()
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'Could not reopen this question. Nothing was sent.')
    } finally {
      writing.current = false
      if (sequence.current === request) { setBusy(false); onBusyChange(false) }
    }
  }
  return <div className="synix-recovery-review" aria-busy={loading || busy}>
    {error && <div className="research-error" role="alert">{error}</div>}
    {loading && <p role="status">Checking the original cloud vault and conversation...</p>}
    {title && <p className="synix-recovery-meta">Conversation: <strong>{title}</strong></p>}
    <h3>Unsent question</h3>
    {text !== null ? <pre className="synix-recovery-prompt">{text}</pre> : <p>This record cannot be edited by this version. Export it before discarding.</p>}
    {retained && <SynixCalendarWindowSummary window={retained.calendarWindow} selection={retained.calendarSelection} />}
    <p className="recovery-warning">Resume opens editable text only. Nothing is sent to AI until you choose Send. Other open edits are kept on this browser first.</p>
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard question</Button>
      <Button variant="ghost" disabled={busy || loading} onClick={() => void check()}><RefreshCw size={16} />Check access</Button>
      <Button disabled={busy || loading || !ready || text === null || !onResume || streaming} onClick={() => void resume()}>{busy ? 'Opening question...' : 'Resume question'}</Button>
    </div>
  </div>
}
