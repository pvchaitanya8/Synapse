import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard, currentBrowserSession, type BrowserDraftLease } from '../platform/browserSession'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { CollectionRestoreCheckpoint, loadCollectionRestore, pendingCollectionRestore, readCollectionRestoreForm,
  readCollectionRestoreOperation, reopenRejectedCollectionRestore, stageCollectionRestore, submitCollectionRestore,
  type CollectionRestoreForm, type CollectionRestoreReview, type MembershipState } from '../platform/questCollectionRestore'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import { useQuestStore } from '../store/questStore'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import { exportRecoveryDrafts } from './recoveryExport'
import '../styles/sapphire.css'
import '../styles/pageQuests.css'

const captions: Record<MembershipState, string> = {
  detached: 'In Inbox after collection deletion', edited: 'Edited since collection deletion — choose explicitly',
  moved: 'Moved to another collection — choose explicitly', trashed: 'In Trash — restore this task separately', already_member: 'Already in this collection',
}
type Props = {
  vaultId: string; collectionId: string; previous?: RecoveryDraft; embedded?: boolean; returnFocus?: HTMLElement | null
  onClose: () => void; onSaved: () => Promise<void>; onBusyChange?: (busy: boolean) => void
  onBeforeLeave?: (keep: (() => Promise<void>) | null) => void; onDiscard?: (draft: RecoveryDraft) => void
  discardPending?: boolean
}

