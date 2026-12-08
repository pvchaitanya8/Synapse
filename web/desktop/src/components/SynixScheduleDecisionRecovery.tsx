import { useEffect, useRef, useState } from 'react'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { checkOrSendSynixSchedule, clearSynixSchedule } from '../platform/synixScheduleReview'
import { Button } from './ui/Button'

export default function SynixScheduleDecisionRecovery({ draft, onBusyChange, onSaved }: {
  draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>
}) {
  const [state, setState] = useState<'unknown' | 'unrecorded' | 'approved' | 'dismissed'>('unknown')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const finish = async (checkOnly: boolean) => {
    if (active.current || (!checkOnly && state !== 'unrecorded')) return
    const request = new AbortController(), guard = browserSessionGuard()
    active.current = request
    setBusy(true); onBusyChange(true); setError('')
    const current = () => { guard(); request.signal.throwIfAborted() }
    try {
      if (state !== 'approved' && state !== 'dismissed') {
        const receipt = await checkOrSendSynixSchedule(draft, request.signal, checkOnly)
        current()
        setState(receipt.time_block_id ? 'approved' : 'dismissed')
      }
      const removed = await clearSynixSchedule(draft)
      current()
      if (removed) await onSaved()
      else setError('The decision is recorded. A newer local copy remains in Recovery.')
    } catch (failure) {
      try {
        current()
        if (checkOnly && (state === 'unknown' || state === 'unrecorded')
          && failure instanceof BrowserRequestError && failure.status === 404) setState('unrecorded')
        else setError(failure instanceof Error ? failure.message : 'The exact decision remains protected.')
      } catch { /* The original browser view has retired. */ }
    } finally {
      if (active.current === request) active.current = null
      if (!request.signal.aborted) { setBusy(false); onBusyChange(false) }
    }
  }

  const recorded = state === 'approved' || state === 'dismissed'
  return <div className="synix-recovery-review" aria-busy={busy}>
    <p role="status">{{
      unknown: 'Check the original scheduling decision.',
      unrecorded: 'No decision receipt is available. You can retry the exact reviewed request.',
      approved: 'The reviewed time block was saved.',
      dismissed: 'The schedule proposal was dismissed.',
    }[state]}</p>
    {error && <p role="alert" className="synix-errors">{error}</p>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={() => void finish(true)}>
        {recorded ? 'Refresh recorded decision' : 'Check original schedule decision'}
      </Button>
      {state === 'unrecorded' && <Button disabled={busy} onClick={() => void finish(false)}>Retry exact decision</Button>}
    </div>
  </div>
}
