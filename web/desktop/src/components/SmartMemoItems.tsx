import { useEffect, useRef, useState } from 'react'
import { useSynixEvidenceEdit } from '../platform/synixEvidenceEdits'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import { browserSessionGuard } from '../platform/browserSession'
import { editableMemoFields, listMemoReceipts, previewMemoItem, reconcileMemoSubmission, stageMemoSubmission,
  type MemoFields, type MemoItemReceipt, type MemoPreview, type MemoDecision, type MemoProposal } from '../platform/smartMemo'
import type { ConnectedQuestion } from '../platform/synixConnected'
import { useWorkspaceStore } from '../store/workspaceStore'

type Source = { id: string; title: string }
type MemoReview = { preview: MemoPreview; decision: MemoDecision; opener: HTMLElement }

const labels = { create_page: 'Page', create_quest: 'Quest', create_calendar_event: 'Calendar event' }
const instantInput = (value?: string | null) => value ? new Date(value).toISOString().slice(0, 16) : ''
const utc = (value: string) => value ? new Date(value + 'Z').toISOString() : ''

function EditMemoFields({ fields, disabled, change }: {
  fields: MemoFields; disabled: boolean; change: (fields: MemoFields) => void
}) {
  return <fieldset disabled={disabled} className="smart-memo-fields">
    <label>Title<input value={fields.title} maxLength={fields.type === 'create_page' ? 200 : 300}
      onChange={event => change({ ...fields, title: event.target.value })} /></label>
    {fields.type === 'create_page' && <label>Page content<textarea value={fields.body} maxLength={8000}
      onChange={event => change({ ...fields, body: event.target.value })} /></label>}
    {fields.type === 'create_quest' && <>
      <label>Quest description<textarea value={fields.description ?? fields.notes ?? ''} maxLength={8000}
        onChange={event => change({ ...fields, description: event.target.value })} /></label>
      <label>Priority<select value={fields.priority}
        onChange={event => change({ ...fields, priority: event.target.value as typeof fields.priority })}>
        <option value="none">None</option><option value="low">Low</option><option value="medium">Medium</option>
        <option value="high">High</option><option value="urgent">Urgent</option>
      </select></label>
      <label>Deadline (UTC)<input type="datetime-local" value={instantInput(fields.due_date)}
        onChange={event => change({ ...fields, due_date: utc(event.target.value) || null })} /></label>
    </>}
    {fields.type === 'create_calendar_event' && <>
      <label>Starts (UTC)<input type="datetime-local" value={instantInput(fields.start_time)}
        onChange={event => change({ ...fields, start_time: utc(event.target.value) })} /></label>
      <label>Ends (UTC)<input type="datetime-local" value={instantInput(fields.end_time)}
        onChange={event => change({ ...fields, end_time: utc(event.target.value) })} /></label>
      <label>Event description<textarea value={fields.description ?? ''} maxLength={8000}
        onChange={event => change({ ...fields, description: event.target.value })} /></label>
      <label>Location<input value={fields.location ?? ''} maxLength={500}
        onChange={event => change({ ...fields, location: event.target.value })} /></label>
    </>}
  </fieldset>
}

function reviewedText(fields: MemoFields) {
  if (fields.type === 'create_page') return fields.body
  if (fields.type === 'create_quest') return [fields.description ?? fields.notes, 'Priority: ' + fields.priority,
    fields.due_date && 'Deadline: ' + fields.due_date, fields.category && 'Category: ' + fields.category].filter(Boolean).join('\n')
  return [fields.start_time + ' → ' + fields.end_time, fields.location, fields.description].filter(Boolean).join('\n')
}

