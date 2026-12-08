import { useCallback, useEffect, useRef, useState } from 'react'
import { exportNativeCaptureDeviceWork, listNativeCaptureDeviceWork } from '../platform/nativeCaptureTriage'
import type { NativeCaptureDeviceDraftCursor, NativeCaptureDeviceDraftExport, NativeCaptureDeviceDraftReceipt } from '../platform/nativeCaptureTriage'
import { inspectNativeDeviceDraft } from '../platform/nativeCaptureDeviceInspection'
import type { DeviceDraftSection } from '../platform/nativeCaptureDeviceInspection'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { useAuthStore } from '../store/authStore'
import { formatSyncTime } from '../utils/syncTimestamp'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Download, Search, X } from './ui/icons'
import ReadOnlyText from './ui/ReadOnlyText'
import { exportRecoveryValue } from './recoveryExport'

type Position = { cursor: NativeCaptureDeviceDraftCursor | null; previous: (NativeCaptureDeviceDraftCursor | null)[] }
const first: Position = { cursor: null, previous: [] }
const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure)
const displayFields: Record<string, string> = { title: 'Title', description: 'Description', content: 'Content', body: 'Notes', status: 'Status',
  priority: 'Priority', due_date: 'Due', remind_at: 'Reminder', filename: 'Filename', notes: 'Notes' }

function DraftRecord({ row, label, index }: { row: Readonly<Record<string, unknown>>; label: string; index: number }) {
  const [open, setOpen] = useState(false), [complete, setComplete] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{typeof row.title === 'string' ? row.title || 'Untitled' : `${label} ${index + 1}`}{row.is_deleted === 1 || row.is_deleted === true ? ' · In Trash' : ''}</summary>
    {open && <>
      {Object.entries(displayFields).filter(([field]) => typeof row[field] === 'string' && row[field] !== '').map(([field, name]) => <div key={field}>
        <h5>{name}</h5><ReadOnlyText className="capture-filing-text" label={`${label} ${index + 1}: ${name}`} text={String(row[field])} />
      </div>)}
      <details onToggle={event => setComplete(event.currentTarget.open)}><summary>Complete retained fields</summary>
        {complete && <ReadOnlyText className="capture-filing-text" label={`${label} ${index + 1}: complete fields`} text={JSON.stringify(row, null, 2)} />}
      </details>
    </>}
  </details>
}

function DraftSection({ section, busy }: { section: DeviceDraftSection; busy: boolean }) {
  const [shown, setShown] = useState(50)
  return <section aria-label={`Retained ${section.label}`}><h4>{section.label} ({section.rows.length})</h4>
    {section.rows.slice(0, shown).map((row, index) => <DraftRecord key={`${typeof row.id === 'string' ? row.id : 'row'}-${index}`} row={row} label={section.label} index={index} />)}
    {shown < section.rows.length && <Button variant="ghost" disabled={busy} onClick={() => setShown(value => value + 50)}>Show more {section.label.toLowerCase()}</Button>}
  </section>
}

