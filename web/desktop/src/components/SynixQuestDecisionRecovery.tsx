import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/Button'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { clearSynixQuest, completeSynixQuest, isUnrecordedSynixQuest } from '../platform/synixQuestReview'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'

export default function SynixQuestDecisionRecovery({ draft, onBusyChange, onSaved }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>
}) {
  const [state, setState] = useState<'idle' | 'checking' | 'unrecorded' | 'verified' | 'failed'>('idle')
  const [message, setMessage] = useState('')
  const owner = useRef<AbortController | null>(null)
  const activeVault = useWorkspaceStore(store => store.activeVaultId)
  useEffect(() => () => owner.current?.abort(), [])

  const check = async (action: 'check' | 'clear' | 'retry') => {
    if (owner.current || (action === 'retry' && (state !== 'unrecorded' || activeVault !== draft.vaultId))) return
    const controller = new AbortController(), guard = browserSessionGuard()
    owner.current = controller
    setState('checking'); setMessage(''); onBusyChange(true)
    const current = () => { guard(); controller.signal.throwIfAborted() }
    try {
      const receipt = await completeSynixQuest(draft, controller.signal, action !== 'retry')
      current()
      setState('verified')
      setMessage(receipt.quest_id ? 'The reviewed Quest was created.' : 'The proposal was dismissed.')
      if (action === 'retry' && receipt.quest_id) await useQuestStore.getState().loadQuests(draft.vaultId).catch(() => undefined)
      if (action === 'clear' && await clearSynixQuest(draft)) { current(); await onSaved() }
    } catch (error) {
      try {
        current()
        if (action === 'check' && isUnrecordedSynixQuest(error)) {
          setState('unrecorded')
          setMessage('No receipt is recorded. The exact reviewed decision remains protected.')
        } else {
          setState('failed')
          setMessage(error instanceof BrowserRequestError ? error.message
            : 'The decision could not be verified. The exact request stays protected.')
        }
      } catch { /* Retired authority cannot reveal a result. */ }
    } finally {
      if (owner.current === controller) owner.current = null
      if (!controller.signal.aborted) onBusyChange(false)
    }
  }

  return <div className="synix-recovery-review" aria-busy={state === 'checking'}>
    <p>Check the exact decision against its stored receipt.</p>
    {message && <p role={state === 'failed' ? 'alert' : 'status'}>{message}</p>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={state === 'checking'} onClick={() => void check('check')}>Check original Quest decision</Button>
      {state === 'unrecorded' && (activeVault === draft.vaultId
        ? <Button onClick={() => void check('retry')}>Retry exact Quest decision</Button>
        : <p>Open the original Vault to retry this decision.</p>)}
      {state === 'verified' && <Button variant="ghost" onClick={() => void check('clear')}>Clear verified local copy</Button>}
    </div>
  </div>
}