export default function SmartMemoItems({ vaultId, original, source, proposals, onSourceChoice }: {
  vaultId: string; original: ConnectedQuestion; source: Source; proposals: MemoProposal[];
  onSourceChoice: (archived: boolean) => Promise<void>
}) {
  const [fields, setFields] = useSynixEvidenceEdit<Record<number, MemoFields>>('memo:fields', Object.fromEntries(
    proposals.map(proposal => [proposal.number, editableMemoFields(proposal)])))
  const [receipts, setReceipts] = useState<Record<number, MemoItemReceipt>>({})
  const [review, setReview] = useState<MemoReview | null>(null)
  const [sourceChoice, setSourceChoice] = useState<'keep' | 'archive' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [actionUncertain, setActionUncertain] = useSynixEvidenceEdit('memo:uncertain', false)
  const operation = useRef<AbortController | null>(null)

  useEffect(() => {
    const load = new AbortController(), guard = browserSessionGuard()
    void listMemoReceipts(vaultId, original, load.signal).then(rows => {
      guard(); load.signal.throwIfAborted()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) return
      const observed = Object.fromEntries(rows.filter(row => row.turn_id === original.operation_id && row.source_id === source.id)
        .map(row => [row.number, row]))
      setReceipts(current => ({ ...observed, ...current }))
    }).catch(() => {
      if (!load.signal.aborted) setError('Saved item receipts could not be refreshed.')
    })
    return () => { load.abort(); operation.current?.abort() }
  }, [original, source.id, vaultId])

  const run = async (action: (signal: AbortSignal, current: () => void) => Promise<void>) => {
    if (operation.current) return
    const active = new AbortController(), guard = browserSessionGuard()
    operation.current = active
    const current = () => {
      guard(); active.signal.throwIfAborted()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) throw new Error('Reopen the original Vault.')
    }
    setBusy(true); setError('')
    try { current(); await action(active.signal, current) }
    catch (failure) {
      try { current(); setError(failure instanceof Error ? failure.message : 'Smart Memo could not complete this action.') }
      catch { /* Retired scope cannot present the result. */ }
    } finally {
      if (operation.current === active) operation.current = null
      if (!active.signal.aborted) setBusy(false)
    }
  }

  const preview = (number: number, decision: MemoDecision, opener: HTMLElement) => run(async (signal, current) => {
    const saved = await previewMemoItem(vaultId, number, { original_question: original, decision, fields: fields[number] }, signal)
    current()
    if (saved.turn_id !== original.operation_id || saved.number !== number || saved.source_id !== source.id
      || saved.decision !== decision || saved.fields.type !== fields[number].type) throw new Error('The review does not match this item.')
    setReview({ preview: saved, decision, opener })
  })

  const apply = () => run(async (signal, current) => {
    if (!review) return
    const exact = review.preview
    const draft = await stageMemoSubmission(vaultId, { kind: 'item', number: exact.number, input: {
      original_question: original, fields: exact.fields, decision: review.decision, decision_id: crypto.randomUUID(),
      review_digest: exact.review_digest,
    } })
    current()
    setActionUncertain(true)
    setReview(null)
    const { response, cleared } = await reconcileMemoSubmission(draft, signal)
    current()
    if (!('decision_id' in response)) throw new Error('The output receipt could not be verified.')
    setReceipts(rows => ({ ...rows, [response.number]: response }))
    setNotice(cleared ? 'Item decision recorded.' : 'Decision recorded. Its local copy still needs checking in Recovery.')
    setActionUncertain(false)
  })

  const retain = () => run(async (signal, current) => {
    if (!sourceChoice) return
    const draft = await stageMemoSubmission(vaultId, { kind: 'source-choice',
      input: { operation_id: crypto.randomUUID(), original_question: original, choice: sourceChoice } })
    current()
    setActionUncertain(true)
    setSourceChoice(null)
    const { response } = await reconcileMemoSubmission(draft, signal)
    current()
    if (!('capture_id' in response) || response.capture_id !== source.id || response.archived !== (sourceChoice === 'archive')) {
      throw new Error('The original source receipt could not be verified.')
    }
    setActionUncertain(false)
    await onSourceChoice(response.archived)
  })

  const allResolved = proposals.length > 0 && proposals.every(proposal => receipts[proposal.number])
  const canArchive = allResolved && Object.values(receipts).some(receipt => receipt.decision === 'approve')
  return <section className="smart-memo-review" aria-label="Smart Memo proposals" aria-busy={busy}>
    <h3>Review each proposal</h3>
    {proposals.length === 0 && <p>Synix found no proposals it could ground in the original memo.</p>}
    {error && <p className="synix-errors" role="alert">{error}</p>}
    {actionUncertain && <p role="status">The exact request is protected in Recovery. Check its receipt before making another decision.</p>}
    {notice && <p role="status">{notice}</p>}
    {proposals.map(({ number, action }) => <section className="smart-memo-item" key={number} aria-label={labels[action.type] + ' proposal'}>
      <h4>{labels[action.type]}</h4>
      <p>{action.rationale}</p>
      {receipts[number] ? <p role="status">{receipts[number].decision === 'approve' ? 'Created' : 'Dismissed'}</p>
        : <>
          <EditMemoFields fields={fields[number]} disabled={busy || actionUncertain}
            change={next => setFields({ ...fields, [number]: next })} />
          <div className="research-dialog-actions">
            <Button size="sm" variant="ghost" disabled={busy || actionUncertain}
              onClick={event => void preview(number, 'dismiss', event.currentTarget)}>Review dismissal</Button>
            <Button size="sm" disabled={busy || actionUncertain || !fields[number].title.trim()}
              onClick={event => void preview(number, 'approve', event.currentTarget)}>Review {labels[action.type]}</Button>
          </div>
        </>}
    </section>)}
    <div className="research-dialog-actions">
      <Button variant="ghost" disabled={busy || actionUncertain} onClick={() => setSourceChoice('keep')}>Keep original</Button>
      <Button variant="ghost" disabled={busy || actionUncertain || !canArchive} onClick={() => setSourceChoice('archive')}>Archive original</Button>
    </div>
    {review && <ConfirmDialog workspace title={review.decision === 'approve' ? 'Approve this proposal?' : 'Dismiss this proposal?'}
      body={'Original Capture: ' + source.title} confirmLabel={review.decision === 'approve' ? 'Create this item' : 'Dismiss this item'}
      returnFocus={review.opener} isBusy={busy} error={error} onConfirm={() => void apply()} onCancel={() => setReview(null)}>
      <strong>{review.preview.fields.title}</strong>
      <p className="smart-memo-exact">{reviewedText(review.preview.fields)}</p>
    </ConfirmDialog>}
    {sourceChoice && <ConfirmDialog workspace title={sourceChoice === 'archive' ? 'Archive the original Capture?' : 'Keep the original Capture?'}
      body={sourceChoice === 'archive' ? 'It will leave the inbox. You can restore it from Smart Memo archive.' : 'The original stays available in Capture.'}
      confirmLabel={sourceChoice === 'archive' ? 'Archive Capture' : 'Keep Capture'} error={error} isBusy={busy}
      onConfirm={() => void retain()} onCancel={() => setSourceChoice(null)} />}
  </section>
}
