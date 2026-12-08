import { useEffect, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import Select from './ui/Select'
import Textarea from './ui/Textarea'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import type { ConnectedQuestion, QuestProposal } from '../platform/synixConnected'
import { useSynixEvidenceEdit } from '../platform/synixEvidenceEdits'
import { clearSynixQuest, completeSynixQuest, isUnrecordedSynixQuest, previewSynixQuest, stageSynixQuest,
  type QuestDecisionReceipt, type QuestFields, type QuestPreview } from '../platform/synixQuestReview'
import { useQuestStore } from '../store/questStore'

const priorities: { value: QuestFields['priority']; label: string }[] = [
  { value: 'none', label: 'None' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' },
]

function utcInput(instant: string | null) {
  return instant && Number.isFinite(Date.parse(instant)) ? new Date(instant).toISOString().slice(0, 16) : ''
}

export function SynixQuestAnswerReview({ vaultId, question, proposals, expiresAt }: {
  vaultId: string; question: ConnectedQuestion; proposals: QuestProposal[]; expiresAt: string
}) {
  const deadline = Date.parse(expiresAt)
  const [expired, setExpired] = useState(() => deadline <= Date.now())
  useEffect(() => {
    const remaining = deadline - Date.now()
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, remaining))
    return () => window.clearTimeout(timer)
  }, [deadline])
  if (!proposals.length) return null
  return <section aria-label="Quest proposals" className="synix-quest-proposals">
    <h4>Review Quest proposals</h4>
    {proposals.map(proposal => <SynixQuestProposalReview key={proposal.number}
      vaultId={vaultId} question={question} proposal={proposal} expired={expired} />)}
  </section>
}