/** Current server values are reviewed; only membership is restored. */
export default function QuestCollectionRestoreReview({ vaultId, collectionId, previous: supplied, embedded = false,
  returnFocus, onClose, onSaved, onBusyChange, onBeforeLeave, onDiscard, discardPending = false }: Props) {
  const [previous, setPrevious] = useState<RecoveryDraft | undefined>(supplied)
  const [values, setValues] = useState<CollectionRestoreForm | null>(null)
  const [review, setReview] = useState<CollectionRestoreReview | null>(null)
  const [operation, setOperation] = useState<RecoveryDraft | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false)
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [acknowledged, setAcknowledged] = useState(false)
  const sequence = useRef(0), controller = useRef<AbortController | null>(null), writing = useRef(false)
  const errorElement = useRef<HTMLParagraphElement>(null)
  const create = useCallback((lease: BrowserDraftLease, vault: string, editor: string) =>
    new CollectionRestoreCheckpoint(lease, vault, previous?.workflow === 'quest_collection_restore_form' ? previous : null, editor), [previous])
  const dirty = Boolean(values && !operation && !acknowledged)
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId, entityId: collectionId, values, dirty, composing: false,
    frozen: loading || busy || Boolean(operation) || acknowledged, label: 'Collection restore choices', prefix: 'collection-restore',
    onLeave: onClose, create, previous: previous?.workflow === 'quest_collection_restore_form' ? previous : null, registerNavigation: !embedded })
  const blocked = loading || busy || checkpoint.paused || Boolean(operation) || acknowledged || discardPending

  async function load(retained?: RecoveryDraft) {
    const request = ++sequence.current, guard = browserSessionGuard(), abort = new AbortController()
    controller.current?.abort(); controller.current = abort
    const current = () => { try { guard(); return sequence.current === request && !abort.signal.aborted } catch { return false } }
    setLoading(true); setError(''); setReview(null)
    try {
      const stored = retained ?? await pendingCollectionRestore(vaultId, collectionId)
      if (!current()) return
      if (stored) {
        const saved = await readDraft(stored.key)
        if (!current()) return
        if (!saved || saved.generation !== stored.generation) throw new Error('The restore record changed. Reopen Recovery drafts.')
        if (saved.userId !== currentBrowserSession()?.user.id || saved.userId !== stored.userId || saved.vaultId !== vaultId || saved.entityId !== collectionId) throw new Error('Open the account and collection that own this restore.')
        if (saved.workflow === 'quest_collection_restore_operation') {
          readCollectionRestoreOperation(saved); setOperation(saved); setPrevious(undefined); setValues(null)
          return
        }
        readCollectionRestoreForm(saved); setPrevious(saved)
      }
      const latest = await loadCollectionRestore(vaultId, collectionId, abort.signal)
      if (!current()) return
      const old = stored ? readCollectionRestoreForm(stored) : null
      const sameDeletion = !old || old.deletionBatchId === latest.deletion_batch_id
      const selectedIds = old && sameDeletion ? old.selectedIds : old ? [] : latest.memberships.filter(row => row.state === 'detached').map(row => row.quest_id)
      setReview(latest); setOperation(null)
      setValues({ collectionId, title: latest.collection.name, revision: latest.collection.hlc_timestamp,
        deletionBatchId: latest.deletion_batch_id, selectedIds })
      if (!sameDeletion) setNotice('This is a different collection deletion. Earlier choices were cleared; review the current memberships.')
    } catch (failure) { if (current()) setError(failure instanceof Error ? failure.message : 'The current restore review could not be loaded.') }
    finally { if (current()) setLoading(false) }
  }
  useEffect(() => {
    const requests = sequence
    void load(supplied)
    return () => { requests.current++; controller.current?.abort() }
    // The parent pins account/Vault/collection and the selected recovery record.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultId, collectionId, supplied])
  useEffect(() => { onBusyChange?.(busy || checkpoint.paused); return () => onBusyChange?.(false) }, [onBusyChange, busy, checkpoint.paused])
  const keep = checkpoint.keep
  useEffect(() => {
    onBeforeLeave?.(async () => { if (writing.current) throw new Error('Wait for the original restore to finish.'); if (dirty) await keep() })
    return () => onBeforeLeave?.(null)
  }, [onBeforeLeave, dirty, keep])
  useEffect(() => { if (error) errorElement.current?.focus() }, [error])

  async function close() {
    if (writing.current || checkpoint.paused || discardPending) return
    try { if (dirty) await checkpoint.close(); else onClose() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Keep this tab open until the choices are retained.') }
  }
  async function refresh() {
    if (writing.current || loading || operation || discardPending) return
    try { if (dirty) await checkpoint.keep(); await load() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'The review could not refresh; your choices remain here.') }
  }
  async function more() {
    if (blocked || !review?.next_cursor) return
    const request = sequence.current, guard = browserSessionGuard(), abort = controller.current
    if (!abort) return
    setLoading(true); setError('')
    try {
      const page = await loadCollectionRestore(vaultId, collectionId, abort.signal, review.next_cursor, review.collection.hlc_timestamp)
      guard()
      if (sequence.current !== request || abort.signal.aborted) return
      if (page.deletion_batch_id !== review.deletion_batch_id || page.collection.hlc_timestamp !== review.collection.hlc_timestamp
        || page.memberships.some(row => review.memberships.some(old => old.quest_id === row.quest_id)) || page.next_cursor === review.next_cursor) {
        throw new Error('The collection review changed. Refresh before restoring.')
      }
      setReview({ ...page, memberships: [...review.memberships, ...page.memberships] })
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'More memberships could not be loaded.')
    } finally { if (sequence.current === request) setLoading(false) }
  }
  async function submit() {
    if (writing.current || loading || checkpoint.paused || discardPending) return
    const request = sequence.current, guard = browserSessionGuard()
    const current = () => { try { guard(); return sequence.current === request } catch { return false } }
    let original = operation
    writing.current = true; setBusy(true); setError(''); setNotice('')
    try {
      if (!acknowledged) {
        let pending = original
        if (!pending) {
          if (!review || !values) return
          await checkpoint.beforeSubmit()
          if (!current()) return
          const raw = checkpoint.retainedDraft()
          if (!raw) throw new Error('Keep the review choices on this device before restoring.')
          pending = await stageCollectionRestore(raw, review)
          if (!current()) return
          original = pending; setOperation(pending); checkpoint.transferred(raw)
        }
        const result = await submitCollectionRestore(pending)
        if (!current()) return
        setAcknowledged(true)
        if (result.cleanupWarning) { setNotice(result.cleanupWarning); return }
      }
      await useQuestStore.getState().loadQuestWorkspace(vaultId)
      if (!current()) return
      if (useQuestStore.getState().workspaceLoads[vaultId]?.status !== 'ready') throw new Error('Restore acknowledged. Refresh the workspace to see the saved memberships.')
      await onSaved()
    } catch (failure) {
      if (!current()) return
      if (!original) checkpoint.resume()
      const retained = await pendingCollectionRestore(vaultId, collectionId).catch(() => undefined)
      if (!current()) return
      if (retained?.workflow === 'quest_collection_restore_operation') setOperation(retained)
      setError(failure instanceof Error ? failure.message : 'The restore result is uncertain. Check the original request before changing choices.')
    } finally { writing.current = false; if (current()) setBusy(false) }
  }
  async function reopen() {
    if (!operation || writing.current || discardPending) return
    const request = sequence.current, guard = browserSessionGuard()
    writing.current = true; setBusy(true); setError('')
    try {
      const raw = await reopenRejectedCollectionRestore(operation)
      guard()
      if (sequence.current !== request) return
      setOperation(null); setPrevious(raw); await load(raw)
      guard()
      if (sequence.current === request + 1) setNotice('Current memberships loaded. Earlier choices are retained; review moved and edited tasks before restoring.')
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'The rejected request could not be reopened.')
    } finally { writing.current = false; setBusy(false) }
  }
  async function discardDraft() {
    if (!onDiscard || writing.current || checkpoint.paused || discardPending) return
    const request = sequence.current, guard = browserSessionGuard()
    const current = () => { try { guard(); return sequence.current === request } catch { return false } }
    writing.current = true; setBusy(true); setError('')
    try {
      if (dirty) await checkpoint.keep()
      if (!current()) return
      const retained = operation ?? checkpoint.retainedDraft() ?? previous
      if (!retained) throw new Error('Reopen Recovery drafts before discarding these choices.')
      const stored = await readDraft(retained.key)
      if (!current()) return
      if (!stored || stored.generation !== retained.generation) throw new Error('A newer restore draft exists. Reopen it before discarding.')
      onDiscard(stored)
    } catch (failure) { if (current()) setError(failure instanceof Error ? failure.message : 'The latest restore draft could not be selected for discard.') }
    finally { writing.current = false; if (current()) setBusy(false) }
  }
  const operationBody = operation ? readCollectionRestoreOperation(operation) : null
  const selected = new Set(values?.selectedIds ?? [])
  const unavailable = values?.selectedIds.filter(id => !review?.memberships.some(row => row.quest_id === id && !['trashed', 'already_member'].includes(row.state))) ?? []
  const label = acknowledged ? 'Refresh saved workspace' : operation ? operation.payload.outcome === 'rejected' ? 'Review changed collection' : 'Check original restore' : 'Restore collection'
  const confirm = () => { if (operation?.payload.outcome === 'rejected') void reopen(); else void submit() }
  const body = <div className="page-quest-content collection-restore-body" aria-busy={loading || busy}>
    {loading && <p role="status">Loading current collection memberships…</p>}
    {operationBody ? <section aria-label="Original collection restore"><h3>{operation?.title}</h3>
      <p>{operationBody.memberships.length} selected task memberships. The original request stays unchanged while its result is checked.</p>
      <p>{acknowledged ? 'The restore was acknowledged. Refreshing the workspace does not submit another restore.' : operation?.payload.outcome === 'rejected' ? 'The server rejected this request. Reopen and review current memberships before submitting a new operation.' : 'Acknowledgment is pending. Checking again resolves the same operation; it does not repeat a saved move.'}</p>
      {operation && <Button variant="ghost" disabled={busy} onClick={() => {
        const guard = browserSessionGuard()
        void readDraft(operation.key).then(stored => { guard(); if (!stored || stored.generation !== operation.generation) throw new Error('The restore record changed. Reopen Recovery drafts.'); exportRecoveryDrafts([stored]) }).catch(failure => { try { guard(); setError(failure instanceof Error ? failure.message : 'Export failed.') } catch { /* Retired context cannot publish. */ } })
      }}>Export original restore</Button>}</section> : review && values ? <>
      <div className="page-quest-source"><small>Restore Quest Collection</small><strong>{review.collection.name}</strong>
        <p>Task text, deadlines, completion and manual order stay unchanged. Only selected memberships move back; all other tasks stay where they are.</p></div>
      {review.history === 'legacy_unknown' && <p className="recovery-warning">Earlier membership history is unavailable. Restore the collection alone; choose task locations separately afterward.</p>}
      <p role="status">{selected.size} selected · {review.memberships.length} memberships loaded{review.next_cursor ? ' · More available' : ''}</p>
      {review.next_cursor && <p>Only loaded, selected memberships will move. Load more to review additional tasks.</p>}
      <ul className="calendar-series-occurrences" aria-label="Collection membership review">
        {review.memberships.map(row => <li key={row.quest_id}><label className="collection-restore-choice">
          <input type="checkbox" aria-label={`Move ${row.title} back to ${review.collection.name}`} aria-describedby={`collection-restore-${row.quest_id}`}
            checked={selected.has(row.quest_id)} disabled={blocked || ['trashed', 'already_member'].includes(row.state)} onChange={event => {
              const checked = event.target.checked
              if (blocked || writing.current) return
              if (checked && selected.size >= 1000) { setError('Select up to 1,000 memberships per restore. Unselected tasks stay in their current locations.'); return }
              setValues(current => current ? { ...current, selectedIds: checked ? [...current.selectedIds, row.quest_id] : current.selectedIds.filter(id => id !== row.quest_id) } : current)
            }} />
          <span><strong>{row.title}</strong><span id={`collection-restore-${row.quest_id}`}>{captions[row.state]}{row.current_collection_id && row.state === 'moved' ? ` · ${row.current_collection_name ?? 'Current collection unavailable'}` : ''} · {row.status === 'done' ? 'Completed' : 'Unfinished'}</span></span>
        </label></li>)}
      </ul>
      {!review.memberships.length && <p>No recorded task memberships in this deletion. The collection can return on its own.</p>}
      {unavailable.length > 0 && <div className="recovery-warning"><p>{unavailable.length} retained choices are not loaded or no longer eligible. Load more to review them, or clear these choices.</p><Button variant="ghost" disabled={blocked} onClick={() => setValues(value => value ? { ...value, selectedIds: value.selectedIds.filter(id => !unavailable.includes(id)) } : value)}>Clear unavailable choices</Button></div>}
      {review.next_cursor && <Button variant="ghost" disabled={blocked} onClick={() => { void more() }}>Load more memberships</Button>}
      <Button variant="ghost" disabled={blocked} onClick={() => { void refresh() }}>Refresh current review</Button>
      {checkpoint.state.status !== 'idle' && <p role={checkpoint.state.error ? 'alert' : 'status'}>{checkpoint.state.error ?? (checkpoint.state.status === 'kept' ? 'Choices kept on this device; collection not restored yet.' : 'Keeping restore choices on this device…')}</p>}
    </> : !loading && !operation && <Button variant="ghost" disabled={busy} onClick={() => { void load() }}>Retry current review</Button>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" tabIndex={-1} ref={errorElement}>{error}</p>}
  </div>
  const disabled = discardPending || loading || (!operation && !acknowledged && (!review || unavailable.length > 0))
  if (!embedded) return <ConfirmDialog workspace title="Restore Quest Collection" body="Review current task locations before restoring. No tasks will be cloned or taken out of Trash."
    contentClassName="sapphire page-quest-dialog" confirmLabel={label} confirmDisabled={disabled} cancelLabel="Keep and close"
    returnFocus={returnFocus} isBusy={busy || checkpoint.paused} onCancel={() => { void close() }} onConfirm={confirm}>{body}</ConfirmDialog>
  return <div className="sapphire page-quest-embedded">{body}<div className="research-dialog-actions page-quest-actions">
    <Button disabled={disabled || busy || checkpoint.paused} onClick={confirm}>{label}</Button>
    <Button variant="ghost" disabled={busy || checkpoint.paused || discardPending} onClick={() => { void close() }}>Keep and close</Button>
    {onDiscard && (previous || operation || checkpoint.retainedDraft()) && <Button variant="ghost" disabled={busy || checkpoint.paused || discardPending} onClick={() => { void discardDraft() }}>Discard restore draft</Button>}
  </div></div>
}
