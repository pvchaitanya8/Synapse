import { useCallback, useEffect, useRef, useState } from 'react'
import { discardNativeCaptureRestore, inspectNativeCaptureRestore, listNativeCaptureRestores, readNativeCaptureRestore, reviewNativeCaptureCloudRestore } from '../platform/nativeCaptureRestore'
import type { NativeCaptureRestoreCursor, NativeCaptureRestoreRecovery, NativeCaptureRestoreSummary } from '../platform/nativeCaptureRestore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { useAuthStore } from '../store/authStore'
import { formatSyncTime } from '../utils/syncTimestamp'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Download, Search, X } from './ui/icons'
import ReadOnlyText from './ui/ReadOnlyText'
import ConfirmDialog from './ConfirmDialog'
import { exportRecoveryValue } from './recoveryExport'
import { inspectNativeCaptureRestoreCloudComparison, type NativeCaptureRestoreCloudComparison } from '../platform/nativeCaptureRestoreReview'
import NativeCaptureRestoreCloudPanel from './NativeCaptureRestoreCloudPanel'
import NativeRestoreResolutionPanel from './NativeRestoreResolutionPanel'
import { refreshNativeCaptureVault } from '../store/captureStore'

type Position = { cursor: NativeCaptureRestoreCursor | null; previous: (NativeCaptureRestoreCursor | null)[] }
const first: Position = { cursor: null, previous: [] }
const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure)
const states = { prepared: 'Not submitted', queued: 'Waiting for cloud acceptance', synced: 'Cloud queue acknowledged',
  needs_review: 'Review needed', read_only: 'Read-only', discarded: 'Discarded', resolved:'Cloud version adopted on this device' }

