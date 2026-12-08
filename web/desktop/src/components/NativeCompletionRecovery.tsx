import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { isDesktop } from '../platform/runtime'
import { finishNativeCompletionRecovery, listNativeCompletionRecovery, prepareNativeCompletionRecovery, reviewNativeCompletionRecovery, submitNativeCompletionRecovery, type NativeCompletionRecovery as Entry, type NativeCompletionReview } from '../platform/nativeCompletionRecovery'
import type { RecoveryDraft } from '../platform/drafts'
import { compareRecovery, mergeRecovery, type RecoveryField, type RecoverySnapshot } from '../platform/recoveryMerge'
import { exportRecoveryDrafts } from './recoveryExport'
import RecoveryComparison from './RecoveryComparison'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import { Download, RefreshCw, Search, X } from './ui/icons'

function recoveryDraft(entry: Entry, userId: string): RecoveryDraft {
  const quest = entry.operation.completed
  return { key: entry.operation_id, userId, vaultId: quest.vault_id, entityType: 'quest', entityId: quest.id,
    title: quest.title, savedAt: quest.updated_at, baseRevision: entry.operation.expected_revision,
    schemaVersion: 2, generation: entry.local_generation, baseline: entry.baseline ? { ...entry.baseline } : undefined,
    payload: { ...quest }, retainedFields: { native_completion: entry } }
}
function comparison(review: NativeCompletionReview): RecoverySnapshot {
  const quest = review.snapshot.quests[0]
  if (!quest || quest.id !== review.entry.operation.completed.id || quest.vault_id !== review.entry.operation.completed.vault_id) throw new Error('The saved task could not be verified.')
  return { state: quest.is_deleted ? 'deleted' : 'available', entity: { ...quest }, revision: quest.hlc_timestamp, editable_fields: review.snapshot.editable_fields }
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export default function NativeCompletionRecovery({ vaultId, onSaved }: { vaultId: string; onSaved: () => Promise<void> }) {
  const userId = useAuthStore(state => state.user?.id)
  const locked = useAuthStore(state => state.isLocked)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  if (!isDesktop() || !userId || locked || !authenticated) return null
  return <NativeCompletionRecoveryView key={`${userId}:${vaultId}`} vaultId={vaultId} onSaved={onSaved} />
}

function NativeCompletionRecoveryView({ vaultId, onSaved }: { vaultId: string; onSaved: () => Promise<void> }) {
  const userId = useAuthStore(state => state.user?.id)
  const locked = useAuthStore(state => state.isLocked)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const [entries, setEntries] = useState<Entry[]>([])
  const [listError, setListError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Entry | null>(null)
  const [review, setReview] = useState<NativeCompletionReview | null>(null)
  const [fields, setFields] = useState<RecoveryField[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [discard, setDiscard] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const sequence = useRef(0)
  const submitting = useRef(false)
  const alive = useRef(true)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => { const lifecycle = alive; lifecycle.current = true; return () => { lifecycle.current = false } }, [])

  useEffect(() => {
    if (!isDesktop() || !userId || locked || !authenticated) return
    let alive = true
    let reading = false
    const requests = sequence
    const guard = workspaceSessionGuard()
    const load = async () => {
      if (reading || document.hidden) return
      reading = true
      try {
        guard()
        const result = await listNativeCompletionRecovery(vaultId)
        guard()
        if (alive) { setEntries(result); setListError(null) }
      } catch (failure) {
        try { guard() } catch { return }
        if (alive) setListError(message(failure))
      } finally { reading = false }
    }
    void load()
    const timer = window.setInterval(() => void load(), 10000)
    window.addEventListener('focus', load)
    return () => { alive = false; window.clearInterval(timer); window.removeEventListener('focus', load); requests.current++ }
  }, [vaultId, userId, locked, authenticated, refresh])

  const inspect = async (entry: Entry, retained: RecoveryField[] = []) => {
    const request = ++sequence.current
    const session = workspaceSessionGuard()
    const guard = () => { session(); if (!alive.current) throw new Error('The recovery view changed.') }
    setSelected(entry); setReview(null); setFields([]); setLoading(true); setError(null)
    try {
      const result = await reviewNativeCompletionRecovery(vaultId, entry.operation_id)
      guard()
      const snapshot = comparison(result)
      if (sequence.current !== request) return
      setSelected(result.entry); setReview(result)
      setFields(compareRecovery(recoveryDraft(result.entry, userId ?? ''), snapshot).map(field => {
        const choice = retained.find(previous => previous.key === field.key)?.choice
        return field.editable && choice ? { ...field, choice } : field
      }))
    } catch (failure) {
      try { guard() } catch { return }
      if (sequence.current === request) setError(message(failure))
    } finally { if (sequence.current === request) setLoading(false) }
  }
  const mutate = async (useSaved: boolean) => {
    if (!review || submitting.current || !userId) return
    submitting.current = true; setBusy(true); setError(null)
    const session = workspaceSessionGuard()
    const guard = () => { session(); if (!alive.current) throw new Error('The recovery view changed.') }
    let entry = review.entry
    try {
      if (!useSaved) {
        if (!entry.prepared_body) {
          const snapshot = comparison(review)
          const merged = mergeRecovery(snapshot, fields)
          const changes = Object.fromEntries(snapshot.editable_fields.map(key => [key, merged[key]]))
          const body = JSON.stringify({ operation_id: crypto.randomUUID(), expected_revision: snapshot.revision,
            expected_reminders: Object.fromEntries(review.snapshot.reminders.filter(row => row.quest_id === entry.operation.completed.id && !row.is_deleted).map(row => [row.id, row.hlc_timestamp])),
            changes: { ...changes, status: 'done' } })
          const prepared = await prepareNativeCompletionRecovery(vaultId, entry, body)
          guard(); entry = { ...entry, prepared_body: prepared }; setSelected(entry)
        }
        if (!review.snapshot.acknowledgment) { await submitNativeCompletionRecovery(vaultId, entry.operation_id); guard() }
      }
      await finishNativeCompletionRecovery(vaultId, entry, useSaved)
      guard()
      setSelected(null); setReview(null); setFields([]); setDiscard(false); setRefresh(value => value + 1)
      setNotice(useSaved ? 'Saved version restored locally. The rejected completion was not sent.' : 'Reviewed completion saved and reconciled.')
      try { await onSaved(); guard() }
      catch (failure) { guard(); setError(`Recovery succeeded, but the workspace could not refresh: ${message(failure)}`) }
    } catch (failure) {
      try { guard() } catch { return }
      const failureMessage = message(failure)
      setDiscard(false)
      await inspect(entry, fields)
      guard(); setError(failureMessage)
    } finally { submitting.current = false; try { guard(); setBusy(false) } catch { /* Retired sessions publish nothing. */ } }
  }
  if (!isDesktop() || !userId || locked || !authenticated) return null
  const root = review?.snapshot.quests[0]
  const prepared = Boolean(review?.entry.prepared_body)
  const canComplete = Boolean(review && (prepared || (root && !root.is_deleted && root.status !== 'done' && !fields.some(field => field.editable && !field.choice))))
  const filtered = entries.filter(entry => entry.operation.completed.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  return <>
    {(entries.length > 0 || listError || notice) && <div className="research-error native-completion-notice" data-resolved={!listError && !entries.length} role="status">
      <span>{listError ?? (entries.length ? `${entries.length} quest completion(s) need sync review. Your local work is retained.` : 'Completion recovery finished. Your local state is up to date.')}</span>
      {entries.length > 0 && <Button size="sm" variant="ghost" onClick={() => { setOpen(true); setNotice(null) }}>Review completions</Button>}
      <button ref={trigger} type="button" aria-label="Refresh completion recovery" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={16} /></button>
    </div>}
    {open && <Dialog.Root open onOpenChange={value => { if (!value && !busy) { sequence.current++; setOpen(false) } }}><Dialog.Portal>
      <Dialog.Overlay className="research-overlay" />
      <Dialog.Content className="research-dialog recovery-dialog" onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }} onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <div className="recovery-heading"><div><Dialog.Title>Completion recovery</Dialog.Title><Dialog.Description>Compare the original, local, and saved versions before approving a new completion.</Dialog.Description></div><Dialog.Close asChild><button type="button" disabled={busy} aria-label="Close completion recovery"><X size={18} /></button></Dialog.Close></div>
        {error && <div className="research-error" role="alert">{error}</div>}
        {notice && <p role="status">{notice}</p>}
        <div className="research-search"><Search size={17} /><input ref={search} aria-label="Search completion recovery" placeholder="Search tasks" value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear completion search" onClick={() => { setQuery(''); search.current?.focus() }}><X size={16} /></button>}</div>
        <div className="recovery-layout"><div className="recovery-list" aria-label="Rejected completions">
          {filtered.map(entry => <button type="button" key={entry.operation_id} disabled={busy} aria-pressed={selected?.operation_id === entry.operation_id} onClick={() => void inspect(entry)}>
            <strong>{entry.operation.completed.title}</strong><time dateTime={entry.operation.completed.updated_at}>{new Date(entry.operation.completed.updated_at).toLocaleString()}</time><small>{entry.prepared_body ? 'Reviewed request retained' : 'Rejected completion'}</small>
          </button>)}
          {!filtered.length && <p>{entries.length ? 'No matching completions.' : 'No rejected completions.'}</p>}
        </div><section className="recovery-review" aria-label="Completion comparison" aria-busy={loading || busy}>
          {!selected ? <p>Select a completion to review.</p> : <>
            <div className="recovery-heading"><h2>{selected.operation.completed.title}</h2><button type="button" aria-label="Export completion" onClick={() => exportRecoveryDrafts([recoveryDraft(selected, userId)])}><Download size={18} /></button></div>
            {selected.failure && <p className="recovery-warning">Sync rejected this completion: {selected.failure}</p>}
            {!selected.baseline && <p className="recovery-warning">The original values were not recorded. Choose explicitly between differing fields.</p>}
            {loading ? <p role="status">Loading the saved task and reminders...</p> : !review ? <Button variant="ghost" onClick={() => void inspect(selected)}>Retry comparison</Button> : <>
              {root?.is_deleted ? <p>This task is in Trash. Recovery cannot restore it. Use the existing Trash workflow to restore it first.</p> : root?.status === 'done' && !prepared ? <p>The saved task is already completed. Use the saved version rather than creating another occurrence.</p> : null}
              {prepared && <p className="recovery-warning">Your reviewed request is retained. Retry those exact changes or finish their acknowledgment; do not create another request.</p>}
              <RecoveryComparison fields={fields} identity={selected.operation_id} busy={busy || prepared} onChoice={(key, choice) => setFields(items => items.map(field => field.key === key ? { ...field, choice } : field))} />
              <h3>Reminders</h3>
              <p>The current saved reminders are authoritative. Completion cancels them and carries notification offsets to the next occurrence.</p>
              <p>Original: {selected.original_reminders?.length ?? 'Not recorded'}. Saved: {review.snapshot.reminders.filter(row => row.quest_id === selected.operation.completed.id && !row.is_deleted).length}.</p>
              <ul>{review.snapshot.reminders.filter(row => row.quest_id === selected.operation.completed.id && !row.is_deleted).map(row => <li key={row.id}>{new Date(row.remind_at).toLocaleString()} · {row.reminder_type}</li>)}</ul>
              <div className="research-dialog-actions recovery-actions">
                <Button variant="ghost" disabled={busy || prepared} onClick={() => setDiscard(true)}>Use saved version</Button>
                <Button variant="ghost" disabled={busy} onClick={() => void inspect(selected, fields)}><RefreshCw size={16} />Refresh comparison</Button>
                <Button disabled={busy || !canComplete} onClick={() => void mutate(false)}>{busy ? 'Checking result...' : review.snapshot.acknowledgment ? 'Finish reconciliation' : prepared ? 'Retry reviewed completion' : 'Complete reviewed quest'}</Button>
              </div>
            </>}
          </>}
        </section></div>
        {discard && <ConfirmDialog workspace title="Use the saved quest version?" body={`Discard the rejected local completion of "${selected?.operation.completed.title}" and hide its unsaved next occurrence? No cloud quest is deleted or restored. Export this completion first to preserve its original intent.`} confirmLabel="Use saved version" isBusy={busy} onCancel={() => setDiscard(false)} onConfirm={() => void mutate(true)} />}
      </Dialog.Content>
    </Dialog.Portal></Dialog.Root>}
  </>
}
