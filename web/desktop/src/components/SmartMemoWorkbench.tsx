import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Link } from 'react-router-dom'
import { browserDraftLease, browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { listArchivedMemos, reconcileMemoSubmission, stageMemoSubmission,
  type ArchivedMemo, type MemoSourceReceipt } from '../platform/smartMemo'
import { clearAcknowledgedSynixQuestion, connectedFormCheckpoint, readConnectedProvider, readSynixScope,
  sendConnectedQuestion, stageConnectedQuestion, type ConnectedAnswer, type ConnectedQuestion } from '../platform/synixConnected'
import { useSettingsStore } from '../store/settingsStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import ConfirmDialog from './ConfirmDialog'
import SmartMemoItems from './SmartMemoItems'
import SynixVerifiedEvidence from './SynixVerifiedEvidence'
import { Button } from './ui/Button'

const request = 'Prepare separate editable Page, Quest and calendar event proposals where the selected memo supports them.'

export default function SmartMemoWorkbench({ vaultId, updateCapture, origin, onClose }: {
  vaultId: string; updateCapture: () => Promise<void>; origin: HTMLButtonElement | null; onClose: () => void
}) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [attested, setAttested] = useState(false)
  const [source, setSource] = useState<MemoSourceReceipt | null>(null)
  const [grant, setGrant] = useState<boolean | null>(null)
  const [provider, setProvider] = useState<boolean | null>(null)
  const [showArchive, setShowArchive] = useState(false)
  const [archives, setArchives] = useState<ArchivedMemo[] | null>(null)
  const [restore, setRestore] = useState<ArchivedMemo | null>(null)
  const [answer, setAnswer] = useState<{ value: ConnectedAnswer; request: ConnectedQuestion; draft: RecoveryDraft } | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const operation = useRef<AbortController | null>(null)
  const mode = useSettingsStore(state => state.browserMode)

  useEffect(() => {
    const load = new AbortController(), guard = browserSessionGuard()
    void Promise.all([readConnectedProvider(vaultId, load.signal), readSynixScope(vaultId, load.signal)]).then(([status, scope]) => {
      guard(); load.signal.throwIfAborted()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) return
      setProvider(status.available)
      setGrant(scope.consent?.enabled === true && scope.grants.some(item => item.category === 'smart_memo' && item.enabled))
    }).catch(() => {
      if (!load.signal.aborted) setError('Current Smart Memo access could not be checked.')
    })
    return () => { load.abort(); operation.current?.abort() }
  }, [vaultId])

  const run = async (work: (signal: AbortSignal, current: () => void) => Promise<void>) => {
    if (operation.current) return
    const active = new AbortController(), guard = browserSessionGuard()
    operation.current = active
    const current = () => {
      guard(); active.signal.throwIfAborted()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) throw new Error('Reopen the original Vault.')
    }
    setWaiting(true); setError('')
    try { current(); await work(active.signal, current) }
    catch (failure) {
      try { current(); setError(failure instanceof Error ? failure.message : 'The Smart Memo action could not be verified.') }
      catch { /* An inactive Vault cannot display the old result. */ }
    } finally {
      if (operation.current === active) operation.current = null
      if (!active.signal.aborted) setWaiting(false)
    }
  }

  const saveSource = () => run(async (signal, current) => {
    if (!attested || !title.trim() || !body.trim() || uncertain) return
    const original = await stageMemoSubmission(vaultId, { kind: 'source', input: {
      operation_id: crypto.randomUUID(), title, body, authored_here: true,
    } })
    current(); setUncertain(true)
    const { response, cleared } = await reconcileMemoSubmission(original, signal)
    current()
    if (!('capture_id' in response)) throw new Error('The original Capture could not be verified.')
    setUncertain(false); setSource(response)
    setNotice(cleared ? 'The original memo is saved in Capture.' : 'The original is saved. Check its local copy in Recovery.')
    await updateCapture()
  })

  const prepare = () => run(async (signal, current) => {
    if (!source || !provider || !grant || !mode || mode.minimal || uncertain) return
    const lease = browserDraftLease()
    if (!lease?.isCurrent()) throw new Error('Open the original browser account.')
    const original: ConnectedQuestion = { operation_id: crypto.randomUUID(), mode_generation: mode.generation,
      source_ids: [source.capture_id], intent: 'smart_memo', prompt: request }
    const checkpoint = connectedFormCheckpoint(lease, vaultId, original.operation_id)
    try {
      checkpoint.stage(original, JSON.stringify(original))
      const form = await checkpoint.flush()
      current()
      if (!form) throw new Error('The original question is unavailable.')
      checkpoint.seal()
      const protectedQuestion = await stageConnectedQuestion(vaultId, original, form)
      checkpoint.transferred(form)
      current(); setUncertain(true)
      const value = await sendConnectedQuestion(protectedQuestion, signal)
      current()
      if (value.memo_source?.id !== source.capture_id || !value.memo_proposals) throw new Error('The answer does not match this memo.')
      setAnswer({ value, request: original, draft: protectedQuestion }); setUncertain(false)
    } finally { checkpoint.dispose() }
  })

  const openArchive = () => run(async (signal, current) => {
    const items = await listArchivedMemos(vaultId, signal)
    current(); setArchives(items); setShowArchive(true)
  })

  const restoreCapture = () => run(async (signal, current) => {
    if (!restore) return
    const original = await stageMemoSubmission(vaultId, { kind: 'restore', captureId: restore.capture_id, input: {
      operation_id: crypto.randomUUID(), expected_revision: restore.revision,
    } })
    current(); setRestore(null); setUncertain(true)
    const { response } = await reconcileMemoSubmission(original, signal)
    current()
    if (!('capture_id' in response) || response.archived !== false) throw new Error('The restored source could not be verified.')
    const remaining = await listArchivedMemos(vaultId, signal)
    current(); setArchives(remaining); setUncertain(false); setNotice('The original Capture is back in the inbox.')
    await updateCapture()
  })

  const finish = async (archived: boolean) => {
    if (!answer) return
    const guard = browserSessionGuard()
    const cleared = await clearAcknowledgedSynixQuestion(answer.draft).catch(() => false)
    guard()
    if (useWorkspaceStore.getState().activeVaultId !== vaultId) return
    setAnswer(null); setSource(null); setTitle(''); setBody(''); setAttested(false)
    setNotice((archived ? 'The original Capture was archived.' : 'The original Capture was kept.')
      + (cleared ? '' : ' Its local question can be checked in Recovery.'))
    await updateCapture()
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !waiting) onClose() }}>
    <Dialog.Portal><Dialog.Overlay className="research-overlay" />
      <Dialog.Content className="research-dialog smart-memo-dialog" onCloseAutoFocus={event => {
        event.preventDefault()
        if (origin?.isConnected) origin.focus({ preventScroll: true })
      }}>
        <Dialog.Title>Smart Memo</Dialog.Title>
        <Dialog.Description>Save your own text as a Capture before requesting separate, reviewed proposals.</Dialog.Description>
        {notice && <p role="status">{notice}</p>}
        {error && <p className="synix-errors" role="alert">{error}</p>}
        {uncertain && <p role="status">The original request is protected in Recovery. Reconcile it before retrying.</p>}
        {showArchive ? <section className="smart-memo-review" aria-label="Smart Memo archive">
          <h3>Smart Memo archive</h3>
          {!archives?.length && <p>No archived memos in this Vault.</p>}
          {archives && archives.length >= 30 && <p>Showing the latest 30 archived memos.</p>}
          {archives?.map(memo => <div className="smart-memo-item" key={memo.capture_id}>
            <strong>{memo.title}</strong><Button variant="ghost" disabled={waiting || uncertain}
              onClick={() => setRestore(memo)}>Review restore</Button>
          </div>)}
          <Button variant="ghost" disabled={waiting} onClick={() => setShowArchive(false)}>Back to Smart Memo</Button>
        </section> : <>
          {!source && <form className="smart-memo-fields" onSubmit={event => { event.preventDefault(); void saveSource() }}>
            <label>Memo title<input value={title} maxLength={200} disabled={waiting || uncertain}
              onChange={event => setTitle(event.target.value)} /></label>
            <label>Original text<textarea value={body} maxLength={4000} disabled={waiting || uncertain}
              onChange={event => setBody(event.target.value)} /></label>
            <label className="smart-memo-attestation"><input type="checkbox" checked={attested} disabled={waiting || uncertain}
              onChange={event => setAttested(event.target.checked)} />I wrote this text here. It was not copied from an excluded or unknown source.</label>
            <Button type="submit" disabled={waiting || uncertain || !attested || !title.trim() || !body.trim()}>Save original Capture</Button>
          </form>}
          {source && !answer && <div className="smart-memo-intake">
            {provider === false && <p>The simulated provider is unavailable.</p>}
            {grant === false && <p><Link to={'/workspace/' + encodeURIComponent(vaultId) + '/synix'}>Review Smart Memo access and provider consent</Link></p>}
            {mode?.minimal && <p>Synix is paused in Minimal Mode.</p>}
            <Button disabled={waiting || uncertain || provider !== true || grant !== true || !mode || mode.minimal}
              onClick={() => void prepare()}>Prepare proposals · Simulation</Button>
          </div>}
          {answer?.value.memo_source && answer.value.memo_proposals && <SynixVerifiedEvidence key={answer.value.operation_id}
            vaultId={vaultId} value={answer.value} original={answer.request} onUnavailable={() => {
              setAnswer(null); setUncertain(true); setError('Current access changed. Check the original operation in Recovery.')
            }}>
            {verified => verified.memo_source && verified.memo_proposals &&
              <SmartMemoItems vaultId={vaultId} original={answer.request} source={verified.memo_source}
                proposals={verified.memo_proposals} onSourceChoice={finish} />}
          </SynixVerifiedEvidence>}
        </>}
        <div className="research-dialog-actions">
          {!showArchive && !answer && <Button variant="ghost" disabled={waiting || uncertain}
            onClick={() => void openArchive()}>Open Smart Memo archive</Button>}
          <Dialog.Close asChild><Button variant="ghost" disabled={waiting}>Close Smart Memo</Button></Dialog.Close>
        </div>
        {restore && <ConfirmDialog workspace title="Restore the original Capture?"
          body={restore.title} confirmLabel="Restore Capture" isBusy={waiting}
          error={error} onConfirm={() => void restoreCapture()} onCancel={() => setRestore(null)} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