/** Inspection never submits a restore or projects a historical Capture over current data. */
export default function NativeCaptureRestores({ vaultId, onBusy, onCopies }: { vaultId: string; onBusy: (busy: boolean) => void; onCopies?:()=>void }) {
  const userId = useAuthStore(state => state.user?.id)
  const authenticated = useAuthStore(state => state.isAuthenticated), locked = useAuthStore(state => state.isLocked)
  const owner = useRef({ userId, vaultId }), session = useRef(workspaceSessionGuard())
  const retired = useRef(false)
  let active = Boolean(!retired.current && userId && owner.current.userId === userId && owner.current.vaultId === vaultId && authenticated && !locked)
  try { session.current() } catch { active = false }
  if (!active) retired.current = true
  const [query, setQuery] = useState(''), [composing, setComposing] = useState(false)
  const [entries, setEntries] = useState<NativeCaptureRestoreSummary[]>([])
  const [position, setPosition] = useState<Position>(first), [next, setNext] = useState<NativeCaptureRestoreCursor | null>(null)
  const [loadedSearch, setLoadedSearch] = useState(''), [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null), [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<NativeCaptureRestoreSummary | null>(null)
  const [inspected, setInspected] = useState<NativeCaptureRestoreRecovery | null>(null)
  const [busy, setBusy] = useState(false), [confirm, setConfirm] = useState(false)
  const [comparison,setComparison]=useState<NativeCaptureRestoreCloudComparison|null>(null)
  const compareTrigger=useRef<HTMLButtonElement>(null)
  const alive = useRef(false), sequence = useRef(0), action = useRef(false)
  const visibleScope = useRef(active)
  visibleScope.current = active
  const search = useRef<HTMLInputElement>(null), heading = useRef<HTMLHeadingElement>(null), discard = useRef<HTMLButtonElement>(null)
  const resolutionBusy=useCallback((value:boolean)=>{setBusy(value);onBusy(value)},[onBusy])
  const reviewRequired=useCallback(()=>{setComparison(null);compareTrigger.current?.focus()},[])
  const resolutionApplied=useCallback(async()=>{
    if(!selected||!userId)throw new Error('The original restore is no longer selected.')
    const guard=workspaceSessionGuard()
    guard();if(!alive.current||!visibleScope.current)throw new Error('The recovery view changed.')
    await refreshNativeCaptureVault(vaultId)
    guard();if(!alive.current||!visibleScope.current)throw new Error('The recovery view changed.')
    const value=await readNativeCaptureRestore(selected.reference)
    guard();if(!alive.current||!visibleScope.current)throw new Error('The recovery view changed.')
    const verified=inspectNativeCaptureRestore(value,selected.reference,userId)
    if(verified.capture_id!==selected.capture_id||verified.state!=='resolved')throw new Error('The applied resolution history cannot be verified.')
    setInspected(verified);setComparison(null)
    setEntries(rows=>rows.map(row=>row.reference.operation_id===selected.reference.operation_id?{...row,state:verified.state,reason:verified.reason}:row))
  },[selected,userId,vaultId])
  useEffect(() => { alive.current = true; const requests = sequence; return () => { alive.current = false; requests.current++; onBusy(false) } }, [onBusy])
  const load = useCallback(async (term: string, target: Position) => {
    const request = ++sequence.current, guard = workspaceSessionGuard()
    const current = () => { try { guard(); return alive.current && visibleScope.current && request === sequence.current } catch { return false } }
    setLoading(true); setListError(null)
    try {
      const result = await listNativeCaptureRestores(vaultId, { search: term, cursor: target.cursor })
      if (!current()) return
      if (result.user_id !== userId || result.vault_id !== vaultId || result.search !== term
        || result.entries.some(row => row.reference.vault_id !== vaultId || !/^[a-f0-9]{64}$/.test(row.reference.request_hash)
          || !Object.hasOwn(states, row.state) || !Number.isFinite(Date.parse(row.saved_at)))
        || result.next_cursor && (result.next_cursor.user_id !== userId || result.next_cursor.vault_id !== vaultId || result.next_cursor.search !== term)) {
        throw new Error('Restore records belong to another workspace or search, or could not be verified.')
      }
      setEntries(result.entries); setNext(result.next_cursor); setPosition(target); setLoadedSearch(term)
    } catch (failure) { if (current()) setListError(message(failure)) }
    finally { if (current()) setLoading(false) }
  }, [vaultId, userId])
  useEffect(() => {
    const requests = sequence; requests.current++
    if (!active || composing) return
    setLoading(true)
    const timer = window.setTimeout(() => { void load(query, first) }, query ? 300 : 0)
    return () => { window.clearTimeout(timer); requests.current++ }
  }, [query, composing, load, active])
  useEffect(() => { if (!active) { setSelected(null); setInspected(null); setEntries([]); setConfirm(false); setComparison(null); onBusy(false) } }, [active, onBusy])
  const inspect = async (record: NativeCaptureRestoreSummary, download = false) => {
    if (action.current || !userId || !active) return
    action.current = true; setBusy(true); onBusy(true); setError(null)
    if (!download) { setSelected(record); setInspected(null); setComparison(null) }
    const guard = workspaceSessionGuard()
    try {
      const value = await readNativeCaptureRestore(record.reference)
      guard()
      if (!alive.current || !visibleScope.current) return
      const verified = inspectNativeCaptureRestore(value, record.reference, userId)
      if (verified.capture_id !== record.capture_id) throw new Error('This restore belongs to another Capture.')
      if (download) exportRecoveryValue(verified, `synapse-capture-restore-${record.reference.operation_id}.json`)
      else {
        setInspected(verified)
        setEntries(rows => rows.map(row => row.reference.operation_id === record.reference.operation_id ? { ...row, state: verified.state, reason: verified.reason } : row))
      }
    } catch (failure) { try { guard(); if (alive.current && visibleScope.current) setError(message(failure)) } catch { /* Retired private response. */ } }
    finally {
      action.current = false
      try { guard(); if (alive.current && visibleScope.current) { setBusy(false); onBusy(false); if (!download) heading.current?.focus() } } catch { /* Retired owner. */ }
    }
  }
  const compareCloud=async()=>{
    if(action.current||!active||!userId||!inspected?.locally_committed||!inspected.request
      ||!['queued','synced','needs_review'].includes(inspected.state))return
    action.current=true;setBusy(true);onBusy(true);setError(null);setComparison(null)
    const guard=workspaceSessionGuard(),original=inspected
    try {
      const response=await reviewNativeCaptureCloudRestore(original.reference)
      guard();if(!alive.current||!visibleScope.current)return
      const verified=inspectNativeCaptureRestoreCloudComparison(response,original,original.reference,userId)
      setComparison(verified);setInspected(verified.local.entry)
    }catch(failure){try{guard();if(alive.current&&visibleScope.current){setError(message(failure));heading.current?.focus()}}catch{/* Retired private response. */}}
    finally{action.current=false;try{guard();if(alive.current&&visibleScope.current){setBusy(false);onBusy(false)}}catch{/* Retired owner. */}}
  }
  const discardPrepared = async () => {
    if (action.current || !active || !userId || inspected?.state !== 'prepared' || inspected.locally_committed) return
    action.current = true; setBusy(true); onBusy(true); setError(null)
    const guard = workspaceSessionGuard(), original = inspected
    try {
      const result = await discardNativeCaptureRestore(original.reference)
      guard()
      if (!alive.current || !visibleScope.current) return
      const verified = inspectNativeCaptureRestore(result, original.reference, userId)
      if (verified.capture_id !== original.capture_id || verified.request_json !== original.request_json || verified.state !== 'discarded') {
        throw new Error('Discard was not acknowledged. Refresh the original request before continuing.')
      }
      setInspected(verified); setConfirm(false)
      setEntries(rows => rows.map(row => row.reference.operation_id === verified.reference.operation_id ? { ...row, state: verified.state } : row))
    } catch (failure) { try { guard(); if (alive.current && visibleScope.current) setError(message(failure)) } catch { /* Retired private response. */ } }
    finally { action.current = false; try { guard(); if (alive.current && visibleScope.current) { setBusy(false); onBusy(false) } } catch { /* Retired owner. */ } }
  }
  const pagingUnavailable = loading || busy || composing || confirm || Boolean(listError) || query !== loadedSearch
  if (!active) return null
  return <>
    <div className="research-search"><Search size={17} aria-hidden="true" /><input ref={search} aria-label="Search Capture restores" placeholder="Search original Capture title" maxLength={200} value={query} disabled={busy || confirm}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onChange={event => setQuery(event.target.value)} />
      {query && <IconButton icon={X} label="Clear restore search" disabled={busy || confirm} onClick={() => { setQuery(''); setComposing(false); search.current?.focus() }} />}</div>
    <div className="recovery-layout">
      <section className="recovery-list" aria-label="Capture restore requests" aria-busy={loading}>
        <div className="native-restore-rows">
          {loading && <p role="status">Loading restore requests...</p>}
          {listError && <div className="research-error" role="alert">{listError}<Button variant="ghost" disabled={busy || loading} onClick={() => void load(query, first)}>Retry restore list</Button></div>}
          {entries.map(row => <button type="button" key={row.reference.operation_id} disabled={pagingUnavailable}
            aria-pressed={selected?.reference.operation_id === row.reference.operation_id} onClick={() => void inspect(row)}><strong>{row.title.trim() || 'Untitled Capture'}</strong>
            <time dateTime={row.saved_at}>{formatSyncTime(row.saved_at)}</time><small>Capture · {states[row.state]}</small></button>)}
          {!loading && !listError && !entries.length && <p>{query ? 'No matching restore requests.' : 'No retained Capture restores.'}</p>}
        </div>
        <nav className="recovery-actions" aria-label="Capture restore pages"><Button variant="ghost" disabled={pagingUnavailable || !position.previous.length} onClick={() => void load(query, { cursor: position.previous.at(-1) ?? null, previous: position.previous.slice(0, -1) })}>Previous</Button>
          <Button variant="ghost" disabled={pagingUnavailable || !next} onClick={() => { if (next) void load(query, { cursor: next, previous: [...position.previous, position.cursor] }) }}>Next</Button></nav>
      </section>
      <section className="recovery-review" aria-label="Capture restore inspection" aria-busy={busy}>
        {!selected ? <p>No restore request selected.</p> : <>
          <h3 ref={heading} tabIndex={-1}>{selected.title.trim() || 'Untitled Capture'}</h3>
          <p role="status">{busy ? 'Checking restore request...' : inspected ? states[inspected.state] : 'Restore request not verified.'}</p>
          {error && !confirm && <p className="research-error" role="alert">{error}</p>}
          <Button variant="ghost" disabled={busy || confirm} onClick={() => void inspect(selected)}>Refresh restore inspection</Button>
          {inspected && <>
            {inspected.reason && <p>{inspected.reason}</p>}
            {inspected.request ? <>
              <h4>Original notes</h4><ReadOnlyText className="capture-filing-text" label="Original Capture notes" text={inspected.request.baseline.body} />
              <p>Previous reminder: {inspected.request.baseline.reminder_at ? formatSyncTime(inspected.request.baseline.reminder_at) : 'None'}. Restoring leaves reminders off.</p>
              <p>Filing links and attachments stay unchanged.</p>
            </> : <p>Unfamiliar request format. Original bytes remain available for export.</p>}
            <details><summary>Complete retained request</summary><ReadOnlyText className="capture-filing-text" label="Complete restore request" text={inspected.request_json} /></details>
            <div className="recovery-actions"><Button variant="ghost" disabled={busy || confirm} onClick={() => void inspect(selected, true)}><Download size={16} />Export restore request</Button>
              {inspected.locally_committed&&inspected.request&&['queued','synced','needs_review'].includes(inspected.state)&&<Button ref={compareTrigger} variant="ghost" disabled={busy||confirm} onClick={()=>void compareCloud()}>Compare restore with cloud</Button>}
              {inspected.state === 'prepared' && !inspected.locally_committed && <Button ref={discard} variant="ghost" disabled={busy || confirm} onClick={() => { setError(null); setConfirm(true) }}>Discard unsubmitted restore</Button>}</div>
            {comparison&&<NativeCaptureRestoreCloudPanel comparison={comparison} busy={busy} onClose={()=>{setComparison(null);compareTrigger.current?.focus()}}/>}
            {userId&&inspected.request&&['needs_review','resolved'].includes(inspected.state)&&<NativeRestoreResolutionPanel key={selected.reference.operation_id}
              reference={selected.reference} userId={userId} comparison={comparison} busy={busy} onBusy={resolutionBusy}
              onApplied={resolutionApplied} onReviewRequired={reviewRequired} onCopies={onCopies}/>}
          </>}
        </>}
      </section>
    </div>
    {confirm && selected && <ConfirmDialog workspace title="Discard unsubmitted restore?" body={`Discard the restore request for "${selected.title.trim() || 'Untitled Capture'}"? The Capture stays unchanged. Its original request remains retained for export.`}
      confirmLabel="Discard restore request" isDanger isBusy={busy} error={error} returnFocus={discard.current}
      resolveReturnFocus={() => discard.current ?? heading.current} onCancel={() => { if (!busy) { setConfirm(false); setError(null) } }} onConfirm={() => void discardPrepared()} />}
  </>
}