export default function NativeCaptureDeviceDrafts({ vaultId, onBusy }: { vaultId: string; onBusy: (busy: boolean) => void }) {
  const userId = useAuthStore(state => state.user?.id)
  const authenticated = useAuthStore(state => state.isAuthenticated), locked = useAuthStore(state => state.isLocked)
  const owner = useRef({ userId, vaultId }), session = useRef(workspaceSessionGuard())
  let active = Boolean(userId && owner.current.userId === userId && owner.current.vaultId === vaultId && authenticated && !locked)
  try { session.current() } catch { active = false }
  const [query, setQuery] = useState(''), [composing, setComposing] = useState(false)
  const [entries, setEntries] = useState<NativeCaptureDeviceDraftReceipt[]>([])
  const [position, setPosition] = useState<Position>(first), [next, setNext] = useState<NativeCaptureDeviceDraftCursor | null>(null)
  const [loadedSearch, setLoadedSearch] = useState(''), [loading, setLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null), [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<NativeCaptureDeviceDraftReceipt | null>(null)
  const [exported, setExported] = useState<NativeCaptureDeviceDraftExport | null>(null)
  const [sections, setSections] = useState<DeviceDraftSection[]>([])
  const [known, setKnown] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(false), sequence = useRef(0), action = useRef(false)
  const search = useRef<HTMLInputElement>(null), heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { alive.current = true; const requests = sequence; return () => { alive.current = false; requests.current++; onBusy(false) } }, [onBusy])
  const load = useCallback(async (term: string, target: Position) => {
    const request = ++sequence.current, guard = workspaceSessionGuard()
    const current = () => { try { guard(); return alive.current && request === sequence.current } catch { return false } }
    setLoading(true); setListError(null)
    try {
      const result = await listNativeCaptureDeviceWork(vaultId, { search: term, cursor: target.cursor })
      if (!current()) return
      if (result.entries.some(row => row.vault_id !== vaultId) || result.next_cursor && (result.next_cursor.vault_id !== vaultId || result.next_cursor.search !== term)) {
        throw new Error('Device drafts belong to another workspace or search.')
      }
      setEntries(result.entries); setNext(result.next_cursor); setPosition(target); setLoadedSearch(term)
    } catch (failure) { if (current()) setListError(message(failure)) }
    finally { if (current()) setLoading(false) }
  }, [vaultId])
  useEffect(() => {
    const requests = sequence; requests.current++
    if (!active || composing) return
    setLoading(true)
    const timer = window.setTimeout(() => { void load(query, first) }, query ? 300 : 0)
    return () => { window.clearTimeout(timer); requests.current++ }
  }, [query, composing, load, active])
  useEffect(() => { if (!active) { setSelected(null); setExported(null); setSections([]); setEntries([]); onBusy(false) } }, [active, onBusy])
  const inspect = async (record: NativeCaptureDeviceDraftReceipt, download = false) => {
    if (action.current || !userId || !active) return
    action.current = true; setBusy(true); onBusy(true); setError(null)
    if (!download) { setSelected(record); setExported(null); setSections([]) }
    const guard = workspaceSessionGuard()
    try {
      const value = await exportNativeCaptureDeviceWork(vaultId, record.draft_id)
      guard()
      if (!alive.current) return
      const inspection = inspectNativeDeviceDraft(value, record, userId, vaultId)
      if (download) exportRecoveryValue(value, `synapse-capture-device-draft-${record.draft_id}.json`)
      else { setExported(value); setSections(inspection.sections); setKnown(inspection.known) }
    } catch (failure) { try { guard(); if (alive.current) setError(message(failure)) } catch { /* Retired private response. */ } }
    finally {
      action.current = false
      try { guard(); if (alive.current) { setBusy(false); onBusy(false); if (!download) heading.current?.focus() } } catch { /* Retired owner. */ }
    }
  }
  const pagingUnavailable = loading || busy || composing || Boolean(listError) || query !== loadedSearch
  if (!active) return null
  return <>
    <div className="research-search"><Search size={17} aria-hidden="true" /><input ref={search} aria-label="Search device drafts" placeholder="Search draft title" maxLength={200} value={query} disabled={busy}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onChange={event => setQuery(event.target.value)} />
      {query && <IconButton icon={X} label="Clear device draft search" disabled={busy} onClick={() => { setQuery(''); setComposing(false); search.current?.focus() }} />}</div>
    <div className="recovery-layout">
      <section className="recovery-list" aria-label="Device drafts" aria-busy={loading}>
        <div className="native-restore-rows">
          {loading && <p role="status">Loading device drafts...</p>}
          {listError && <div className="research-error" role="alert">{listError}<Button variant="ghost" disabled={busy || loading} onClick={() => void load(query, position)}>Retry device draft list</Button></div>}
          {entries.map(row => <button type="button" key={row.draft_id} disabled={busy || loading || composing || Boolean(listError) || query !== loadedSearch}
            aria-pressed={selected?.draft_id === row.draft_id} onClick={() => void inspect(row)}><strong>{row.title.trim() || 'Untitled draft'}</strong>
            <time dateTime={row.saved_at}>{formatSyncTime(row.saved_at)}</time><small>{row.entity_type === 'page' ? 'Page' : 'Quest'} · {exported?.receipt.draft_id === row.draft_id && exported.receipt.envelope_hash === row.envelope_hash ? exported.receipt.state === 'read_only' ? 'Read-only' : 'Verified copy' : 'Not checked'}</small></button>)}
          {!loading && !listError && !entries.length && <p>{query ? 'No matching device drafts.' : 'No retained device drafts.'}</p>}
        </div>
        <nav className="recovery-actions" aria-label="Device draft pages"><Button variant="ghost" disabled={pagingUnavailable || !position.previous.length} onClick={() => void load(query, { cursor: position.previous.at(-1) ?? null, previous: position.previous.slice(0, -1) })}>Previous</Button>
          <Button variant="ghost" disabled={pagingUnavailable || !next} onClick={() => { if (next) void load(query, { cursor: next, previous: [...position.previous, position.cursor] }) }}>Next</Button></nav>
      </section>
      <section className="recovery-review" aria-label="Device draft inspection" aria-busy={busy}>
        {!selected ? <p>No draft selected.</p> : <>
          <h3 ref={heading} tabIndex={-1}>{selected.title.trim() || 'Untitled draft'}</h3>
          <p role="status">{busy ? 'Checking retained draft...' : exported ? !known || exported.receipt.state === 'read_only' ? 'Unfamiliar draft format. Read-only export available.' : 'Verified device copy. Not applied.' : 'Draft not verified.'}</p>
          {error && <p className="research-error" role="alert">{error}</p>}
          {!exported && <Button variant="ghost" disabled={busy} onClick={() => void inspect(selected)}>Retry draft inspection</Button>}
          {exported && <>
            <p>Saved {formatSyncTime(exported.receipt.saved_at)} · {exported.receipt.entity_type === 'page' ? 'Page' : 'Quest'}</p>
            {sections.map(section => <DraftSection key={`${exported.receipt.generation}-${section.key}`} section={section} busy={busy} />)}
            <div className="recovery-actions"><Button variant="ghost" disabled={busy} onClick={() => void inspect(selected, true)}><Download size={16} />Export device draft</Button></div>
          </>}
        </>}
      </section>
    </div>
  </>
}
