import { useEffect, useRef, useState } from 'react'
import SmartMemoItems from './SmartMemoItems'
import SynixVerifiedEvidence from './SynixVerifiedEvidence'
import { SynixQuestAnswerReview } from './SynixQuestProposalReview'
import { SynixScheduleAnswerReview } from './SynixScheduleProposalReview'
import { Button } from './ui/Button'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { checkConnectedQuestion, clearAcknowledgedSynixQuestion, originalConnectedQuestion, sendConnectedQuestion,
  type ConnectedAnswer, type ConnectedQuestion, type SynixQuestionOutcome } from '../platform/synixConnected'

export default function SynixConnectedRecovery({ draft, onBusyChange, onSaved }: {
  draft: RecoveryDraft
  onBusyChange: (value: boolean) => void
  onSaved: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<SynixQuestionOutcome | null>(null)
  const [previousSession, setPreviousSession] = useState(false)
  const [answer, setAnswer] = useState<{ value: ConnectedAnswer; question: ConnectedQuestion } | null>(null)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  const review = async (action: 'check' | 'cancel' | 'clear' | 'retry') => {
    if (active.current || (action === 'retry' && outcome !== 'unrecorded')) return
    const controller = new AbortController(), guard = browserSessionGuard()
    active.current = controller
    setBusy(true); onBusyChange(true); setError(''); setAnswer(null); setOutcome(null)
    const current = () => { guard(); controller.signal.throwIfAborted() }
    try {
      const state = await checkConnectedQuestion(draft, action === 'cancel', controller.signal)
      current()
      setOutcome(state.status)
      setPreviousSession(state.previous_session === true)
      if (state.status === 'complete' && !state.previous_session && action === 'check') {
        try {
          const result = await sendConnectedQuestion(draft, controller.signal, true)
          current()
          setAnswer({ value: result, question: originalConnectedQuestion(draft) })
        } catch {
          current()
          setError('The question completed. Its answer could not be opened under current access.')
        }
      } else if (state.status === 'unrecorded' && action === 'retry') {
        const result = await sendConnectedQuestion(draft, controller.signal)
        current(); setAnswer({ value: result, question: originalConnectedQuestion(draft) }); setOutcome('complete')
        return
      }
      if (action === 'clear' && ['complete', 'cancelled', 'failed'].includes(state.status)) {
        if (!await clearAcknowledgedSynixQuestion(draft)) {
          throw new Error('The local copy changed. Open Recovery again.')
        }
        current()
        await onSaved()
      }
    } catch {
      try { current(); setError('The original outcome could not be verified. The protected question remains here.') }
      catch { /* Retired authority cannot reveal the result. */ }
    } finally {
      active.current = null
      if (!controller.signal.aborted) { setBusy(false); onBusyChange(false) }
    }
  }

  return <div className="synix-recovery-review" aria-busy={busy}>
    <p>Check the original operation before starting another question. The answer opens only while current access permits it.</p>
    {error && <p className="synix-errors" role="alert">{error}</p>}
    {outcome && <p role="status">{outcome === 'unrecorded' ? 'No dispatch is recorded.' : previousSession
      ? 'Previous-session question: ' + outcome + '. Its answer and dispatch controls are unavailable here.'
      : 'Original question: ' + outcome + '.'}</p>}
    {answer && <SynixVerifiedEvidence key={answer.value.operation_id} vaultId={draft.vaultId}
      value={answer.value} original={answer.question} onUnavailable={() => {
        setAnswer(null); setError('Current access to the cited revision could not be verified.')
      }}>
      {verified => <>
        {answer.question.intent === 'quest_preview' && verified.proposals && verified.expires_at &&
          <SynixQuestAnswerReview vaultId={draft.vaultId} question={answer.question} proposals={verified.proposals} expiresAt={verified.expires_at} />}
        {answer.question.intent === 'schedule_preview' &&
          <SynixScheduleAnswerReview vaultId={draft.vaultId} original={answer.question} answer={verified} />}
        {answer.question.intent === 'smart_memo' && verified.memo_source && verified.memo_proposals &&
          <SmartMemoItems vaultId={draft.vaultId} original={answer.question} source={verified.memo_source} proposals={verified.memo_proposals}
            onSourceChoice={async () => {
              if (!await clearAcknowledgedSynixQuestion(draft)) throw new Error('The protected question changed. Reopen Recovery.')
              await onSaved()
            }} />}
      </>}
    </SynixVerifiedEvidence>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={() => void review('check')}>Check original Synix question</Button>
      {!previousSession && (outcome === null || outcome === 'pending') && <Button variant="ghost" disabled={busy} onClick={() => void review('cancel')}>Cancel original question</Button>}
      {outcome === 'unrecorded' && <Button variant="ghost" disabled={busy} onClick={() => void review('retry')}>Retry exact question</Button>}
      {outcome && ['complete', 'cancelled', 'failed'].includes(outcome) &&
        <Button variant="ghost" disabled={busy} onClick={() => void review('clear')}>Clear verified local copy</Button>}
    </div>
  </div>
}
