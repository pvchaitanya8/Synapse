import { useCallback, useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Download, Search, X } from './ui/icons'
import { Button } from './ui/Button'
import { InspectorFrame } from './ui/InspectorFrame'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { listNativePageRestoreRecovery, pendingNativePageRestoreDecision, readNativePageRestoreRecovery,
  type NativePageRestoreDecision, type NativePageRestoreRecovery, type NativePageRestoreRecoveryCursor,
  type NativePageRestoreRecoverySummary } from '../platform/nativePageRestoreRecovery'
import { exportRecoveryValue } from './recoveryExport'

type Props = { vaultId: string; vaultName: string; onClose: () => void; restoreFocus: () => void }
type Position = { cursor: NativePageRestoreRecoveryCursor | null; previous: (NativePageRestoreRecoveryCursor | null)[] }
const first: Position = { cursor: null, previous: [] }
const states: Record<NativePageRestoreRecovery['state'], string> = {
  queued: 'Queued for sync', synced: 'Sync queue acknowledged', needs_review: 'Review required',
  read_only: 'Read-only', acknowledged: 'Acknowledged', discarded: 'Original discarded', renewed: 'Original replaced',
}

/** Read/export only until native mutation confirmation and account cleanup are accepted. */
export default function NativePageRestoreRecoveryDialog({ vaultId, vaultName, onClose, restoreFocus }: Props) {
  const userId = useAuthStore(state => state.user?.id)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const locked = useAuthStore(state => state.isLocked)
  const owner = useRef(userId)
  const focusGuard = useRef(workspaceSessionGuard())
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  const [entries, setEntries] = useState<NativePageRestoreRecoverySummary[]>([])
  const [next, setNext] = useState<NativePageRestoreRecoveryCursor | null>(null)
  const [position, setPosition] = useState<Position>(first)
  const [loadedSearch, setLoadedSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [selected, setSelected] = useState<NativePageRestoreRecoverySummary | null>(null)
  const [entry, setEntry] = useState<NativePageRestoreRecovery | null>(null)
  const [decision, setDecision] = useState<NativePageRestoreDecision | null>(null)
  const [reading, setReading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const mounted = useRef(false)
  const listSequence = useRef(0)
  const detailSequence = useRef(0)
  const exportBusy = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const attempt = useRef({ query: '', position: first })
  let sessionActive = true
  try { focusGuard.current() } catch { sessionActive = false }
  const active = Boolean(sessionActive && userId && userId === owner.current && authenticated && !locked)
  const owns = (sequence: number, ref: { current: number }, guard: () => void) => {
    try { guard(); return mounted.current && sequence === ref.current } catch { return false }
  }
  useEffect(() => {
    const listRequests = listSequence, detailRequests = detailSequence
    mounted.current = true
    return () => { mounted.current = false; listRequests.current++; detailRequests.current++ }
  }, [])
  useEffect(() => { if (!active) onClose() }, [active, onClose])
  useEffect(() => {
    detailSequence.current++; setSelected(null); setEntry(null); setDecision(null); setDetailError(null); setReading(false)
  }, [vaultId])
  const load = useCallback(async (search: string, target: Position) => {
    const sequence = ++listSequence.current
    const guard = workspaceSessionGuard()
    attempt.current = { query: search, position: target }
    setLoading(true); setListError(null)
    try {
      guard()
      const result = await listNativePageRestoreRecovery(vaultId, { search, cursor: target.cursor })
      if (!owns(sequence, listSequence, guard)) return
      setEntries(result.entries); setNext(result.next_cursor); setPosition(target); setLoadedSearch(search)
    } catch (failure) {
      if (owns(sequence, listSequence, guard)) setListError(failure instanceof Error ? failure.message : 'Could not read retained restores. Retry the list.')
    } finally { if (owns(sequence, listSequence, guard)) setLoading(false) }
  }, [vaultId])
  useEffect(() => {
    const requests = listSequence
    requests.current++
    if (!active || composing) return
    setLoading(true)
    const timer = window.setTimeout(() => { void load(query, first) }, query ? 300 : 0)
    return () => { window.clearTimeout(timer); requests.current++ }
  }, [active, query, composing, load])
  const inspect = async (summary: NativePageRestoreRecoverySummary) => {
    if (exportBusy.current) return
    const sequence = ++detailSequence.current
    const guard = workspaceSessionGuard()
    setSelected(summary); setEntry(null); setDecision(null); setReading(true); setDetailError(null)
    try {
      const original = await readNativePageRestoreRecovery(vaultId, summary.operation_id)
      if (!owns(sequence, detailSequence, guard)) return
      setEntry(original)
      const pending = await pendingNativePageRestoreDecision(vaultId, summary.operation_id)
      if (owns(sequence, detailSequence, guard)) setDecision(pending)
    } catch (failure) {
      if (owns(sequence, detailSequence, guard)) setDetailError(failure instanceof Error ? failure.message : 'Could not inspect this restore. Its retained data has not changed.')
    } finally { if (owns(sequence, detailSequence, guard)) setReading(false) }
  }
  const exportSelected = async () => {
    if (!selected || exportBusy.current || reading) return
    const sequence = detailSequence.current
    const guard = workspaceSessionGuard()
    exportBusy.current = true; setExporting(true); setDetailError(null)
    try {
      const original = await readNativePageRestoreRecovery(vaultId, selected.operation_id)
      if (!owns(sequence, detailSequence, guard)) return
      const pending = await pendingNativePageRestoreDecision(vaultId, selected.operation_id)
      if (!owns(sequence, detailSequence, guard)) return
      exportRecoveryValue({ schema_version: 1, original, pending_decision: pending }, `synapse-restore-${original.operation_id}.json`)
    } catch (failure) {
      if (owns(sequence, detailSequence, guard)) setDetailError(failure instanceof Error ? failure.message : 'Could not export this restore. Retry export.')
    } finally { exportBusy.current = false; if (owns(sequence, detailSequence, guard)) setExporting(false) }
  }
  if (!active) return null
  const visible = entries.filter(row => row.vault_id === vaultId)
  const current = selected?.vault_id === vaultId ? selected : null
  const pagingUnavailable = loading || exporting || composing || Boolean(listError) || query !== loadedSearch
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}><Dialog.Portal>
    <Dialog.Overlay className="research-overlay" />
    <Dialog.Content className="page-version-dialog recovery-dialog native-restore-dialog" onCloseAutoFocus={event => { event.preventDefault(); try { focusGuard.current(); restoreFocus() } catch { /* Retired private focus must not be restored. */ } }}>
      <InspectorFrame className="page-version-frame" bodyClassName="native-restore-body" heading={<><div><Dialog.Title>Retained Page restores</Dialog.Title><Dialog.Description>{vaultName}</Dialog.Description></div><Dialog.Close asChild><button type="button" className="page-icon-button" aria-label="Close retained restores"><X size={18} /></button></Dialog.Close></>}>
      <div className="research-search"><Search size={17} /><input ref={searchInput} aria-label="Search retained restores" placeholder="Search current Page title or ID" maxLength={200} value={query}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onChange={event => setQuery(event.target.value)} />
        {query && <button type="button" aria-label="Clear retained restore search" onClick={() => { setQuery(''); setComposing(false); searchInput.current?.focus() }}><X size={16} /></button>}</div>
      <div className="recovery-layout">
        <section className="recovery-list" aria-label="Retained restores" aria-busy={loading}>
          <div className="native-restore-rows">
          {loading && <p role="status">Loading retained restores...</p>}
          {listError && <div role="alert" className="research-error">{listError} {visible.length > 0 && 'Previously loaded records are shown.'}<Button variant="ghost" onClick={() => void load(attempt.current.query, attempt.current.position)}>Retry restore list</Button></div>}
          {visible.map(row => <button type="button" key={row.operation_id} disabled={exporting} aria-pressed={current?.operation_id === row.operation_id} onClick={() => void inspect(row)}>
            <strong>{row.display_title ?? 'Page title unavailable'}{row.title_truncated ? '...' : ''}</strong><time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time><small>Inspection required</small>
          </button>)}
          {!loading && !listError && !visible.length && <p>{query ? 'No matching retained restores.' : 'No retained Page restores.'}</p>}
          </div>
          <nav className="recovery-actions" aria-label="Retained restore pages"><Button variant="ghost" disabled={pagingUnavailable || !position.previous.length} onClick={() => void load(query, { cursor: position.previous.at(-1) ?? null, previous: position.previous.slice(0, -1) })}>Previous</Button>
            <Button variant="ghost" disabled={pagingUnavailable || !next} onClick={() => { if (next) void load(query, { cursor: next, previous: [...position.previous, position.cursor] }) }}>Next</Button></nav>
        </section>
        <section className="recovery-review" aria-label="Retained restore inspection" aria-busy={reading || exporting}>
          {!current && <p>Select a retained restore to inspect it.</p>}
          {reading && <p role="status">Inspecting retained restore...</p>}
          {detailError && <div role="alert" className="research-error">{detailError}{current && <Button variant="ghost" disabled={reading || exporting} onClick={() => void inspect(current)}>Retry inspection</Button>}</div>}
          {current && entry && <><h3>{entry.title ?? 'Retained Page restore'}</h3><p>{states[entry.state] ?? 'Unfamiliar state'}</p>
            {entry.reason && <p>{entry.reason}</p>}{entry.resolution_blocker && <p>{entry.resolution_blocker}</p>}
            {decision && <p>Retained decision: {decision.state === 'pending' ? 'awaiting explicit submission' : decision.state}. {decision.blocker}</p>}
            <p>Recovery actions are not yet available in this desktop build. Your retained request is unchanged.</p>
            <div className="recovery-actions"><Button variant="ghost" disabled={reading || exporting} onClick={() => void exportSelected()}><Download size={16} />{exporting ? 'Exporting...' : 'Export retained restore'}</Button></div>
            <details><summary>Operation details</summary><p>Original operation: {entry.operation_id}</p><p>Page: {entry.page_id}</p></details>
          </>}
        </section>
      </div>
      </InspectorFrame>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
