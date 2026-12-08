import { useCallback, useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { listNativeCaptureFilings, exportNativeCaptureFiling, type NativeCaptureFilingSummary } from '../platform/nativeCaptureTriage'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import type { CaptureItem } from '../types/workspace'
import NativeCaptureFilingReview from './NativeCaptureFilingReview'
import { InspectorFrame } from './ui/InspectorFrame'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Download, Search, X } from './ui/icons'
import { exportRecoveryValue } from './recoveryExport'
import { formatSyncTime } from '../utils/syncTimestamp'
import Select from './ui/Select'
import NativeCaptureDeviceDrafts from './NativeCaptureDeviceDrafts'
import NativeCaptureRestores from './NativeCaptureRestores'
import NativeRestoreDeviceCopies from './NativeRestoreDeviceCopies'
import { useOverlayIsolation } from './ui/overlayIsolation'

type Position = { cursor: string | null; previous: (string | null)[] }
const first: Position = { cursor: null, previous: [] }
const noBarrier = () => undefined
const states = { prepared: 'Not submitted', queued: 'Waiting for cloud acceptance', synced: 'Cloud queue acknowledged',
  needs_review: 'Review needed', read_only: 'Read-only', discarded: 'Discarded' }
const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure)

/** The retained journal is independent of the active Capture list, including deleted sources. */
export default function NativeCaptureRecoveryDialog({ vaultId, vaultName, onClose, restoreFocus, onResolved, initialMode = 'filings' }: {
  vaultId: string; vaultName: string; onClose: () => void; restoreFocus: () => void; onResolved: (capture: CaptureItem) => void
  initialMode?: 'filings' | 'drafts' | 'restores' | 'restore-copies'
}) {
  const userId = useAuthStore(state => state.user?.id)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const locked = useAuthStore(state => state.isLocked)
  const owner = useRef({ userId, vaultId }), session = useRef(workspaceSessionGuard())
  const [query,setQuery] = useState(''), [composing,setComposing] = useState(false)
  const [entries,setEntries] = useState<NativeCaptureFilingSummary[]>([])
  const [selected,setSelected] = useState<NativeCaptureFilingSummary | null>(null)
  const [position,setPosition] = useState<Position>(first), [next,setNext] = useState<string | null>(null)
  const [loadedSearch,setLoadedSearch] = useState(''), [loading,setLoading] = useState(true)
  const [listError,setListError] = useState<string | null>(null), [exportError,setExportError] = useState<string | null>(null)
  const [busy,setBusy] = useState(false), [refresh,setRefresh] = useState(0)
  const { attach,attachBackdrop } = useOverlayIsolation(() => { if (!busy) onClose() })
  const [mode,setMode] = useState<'filings' | 'drafts' | 'restores' | 'restore-copies'>(initialMode)
  const showCopies=useCallback(()=>setMode('restore-copies'),[])
  const alive = useRef(false), sequence = useRef(0), exportBusy = useRef(false)
  const search = useRef<HTMLInputElement>(null)
  const retired = useRef(false)
  let active = Boolean(!retired.current && userId && userId === owner.current.userId && vaultId === owner.current.vaultId && authenticated && !locked)
  try { session.current() } catch { active = false }
  if (!active) retired.current = true
  const visibleScope = useRef(active)
  visibleScope.current = active
  useEffect(() => { alive.current = true; const requests=sequence; return () => { alive.current=false; requests.current++ } }, [])
  useEffect(() => { if (!active) onClose() }, [active,onClose])
  const load = useCallback(async (term: string, target: Position) => {
    const request=++sequence.current, guard=workspaceSessionGuard()
    const current=() => { try { guard(); return alive.current && visibleScope.current && request===sequence.current } catch { return false } }
    setLoading(true); setListError(null)
    try {
      guard()
      const result=await listNativeCaptureFilings(vaultId,{search:term,cursor:target.cursor})
      if (!current()) return
      if (result.entries.some(row => row.vault_id!==vaultId)) throw new Error('Retained filings belong to another workspace.')
      setEntries(result.entries); setNext(result.next_cursor); setPosition(target); setLoadedSearch(term)
    } catch (failure) { if (current()) setListError(message(failure)) }
    finally { if (current()) setLoading(false) }
  }, [vaultId])
  useEffect(() => {
    const requests=sequence; requests.current++
    if (!active || composing || mode !== 'filings') return
    setLoading(true)
    const timer=window.setTimeout(() => { void load(query,first) },query ? 300 : 0)
    return () => { window.clearTimeout(timer); requests.current++ }
  }, [active,composing,query,load,refresh,mode])
  const exportOpaque = async () => {
    if (!selected || exportBusy.current || busy) return
    const original=selected, guard=workspaceSessionGuard()
    exportBusy.current=true; setBusy(true); setExportError(null)
    try {
      const result=await exportNativeCaptureFiling(vaultId,original.operation_id)
      guard()
      if (!alive.current || !visibleScope.current) return
      if (result.vault_id!==vaultId || result.capture_id!==original.capture_id || result.operation_id!==original.operation_id) {
        throw new Error('This export does not belong to the selected filing.')
      }
      exportRecoveryValue(result,`synapse-capture-filing-${original.operation_id}.json`)
    } catch (failure) { try { guard(); if (alive.current) setExportError(message(failure)) } catch { /* Retired account. */ } }
    finally { exportBusy.current=false; try { guard(); if (alive.current) setBusy(false) } catch { /* Retired account. */ } }
  }
  if (!active) return null
  const pagingUnavailable=loading || busy || composing || Boolean(listError) || query!==loadedSearch
  const title = mode === 'restore-copies' ? 'Preserved Capture copies' : mode === 'restores' ? 'Retained Capture restores' : 'Retained Capture filings'
  return <Dialog.Root open onOpenChange={value => { if (!value && !busy) onClose() }}><Dialog.Portal>
    <Dialog.Overlay ref={attachBackdrop} className="research-overlay" onPointerDown={event => {
      if (event.target === event.currentTarget && event.button === 0 && !event.ctrlKey) { event.preventDefault(); event.stopPropagation(); if (!busy) onClose() }
    }} />
    <Dialog.Content ref={attach} className="page-version-dialog recovery-dialog native-restore-dialog" onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }}
      onCloseAutoFocus={event => { event.preventDefault(); try { session.current(); restoreFocus() } catch { /* No private focus after retirement. */ } }}>
      <InspectorFrame className="page-version-frame" bodyClassName="native-restore-body" heading={<><div><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{vaultName}. Review kept requests; opening this list does not submit them.</Dialog.Description></div><Dialog.Close asChild><IconButton icon={X} label={`Close ${title.charAt(0).toLowerCase()}${title.slice(1)}`} disabled={busy} /></Dialog.Close></>}>
        <Select value={mode} onValueChange={setMode} ariaLabel="Recovery records" layer="dialog" disabled={busy} busy={busy}
          options={[{ value: 'filings', label: 'Filing requests' }, { value: 'drafts', label: 'Device drafts' }, { value: 'restores', label: 'Capture restores' }, {value:'restore-copies',label:'Preserved Capture copies'}]} />
        {mode === 'restore-copies' ? <NativeRestoreDeviceCopies key={vaultId} vaultId={vaultId} onBusy={setBusy}/> : mode === 'drafts' ? <NativeCaptureDeviceDrafts key={vaultId} vaultId={vaultId} onBusy={setBusy} /> : mode === 'restores' ? <NativeCaptureRestores key={vaultId} vaultId={vaultId} onBusy={setBusy} onCopies={showCopies}/> : <>
        <div className="research-search"><Search size={17} aria-hidden="true" /><input ref={search} aria-label="Search retained Capture filings" placeholder="Search original Capture title" maxLength={200} value={query} disabled={busy}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onChange={event => setQuery(event.target.value)} />
          {query && <IconButton icon={X} label="Clear retained Capture search" disabled={busy} onClick={() => { setQuery(''); setComposing(false); search.current?.focus() }} />}</div>
        <div className="recovery-layout">
          <section className="recovery-list" aria-label="Retained Capture filings" aria-busy={loading}>
            <div className="native-restore-rows">
              {loading && <p role="status">Loading retained filings...</p>}
              {listError && <div className="research-error" role="alert">{listError}{entries.length>0 && ' Previously loaded filings are shown.'}<Button variant="ghost" disabled={busy || loading} onClick={() => void load(query,position)}>Retry filing list</Button></div>}
              {entries.map(row => <button type="button" key={row.operation_id} disabled={busy || loading || query!==loadedSearch} aria-pressed={selected?.operation_id===row.operation_id}
                onClick={() => { setSelected(row); setExportError(null) }}><strong>{row.title.trim() || 'Untitled Capture'}</strong><time dateTime={row.saved_at}>{formatSyncTime(row.saved_at)}</time><small>{states[row.state] ?? 'Read-only'}</small></button>)}
              {!loading && !listError && !entries.length && <p>{query ? 'No matching retained filings.' : 'No retained Capture filings.'}</p>}
            </div>
            <nav className="recovery-actions" aria-label="Retained Capture filing pages"><Button variant="ghost" disabled={pagingUnavailable || !position.previous.length} onClick={() => void load(query,{cursor:position.previous.at(-1) ?? null,previous:position.previous.slice(0,-1)})}>Previous</Button>
              <Button variant="ghost" disabled={pagingUnavailable || !next} onClick={() => { if (next) void load(query,{cursor:next,previous:[...position.previous,position.cursor]}) }}>Next</Button></nav>
          </section>
          <section className="recovery-review" aria-label="Retained Capture filing inspection" aria-busy={busy}>
            {!selected ? <p>Select a filing to inspect its original request.</p> : <><h3>{selected.title.trim() || 'Untitled Capture'}</h3>
              {selected.inspectable ? <NativeCaptureFilingReview workspace key={selected.operation_id} vaultId={vaultId} captureId={selected.capture_id} operationId={selected.operation_id} refresh={refresh}
                onBlocked={noBarrier} onBusy={setBusy} onResolved={onResolved} onDiscarded={() => { setSelected(null); setRefresh(value => value+1) }} /> : <>
                <p>{selected.reason ?? 'This envelope cannot be interpreted by this version. No automatic changes are allowed.'}</p>
                <p>The retained journal stays unchanged. Missing or deleted sources are never recreated here.</p>
              </>}
              {exportError && <p className="research-error" role="alert">{exportError}</p>}
              {selected.exportable && <div className="recovery-actions"><Button variant="ghost" disabled={busy} onClick={() => void exportOpaque()}><Download size={16} />Export retained bytes</Button></div>}
            </>}
          </section>
        </div>
        </>}
      </InspectorFrame>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
