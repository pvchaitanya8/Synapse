import { useEffect, useRef, useState } from 'react'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { reconcileMemoSubmission } from '../platform/smartMemo'
import { Button } from './ui/Button'

function itemDecision(draft: RecoveryDraft) {
  if (typeof draft.payload.request !== 'string') return false
  try { return (JSON.parse(draft.payload.request) as { kind?: string }).kind === 'item' } catch { return false }
}

export default function SmartMemoRecovery({ draft, onBusyChange, onSaved }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const item = itemDecision(draft)
  useEffect(() => () => active.current?.abort(), [])

  const reconcile = async (readOnly: boolean) => {
    if (active.current || (item && !readOnly && !missing)) return
    const request = new AbortController(), guard = browserSessionGuard()
    active.current = request
    setBusy(true); onBusyChange(true); setError(''); setMissing(false)
    const current = () => { guard(); request.signal.throwIfAborted() }
    try {
      const result = await reconcileMemoSubmission(draft, request.signal, readOnly)
      current()
      if (!result.cleared) throw new Error('The action was saved. Check its protected local copy again.')
      await onSaved()
    } catch (failure) {
      try {
        current()
        if (readOnly && failure instanceof BrowserRequestError && failure.status === 404
          && failure.message === 'No receipt exists for this exact decision.') setMissing(true)
        else setError(failure instanceof Error ? failure.message : 'The exact request could not be verified.')
      } catch { /* An inactive session cannot publish a receipt. */ }
    } finally {
      active.current = null
      if (!request.signal.aborted) { setBusy(false); onBusyChange(false) }
    }
  }

  return <div aria-busy={busy}>
    <p>{item ? 'Read the exact proposal receipt before retrying.'
      : 'Retry the exact source action. It may complete the original action if the request did not reach Synapse.'}</p>
    {error && <p role="alert">{error}</p>}
    {missing && <p role="status">No exact receipt exists yet. A retry uses the protected original request.</p>}
    {item && <Button variant="ghost" disabled={busy} onClick={() => void reconcile(true)}>Check proposal receipt</Button>}
    {(!item || missing) && <Button variant="ghost" disabled={busy} onClick={() => void reconcile(false)}>Retry exact memo action</Button>}
  </div>
}