function SynixQuestProposalReview({ vaultId, question, proposal, expired }: {
  vaultId: string; question: ConnectedQuestion; proposal: QuestProposal; expired: boolean
}) {
  const item = 'quest:' + proposal.number
  const [fields, setFields] = useSynixEvidenceEdit<QuestFields>(item + ':fields',
    { ...proposal.fields, description: proposal.fields.description ?? proposal.fields.notes, notes: null })
  const [review, setReview] = useState<{ value: QuestPreview; decision: 'approve' | 'dismiss' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useSynixEvidenceEdit<RecoveryDraft | null>(item + ':pending', null)
  const [retry, setRetry] = useState(false)
  const [receipt, setReceipt] = useSynixEvidenceEdit<QuestDecisionReceipt | null>(item + ':receipt', null)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const run = async (action: (signal: AbortSignal, current: () => void) => Promise<void>) => {
    if (controller.current) return
    const active = new AbortController(), guard = browserSessionGuard()
    controller.current = active
    const current = () => { active.signal.throwIfAborted(); guard() }
    setBusy(true); setError(''); setRetry(false)
    try { await action(active.signal, current) }
    catch (error) {
      try {
        current()
        setError(error instanceof BrowserRequestError ? error.message : 'The decision is unverified. Check its protected original.')
      } catch { /* Retired authority cannot reveal a result. */ }
    } finally {
      if (controller.current === active) controller.current = null
      if (!active.signal.aborted) setBusy(false)
    }
  }

  const prepare = (decision: 'approve' | 'dismiss', origin: HTMLElement) => {
    trigger.current = origin
    void run(async (signal, current) => {
      const value = await previewSynixQuest(vaultId, question, proposal.number, fields, signal)
      current()
      setReview({ value, decision })
    })
  }

  const finish = async (original: RecoveryDraft, signal: AbortSignal, current: () => void, checkOnly: boolean) => {
    let confirmed: QuestDecisionReceipt
    try { confirmed = await completeSynixQuest(original, signal, checkOnly) }
    catch (error) {
      current()
      if (checkOnly && isUnrecordedSynixQuest(error)) setRetry(true)
      throw error
    }
    current()
    setReceipt(confirmed); setPending(null); setReview(null)
    await clearSynixQuest(original).catch(() => false)
    if (confirmed.quest_id) await useQuestStore.getState().loadQuests(vaultId).catch(() => undefined)
  }

  const commit = () => {
    if (!review) return
    void run(async (signal, current) => {
      const original = await stageSynixQuest(vaultId, question, review.value, review.decision)
      current()
      setPending(original); setReview(null)
      await finish(original, signal, current, false)
    })
  }

  const decision = receipt?.decision ?? proposal.decision
  const disabled = busy || expired || Boolean(pending || decision)
  return <section className="synix-quest-review" aria-label={proposal.label} aria-busy={busy}>
    <header><h5>{proposal.label}</h5><p>{proposal.rationale}</p></header>
    {!decision && !expired && <fieldset disabled={disabled}>
      <legend>Quest fields</legend>
      <label>Quest title<input value={fields.title} maxLength={300} onChange={event => setFields({ ...fields, title: event.target.value })} /></label>
      <label>Description<Textarea value={fields.description ?? ''} rows={2} maxLength={8000}
        onChange={event => setFields({ ...fields, description: event.target.value || null })} /></label>
      <label>Deadline (UTC)<input type="datetime-local" value={utcInput(fields.due_date)}
        onChange={event => setFields({ ...fields, due_date: event.target.value ? event.target.value + ':00Z' : null })} /></label>
      <Select ariaLabel="Quest priority" value={fields.priority} options={priorities}
        onValueChange={priority => setFields({ ...fields, priority })} disabled={disabled} />
      <p>Source · {proposal.source.title}</p>
    </fieldset>}
    {!pending && !decision && !expired && <div className="research-dialog-actions">
      <Button size="sm" variant="ghost" disabled={busy || !fields.title.trim()} onClick={event => prepare('dismiss', event.currentTarget)}>Review dismissal</Button>
      <Button size="sm" disabled={busy || !fields.title.trim()} onClick={event => prepare('approve', event.currentTarget)}>Review Quest</Button>
    </div>}
    {pending && <div className="research-dialog-actions">
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run((signal, current) => finish(pending, signal, current, true))}>Check recorded decision</Button>
      {retry && !decision && !expired && <Button size="sm" disabled={busy} onClick={() => void run((signal, current) => finish(pending, signal, current, false))}>Retry exact decision</Button>}
    </div>}
    {decision && <p role="status">{decision === 'approve' ? 'Quest created from this proposal.' : 'Proposal dismissed.'}</p>}
    {!decision && expired && <p role="status">This review expired. Request a new proposal.</p>}
    {error && <p role="alert" className="synix-errors">{error}</p>}
    {review && !decision && !expired && <ConfirmDialog workspace title={review.decision === 'approve' ? 'Approve this Quest' : 'Dismiss this proposal'}
      body={review.decision === 'approve' ? 'Create this private Quest with the reviewed fields.' : 'Save your dismissal of this proposal.'}
      confirmLabel={review.decision === 'approve' ? 'Create Quest' : 'Dismiss proposal'}
      onConfirm={commit} onCancel={() => setReview(null)} returnFocus={trigger.current} isBusy={busy}>
      <dl className="synix-quest-preview">
        <div><dt>Title</dt><dd>{review.value.fields.title}</dd></div>
        {review.value.fields.description && <div><dt>Description</dt><dd>{review.value.fields.description}</dd></div>}
        <div><dt>Priority</dt><dd>{review.value.fields.priority}</dd></div>
        <div><dt>Deadline</dt><dd>{review.value.fields.due_date ? utcInput(review.value.fields.due_date).replace('T', ' ') + ' UTC' : 'None'}</dd></div>
        {review.value.fields.category && <div><dt>Category</dt><dd>{review.value.fields.category}</dd></div>}
        <div><dt>Source</dt><dd>{proposal.source.title}</dd></div>
        <div><dt>Source revision</dt><dd>{review.value.source_revision}</dd></div>
        <div><dt>Expires</dt><dd>{new Date(review.value.expires_at).toLocaleTimeString()}</dd></div>
      </dl>
    </ConfirmDialog>}
  </section>
}
