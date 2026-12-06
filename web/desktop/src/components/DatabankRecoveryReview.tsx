import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { submitDatabankChange } from '../platform/databank'
import type { RecoveryDraft } from '../platform/drafts'

export default function DatabankRecoveryReview({ draft, onBusyChange, onSaved, onDiscard }: {
  draft: RecoveryDraft
  onBusyChange: (busy: boolean) => void
  onSaved: () => Promise<void>
  onDiscard: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const alive = useRef(false)
  const writing = useRef(false)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  async function retry() {
    if (writing.current) return
    const guard = browserSessionGuard()
    const current = () => {
      try { guard(); return alive.current } catch { return false }
    }
    writing.current = true
    setBusy(true)
    onBusyChange(true)
    setError('')
    try {
      const { cleanupWarning } = await submitDatabankChange(draft)
      if (!current()) return
      if (cleanupWarning) setStatus(cleanupWarning)
      else await onSaved().catch(() => { if (current()) setStatus('Saved. Refresh Databank to view the latest records.') })
    } catch (failure) {
      if (current()) setError(failure instanceof Error ? failure.message : 'Could not check the original Databank save.')
    } finally {
      writing.current = false
      if (current()) { setBusy(false); onBusyChange(false) }
    }
  }

  const rejected = draft.payload.outcome === 'rejected'
  return <section>
    <p>{rejected
      ? 'This request was rejected. Reopen Databank to review the saved revision before making a new change.'
      : 'The server acknowledgment is missing. Check the exact original save before editing the same item.'}</p>
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="research-dialog-actions">
      {rejected ? <button type="button" onClick={onDiscard}>Discard rejected request</button>
        : <button type="button" className="research-primary" onClick={() => void retry()} disabled={busy}>
          {busy ? 'Checking…' : 'Check original save'}
        </button>}
    </div>
  </section>
}
