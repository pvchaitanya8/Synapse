import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Archive, ArrowUpRight, Database, Download, FileText, Plus, RotateCcw, Search, Settings, Table2, X } from '../components/ui/icons'
import CloudExportDialog, { type ExportChoice } from '../components/CloudExportDialog'
import DatabankSchemaForm from '../components/DatabankSchemaForm'
import DatabankComputedValue from '../components/DatabankComputedValue'
import DatabankViewForm from '../components/DatabankViewForm'
import { DatabankBoard, DatabankCalendar } from '../components/DatabankViewProjection'
import { RecordPropertyForm } from '../components/DatabankRecordForm'
import { calendarRange, groupDatabankRecords, recordReading, type CalendarMonth } from '../utils/databankProperties'
import {
  listCollections, listRelationOptions, loadCollectionSnapshot, loadCollection, listSavedViews, loadSavedView, loadFilingPreview,
  pendingDatabankChanges, stageDatabankChange,
  submitDatabankChange, type Collection, type CollectionRecord, type PropertyDefinition, type FilingPreview, type SavedCollectionView,
} from '../platform/databank'
import { browserDraftLease, browserSessionGuard } from '../platform/browserSession'
import { removeDraft, watchDraftChanges, type RecoveryDraft } from '../platform/drafts'
import { useWorkspaceStore } from '../store/workspaceStore'
import '../styles/databank.css'

type Command =
  | { type: 'create' | 'rename' | 'schema' | 'new-record' | 'archive' | 'new-view' | 'edit-view' | 'file' }
  | { type: 'record'; row: CollectionRecord }

type MutationArgs = Parameters<typeof stageDatabankChange>
type ScreenProps = {
  vaultId: string
  collectionId?: string
  viewId?: string
  captureId?: string
  archived: boolean
  onSetArchived: (archived: boolean) => void
  onFinishFiling: () => void
  onOpenCapture: (id: string) => void
  vaultName: string
  isVaultOwner: boolean
  onSelect: (id?: string) => void
  onSelectView: (id?: string) => void
  onOpenCanvas: (id: string, canNavigate: () => boolean) => Promise<void>
  onOpenPage: (id: string, canNavigate: () => boolean) => Promise<void>
}

function errorMessage(failure: unknown) {
  return failure instanceof Error ? failure.message : 'Databank could not complete the request.'
}

export default function DatabankScreen(props: ScreenProps) {
  // Keep route-owned reads, forms and dialogs local to the active Vault.
  return <DatabankVault key={JSON.stringify([props.vaultId, props.collectionId, props.viewId, props.captureId, props.archived])} {...props} />
}

function DatabankVault({ vaultId, collectionId, viewId, captureId, archived, onSetArchived, vaultName, isVaultOwner, onSelect, onSelectView, onOpenPage, onOpenCanvas, onFinishFiling, onOpenCapture }: ScreenProps) {
  const filterLabel = useId()
  const [collections, setCollections] = useState<Collection[]>([])
  const [collection, setCollection] = useState<Collection | null>(null)
  const [records, setRecords] = useState<CollectionRecord[]>([])
  const [views, setViews] = useState<SavedCollectionView[]>([])
  const [viewsMore, setViewsMore] = useState(false)
  const [activeView, setActiveView] = useState<SavedCollectionView | null>(null)
  const [viewError, setViewError] = useState('')
  const [month, setMonth] = useState<CalendarMonth>(() => {
    const today = new Date()
    return { year: today.getFullYear(), month: today.getMonth() }
  })
  const [pending, setPending] = useState<RecoveryDraft[]>([])
  const [pendingReady, setPendingReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [recordsLoading, setRecordsLoading] = useState(Boolean(collectionId))
  const [recordsMore, setRecordsMore] = useState(false)
  const [recordCursor, setRecordCursor] = useState<{ id?: string; token: string | null }>({ token: null })
  const [collectionsMore, setCollectionsMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [recordError, setRecordError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [exportDialog, setExportDialog] = useState<{ trigger: HTMLElement; initial?: ExportChoice } | null>(null)
  const pages = useWorkspaceStore(state => state.pages)
  const canvases = useWorkspaceStore(state => state.canvases)
  const exportChoices = useMemo(() => {
    if (!exportDialog) return []
    const choices: ExportChoice[] = [
      ...collections.filter(item => !item.is_deleted).map(item => ({ kind: 'collection' as const, id: item.id, title: item.name })),
      ...pages.filter(item => item.vault_id === vaultId && !item.is_deleted)
        .map(item => ({ kind: 'page' as const, id: item.id, title: item.title || 'Untitled Page' })),
      ...canvases.filter(item => item.vault_id === vaultId && !item.is_deleted)
        .map(item => ({ kind: 'canvas' as const, id: item.id, title: item.title || 'Untitled Canvas' })),
    ]
    const initial = exportDialog.initial
    if (initial && !choices.some(item => item.kind === initial.kind && item.id === initial.id)) choices.unshift(initial)
    return choices
  }, [exportDialog, collections, pages, canvases, vaultId])
  const [command, setCommand] = useState<Command | null>(null)
  const [commandCollection, setCommandCollection] = useState<Collection | null>(null)
  const [commandView, setCommandView] = useState<SavedCollectionView | null>(null)
  const [filing, setFiling] = useState<FilingPreview | null>(null)
  const [filingError, setFilingError] = useState('')
  const [commandFiling, setCommandFiling] = useState<FilingPreview | null>(null)
  const [stamp, refresh] = useState(0)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'asc' | 'desc'>('asc')
  const alive = useRef(false)
  const mutationBusy = useRef(false)
  const beforeDialogClose = useRef<(() => Promise<void>) | null>(null)
  const closingDialog = useRef(false)
  const collectionRoute = useRef(collectionId)
  const pageOpen = useRef(0)
  const collectionPage = useRef<AbortController | null>(null)
  const recordPage = useRef<AbortController | null>(null)
  const viewPage = useRef<AbortController | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const fallback = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      collectionPage.current?.abort()
      recordPage.current?.abort()
      viewPage.current?.abort()
    }
  }, [])
  useEffect(() => { collectionRoute.current = collectionId }, [collectionId])

  useEffect(() => {
    const controller = new AbortController()
    const current = () => !controller.signal.aborted
    void listCollections(vaultId, archived, { signal: controller.signal }).then(result => {
      if (!current()) return
      setCollections(result)
      setCollectionsMore(result.length === 50)
      setLoadError('')
    }).catch(failure => { if (current()) setLoadError(errorMessage(failure)) }).finally(() => {
      if (current()) setLoading(false)
    })
    return () => controller.abort()
  }, [archived, stamp, vaultId])

  useEffect(() => {
    const lease = browserDraftLease()
    let generation = 0
    const refreshDrafts = () => {
      const owner = ++generation
      void pendingDatabankChanges(vaultId).then(result => {
        if (owner === generation && alive.current && lease?.isCurrent()) {
          setPending(result)
          setPendingReady(true)
        }
      }).catch(failure => {
        if (owner === generation && alive.current) setActionError(errorMessage(failure))
      })
    }
    refreshDrafts()
    const stop = lease ? watchDraftChanges(lease.userId, refreshDrafts) : undefined
    return () => { generation++; stop?.() }
  }, [stamp, vaultId])

  useEffect(() => {
    if (!collectionId || archived) return
    const controller = new AbortController()
    void listSavedViews(vaultId, collectionId, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return
      setViews(result)
      setViewsMore(result.length === 30)
      setViewError('')
    }).catch(failure => { if (!controller.signal.aborted) setViewError(errorMessage(failure)) })
    return () => controller.abort()
  }, [archived, collectionId, stamp, vaultId])

  useEffect(() => {
    if (!collectionId || archived) return
    const controller = new AbortController()
    const signal = controller.signal
    void (async () => {
      try {
        const view = viewId ? await loadSavedView(vaultId, collectionId, viewId, signal) : null
        if (signal.aborted) return
        setActiveView(view)
        if (view?.needs_review) {
          const metadata = await loadCollection(vaultId, collectionId, signal)
          if (signal.aborted) return
          setCollection(metadata)
          setRecords([])
          setRecordsMore(false)
          setRecordError('The schema changed. Review and save this view before showing its records.')
          return
        }
        const { collection: next, records: rows, active_view: opened, after_cursor: cursor } = await loadCollectionSnapshot(
          vaultId, collectionId, { signal, view: view ?? undefined, ...(view?.config.layout === 'calendar' ? calendarRange(month) : {}) },
        )
        if (signal.aborted) return
        setCollection(next)
        setActiveView(opened)
        setRecords(rows)
        setRecordCursor({ id: rows.at(-1)?.id, token: cursor })
        setRecordsMore(rows.length === 50)
        setRecordError('')
      } catch (failure) {
        if (!signal.aborted) setRecordError(errorMessage(failure))
      } finally {
        if (!signal.aborted) setRecordsLoading(false)
      }
    })()
    return () => controller.abort()
  }, [archived, collectionId, month, stamp, vaultId, viewId])

  useEffect(() => {
    if (!captureId) return
    const controller = new AbortController()
    void loadFilingPreview(vaultId, captureId, controller.signal).then(result => {
      if (!controller.signal.aborted) { setFiling(result); setFilingError('') }
    }).catch(failure => { if (!controller.signal.aborted) setFilingError(errorMessage(failure)) })
    return () => controller.abort()
  }, [captureId, stamp, vaultId])

  const currentCollection = collection?.id === collectionId ? collection : null
  const visibleRecords = useMemo(() => {
    if (collection?.id !== collectionId) return []
    const text = query.trim().toLocaleLowerCase()
    const matching = records.filter(row => !text || row.title.toLocaleLowerCase().includes(text))
    return viewId ? matching : matching.sort((left, right) =>
      sort === 'asc' ? left.title.localeCompare(right.title) : right.title.localeCompare(left.title))
  }, [collection?.id, collectionId, query, records, sort, viewId])

  function select(id?: string) {
    if (collectionId === id) return
    collectionRoute.current = id
    pageOpen.current++
    recordPage.current?.abort()
    setCommand(null)
    setQuery('')
    setRecordError('')
    setRecordsLoading(Boolean(id))
    setCollection(null)
    setRecords([])
    onSelect(id)
  }

  function show(next: Command, element: HTMLElement) {
    trigger.current = element
    setCommandCollection(currentCollection)
    setCommandView(activeView)
    setCommandFiling(filing)
    setActionError('')
    setCommand(next)
  }

  function reload() {
    collectionPage.current?.abort()
    recordPage.current?.abort()
    viewPage.current?.abort()
    setLoading(true)
    setRecordsLoading(Boolean(collectionRoute.current))
    refresh(value => value + 1)
  }

  async function mutate(create: () => Promise<RecoveryDraft>, then?: (id: string) => void) {
    if (mutationBusy.current) return
    mutationBusy.current = true
    const route = collectionRoute.current
    const guard = browserSessionGuard()
    const current = () => { try { guard(); return alive.current } catch { return false } }
    setActionError('')
    setNotice('')
    setBusy(true)
    let staged: RecoveryDraft | null = null
    try {
      staged = await create()
      const result = await submitDatabankChange(staged)
      if (!current()) return
      setNotice(result.cleanupWarning ?? 'Changes saved.')
      if (collectionRoute.current === route) {
        setCommand(null)
        then?.(result.saved.id)
      }
    } catch (failure) {
      if (!current()) return
      setActionError(errorMessage(failure))
      if (!staged) return
    } finally {
      mutationBusy.current = false
      if (current()) {
        setBusy(false)
        if (staged) reload()
      }
    }
  }

  function write(...args: MutationArgs) {
    return () => stageDatabankChange(...args)
  }

  async function closeDialog() {
    if (mutationBusy.current || closingDialog.current) return
    const guard = browserSessionGuard()
    closingDialog.current = true
    try {
      await beforeDialogClose.current?.()
      guard()
      if (alive.current) setCommand(null)
    } catch (failure) {
      try { guard(); if (alive.current) setActionError(errorMessage(failure)) } catch { /* Retired workspace. */ }
    } finally { closingDialog.current = false }
  }

  async function openPage(pageId: string) {
    const guard = browserSessionGuard()
    const sequence = ++pageOpen.current
    const current = () => {
      try { guard(); return alive.current && pageOpen.current === sequence } catch { return false }
    }
    try { await onOpenPage(pageId, current) }
    catch (failure) { if (current()) setActionError(errorMessage(failure)) }
  }

  async function openReference(property: PropertyDefinition, id: string) {
    if (!currentCollection) return
    const guard = browserSessionGuard()
    const sequence = ++pageOpen.current
    const current = () => {
      try { guard(); return alive.current && pageOpen.current === sequence } catch { return false }
    }
    try {
      const targets = await listRelationOptions(vaultId, currentCollection.id, property.id, { current: id })
      if (!current()) return
      if (!targets.some(target => target.id === id)) throw new Error('This linked item is unavailable. Review its properties to repair the link.')
      if (property.target_kind === 'canvas') await onOpenCanvas(id, current)
      else await onOpenPage(id, current)
    } catch (failure) { if (current()) setActionError(errorMessage(failure)) }
  }

  const pendingWrites = pending.filter(draft => draft.payload.outcome === 'pending')
  const canWrite = pendingReady && !busy && pendingWrites.length === 0
  const collectionIsReady = currentCollection !== null && !recordsLoading && !recordError
  const activeLayout = activeView?.config.layout ?? 'table'
  const groupProperty = currentCollection?.properties.find(property => property.id === activeView?.config.group_property_id)
  const calendarProperty = currentCollection?.properties.find(property => property.id === activeView?.config.date_property_id)
  const list = activeView && !views.some(view => view.id === activeView.id) ? [...views, activeView] : views

  function renderRow(row: CollectionRecord) {
    return <tr key={row.id}>
      <th scope="row"><button type="button" className="databank-record-link" onClick={() => void openPage(row.id)}>
        <FileText size={16} /><span>{row.title}</span><ArrowUpRight size={15} aria-hidden="true" />
      </button></th>
      {currentCollection?.properties.map(property => <td key={property.id}>
        {property.kind === 'formula' || property.kind === 'rollup'
          ? <DatabankComputedValue property={property} reading={row.computed?.[property.id]} />
          : property.kind === 'relation' && Array.isArray(row.values[property.id])
          ? <div>{(row.values[property.id] as string[]).map((id, index) => <button type="button" key={id}
            className="databank-record-link" onClick={() => void openReference(property, id)}>Open linked item {index + 1}</button>)}
            {row.unavailable_relations.includes(property.id) && <small>Some links unavailable</small>}</div>
          : property.kind === 'relation' && typeof row.values[property.id] === 'string' && !row.unavailable_relations.includes(property.id)
          ? <button type="button" className="databank-record-link" onClick={() => {
            const id = row.values[property.id]
            if (typeof id === 'string') void openReference(property, id)
          }}>Open linked {property.target_kind ?? 'record'}<ArrowUpRight size={15} aria-hidden="true" /></button>
          : recordReading(property, row.values[property.id], row.unavailable_relations.includes(property.id))}
      </td>)}
      <td><button type="button" disabled={!collectionIsReady} onClick={event => show({ type: 'record', row }, event.currentTarget)}>
        Properties{row.historical_value_count > 0 && <span className="databank-history-count" aria-label={'Preserved values: ' + row.historical_value_count}>{row.historical_value_count}</span>}
      </button></td>
    </tr>
  }

  return <section className="sapphire databank" aria-labelledby="databank-title" aria-busy={loading && !collections.length}>
    <header className="databank-heading">
      <div className="databank-mark" aria-hidden="true"><Database size={26} /></div>
      <div className="databank-identity"><p>{vaultName}</p><h1 id="databank-title">Databank</h1></div>
      <div className="databank-heading-actions">
        {!captureId && !archived && <button type="button" disabled={busy}
          onClick={event => setExportDialog({ trigger: event.currentTarget })}><Download size={17} />Export</button>}
        <button ref={fallback} type="button" className="databank-primary" disabled={!canWrite}
          onClick={event => show({ type: 'create' }, event.currentTarget)}><Plus size={17} />New Collection</button>
      </div>
    </header>
    {exportDialog && <CloudExportDialog vaultId={vaultId} vaultName={vaultName} allowWholeVault={isVaultOwner}
      choices={exportChoices} initial={exportDialog.initial} trigger={exportDialog.trigger}
      onClose={() => setExportDialog(null)}
      onSaved={() => { setExportDialog(null); setNotice('Cloud export download started.') }} />}

    {captureId && <div className="databank-filing-strip">
      <div><strong>File Capture in a Collection</strong>
        {filingError ? <p role="alert">{filingError}</p> : <p>{filing
          ? (filing.title.trim() || 'Untitled Capture') : 'Loading the original Capture…'}</p>}
      </div>
      {filingError && <button type="button" onClick={reload}>Retry preview</button>}
      {filing && currentCollection && <button type="button" className="databank-primary" disabled={!canWrite || !collectionIsReady || Boolean(filingError)}
        onClick={event => show({ type: 'file' }, event.currentTarget)}>Review filing</button>}
      <button type="button" disabled={busy} onClick={() => onOpenCapture(captureId)}>Back to Capture</button>
    </div>}
    {notice && <p role="status" className="databank-feedback">{notice}</p>}
    {actionError && !command && <p role="alert" className="databank-error">{actionError}</p>}
    {pending.length > 0 && <section className="databank-pending" aria-label="Saved Databank requests">
      {pending.map(draft => <div key={draft.key}><div><strong>{draft.title}</strong><small>
        {draft.payload.outcome === 'pending' ? 'Outcome unknown. Check the original request before making another change.' : 'This request was rejected. Reopen the saved record to review what changed.'}
      </small></div>{draft.payload.outcome === 'pending'
        ? <button type="button" disabled={busy} onClick={() => void mutate(async () => draft)}>Check original save</button>
        : <button type="button" disabled={busy} onClick={() => void removeDraft(draft.key, draft.generation).then(reload).catch(failure => {
          if (alive.current) setActionError(errorMessage(failure))
        })}>Dismiss rejected request</button>}</div>)}
    </section>}

    <div className="databank-layout">
      <aside className="databank-rail" aria-label="Collections">
        <header><h2>Collections</h2><button type="button" aria-pressed={archived}
          disabled={Boolean(captureId)} onClick={() => onSetArchived(!archived)}>
          <Archive size={15} />{archived ? 'Show active' : 'Archived'}
        </button></header>
        {loadError && <div className="databank-feedback"><p role="alert">{loadError}</p><button type="button" onClick={reload}>Retry</button></div>}
        {!loadError && loading && !collections.length && <p role="status">Loading Collections…</p>}
        {!loading && !loadError && !collections.length && <p>{archived ? 'No archived Collections.' : 'No Collections in this Vault yet.'}</p>}
        <ul>{collections.map(item => <li key={item.id}>{archived
          ? <div className="databank-archived"><span>{item.name}</span><button type="button" disabled={!canWrite}
            onClick={() => void mutate(write(vaultId, item.id, item.id, 'lifecycle', item.name,
              { expected_revision: item.revision, is_deleted: false }))}><RotateCcw size={15} />Restore</button></div>
          : <button type="button" aria-current={collectionId === item.id ? 'page' : undefined} onClick={() => select(item.id)}>
            <span aria-hidden="true" /><strong>{item.name}</strong>
          </button>}</li>)}</ul>
        {collectionsMore && <button type="button" disabled={loading} onClick={() => {
          setLoading(true)
          collectionPage.current?.abort()
          const controller = new AbortController()
          collectionPage.current = controller
          const current = () => alive.current && !controller.signal.aborted
          void listCollections(vaultId, archived, { after: collections.at(-1)?.id, signal: controller.signal }).then(result => {
            if (!current()) return
            setCollections(previous => [...previous, ...result])
            setCollectionsMore(result.length === 50)
          }).catch(failure => { if (current()) setLoadError(errorMessage(failure)) })
            .finally(() => { if (current()) setLoading(false) })
        }}>More Collections</button>}
      </aside>

      <div className="databank-surface">
        {!collectionId && <div className="databank-empty"><Table2 size={30} aria-hidden="true" />
          <h2>{archived ? 'Archived Collections' : 'Choose a Collection'}</h2>
          <p>{archived ? 'Restore a Collection to reopen its records.' : 'Open a Collection to work with its records and Pages.'}</p>
        </div>}
        {collectionId && recordsLoading && !currentCollection && <p className="databank-empty" role="status">Loading records…</p>}
        {recordError && <div className="databank-feedback"><p role="alert">{recordError}</p><button type="button" onClick={reload}>Retry records</button></div>}
        {currentCollection && <>
          <header className="databank-collection-title">
            <div><h2>{currentCollection.name}</h2><span><Table2 size={15} />{activeView?.name ?? 'Table'}</span></div>
            <div className="databank-actions">
              {!captureId && !archived && <button type="button" disabled={busy || !collectionIsReady} onClick={event =>
                setExportDialog({ trigger: event.currentTarget, initial: { kind: 'collection', id: currentCollection.id, title: currentCollection.name } })
              }>Export Collection</button>}
              <button type="button" disabled={!canWrite || !collectionIsReady} onClick={event => show({ type: 'rename' }, event.currentTarget)}>Rename</button>
              <button type="button" disabled={!canWrite || !collectionIsReady} onClick={event => show({ type: 'schema' }, event.currentTarget)}><Settings size={16} />Edit schema</button>
              <button type="button" disabled={!canWrite || !collectionIsReady} onClick={event => show({ type: 'archive' }, event.currentTarget)} aria-label="Archive Collection"><Archive size={17} /></button>
              <button type="button" className="databank-primary" disabled={!canWrite || !collectionIsReady}
                onClick={event => show({ type: 'new-record' }, event.currentTarget)}><Plus size={16} />New record</button>
            </div>
          </header>
          <nav aria-label="Collection views" className="databank-views">
            <button type="button" aria-current={!viewId ? 'page' : undefined} onClick={() => onSelectView()}>Table</button>
            {list.map(view => <button type="button" key={view.id} aria-current={viewId === view.id ? 'page' : undefined}
              onClick={() => onSelectView(view.id)}>{view.name}{view.needs_review && <small>Review needed</small>}</button>)}
            {viewsMore && <button type="button" onClick={() => {
              viewPage.current?.abort()
              const controller = new AbortController()
              viewPage.current = controller
              void listSavedViews(vaultId, currentCollection.id, { after: views.at(-1)?.id, signal: controller.signal }).then(result => {
                if (!controller.signal.aborted && alive.current) {
                  setViews(previous => [...previous, ...result])
                  setViewsMore(result.length === 30)
                }
              }).catch(failure => {
                if (!controller.signal.aborted && alive.current) setViewError(errorMessage(failure))
              })
            }}>More views</button>}
            <button type="button" disabled={!canWrite} onClick={event => show({ type: 'new-view' }, event.currentTarget)}><Plus size={15} />Save a view</button>
            {activeView && <button type="button" disabled={!canWrite} onClick={event => show({ type: 'edit-view' }, event.currentTarget)}>Edit view</button>}
          </nav>
          {viewError && <p role="alert" className="databank-error">{viewError}</p>}
          <div className="databank-tools">
            <label htmlFor={filterLabel}><Search size={17} aria-hidden="true" /><input id={filterLabel} type="search" aria-label="Search loaded records"
              placeholder="Search loaded records" value={query} onChange={event => setQuery(event.target.value)} /></label>
            {!activeView && <label className="databank-order">Sort<select value={sort} onChange={event => setSort(event.target.value === 'desc' ? 'desc' : 'asc')}>
              <option value="asc">Title A–Z</option><option value="desc">Title Z–A</option>
            </select></label>}
          </div>
          {!recordError && (activeLayout === 'board' && groupProperty
            ? <DatabankBoard rows={visibleRecords} property={groupProperty} onOpen={id => void openPage(id)}
              onEdit={(row, element) => show({ type: 'record', row }, element)} />
            : activeLayout === 'calendar' && calendarProperty
              ? <DatabankCalendar rows={visibleRecords} property={calendarProperty} month={month} onMonth={next => {
                recordPage.current?.abort()
                setRecordsLoading(true)
                setRecords([])
                setRecordsMore(false)
                setMonth(next)
              }} onOpen={id => void openPage(id)} onEdit={(row, element) => show({ type: 'record', row }, element)} />
              : <div className="databank-table-wrap" tabIndex={0} role="region" aria-label="Collection records table">
                <table><thead><tr><th scope="col">Record</th>
                  {currentCollection.properties.map(property => <th scope="col" key={property.id}>{property.name}</th>)}
                  <th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>{groupProperty ? groupDatabankRecords(visibleRecords, groupProperty).filter(group => group.records.length > 0).map(group =>
                    <Fragment key={group.id}><tr className="databank-table-group"><th colSpan={currentCollection.properties.length + 2}>{group.label}</th></tr>
                      {group.records.map(renderRow)}</Fragment>,
                  ) : visibleRecords.map(renderRow)}</tbody>
                </table>
              </div>)}
          {!visibleRecords.length && !recordError && !recordsLoading && <p className="databank-feedback" role="status">
            {query ? 'No loaded records match your search.' : 'No records yet. Add a record to open its Page.'}</p>}
          {recordsMore && <button type="button" className="databank-more" disabled={recordsLoading} onClick={() => {
            const id = currentCollection.id
            setRecordsLoading(true)
            recordPage.current?.abort()
            const controller = new AbortController()
            recordPage.current = controller
            const current = () => alive.current && !controller.signal.aborted && collectionRoute.current === id
            void loadCollectionSnapshot(vaultId, id, {
              after: recordCursor.id, afterCursor: recordCursor.token ?? undefined, signal: controller.signal,
              schemaRevision: currentCollection.schema_revision, view: activeView ?? undefined,
              ...(activeLayout === 'calendar' ? calendarRange(month) : {}),
            }).then(({ records: result, after_cursor: cursor }) => {
              if (!current()) return
              setRecords(previous => Array.from(new Map([...previous, ...result].map(row => [row.id, row])).values()))
              setRecordCursor({ id: result.at(-1)?.id, token: cursor })
              setRecordsMore(result.length === 50)
            }).catch(failure => { if (current()) setRecordError(errorMessage(failure)) })
              .finally(() => { if (current()) setRecordsLoading(false) })
          }}>Load more records</button>}
        </>}
      </div>
    </div>

    <Dialog.Root open={command !== null} onOpenChange={open => { if (!open && !busy) void closeDialog() }}>
      {command && <Dialog.Portal>
        <Dialog.Overlay className="research-overlay" />
        <Dialog.Content className="sapphire databank-dialog" onCloseAutoFocus={event => {
          event.preventDefault()
          const element = trigger.current
          if (element?.isConnected) element.focus()
          else fallback.current?.focus()
        }}>
          <header><Dialog.Title>{command.type === 'create' ? 'New Collection' : command.type === 'rename' ? 'Rename Collection'
            : command.type === 'schema' ? 'Edit schema' : command.type === 'archive' ? 'Archive Collection'
              : command.type === 'record' ? command.row.title : command.type === 'new-view' ? 'Save a view'
              : command.type === 'edit-view' ? 'Edit view' : command.type === 'file' ? 'Review filing' : 'New record'}</Dialog.Title>
            <Dialog.Close asChild><button type="button" disabled={busy} aria-label="Close Databank dialog"><X size={19} /></button></Dialog.Close></header>
          <Dialog.Description className="sr-only">Changes apply to {vaultName}.</Dialog.Description>
          {actionError && <p role="alert" className="databank-error">{actionError}</p>}
          {(command.type === 'create' || command.type === 'rename') && <form className="databank-form" onSubmit={event => {
            event.preventDefault()
            const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
            if (!name) return
            if (command.type === 'create') {
              const id = crypto.randomUUID()
              void mutate(write(vaultId, id, id, 'create', name, { name, properties: [] }), id => {
                select(id)
              })
            } else if (commandCollection) {
              void mutate(write(vaultId, commandCollection.id, commandCollection.id, 'rename', name,
                { name, expected_revision: commandCollection.revision }))
            }
          }}><label>Collection name<input required name="name" maxLength={160} autoComplete="off"
            defaultValue={command.type === 'rename' ? commandCollection?.name : ''} /></label>
          <div className="databank-form-actions"><button type="submit" className="databank-primary" disabled={!canWrite}>{busy ? 'Saving…' : command.type === 'create' ? 'Create Collection' : 'Save name'}</button></div>
          </form>}
          {commandCollection && command.type === 'archive' && <div className="databank-form">
            <p>Archive {commandCollection.name}? You can restore the Collection and its records from Archived.</p>
            <div className="databank-form-actions"><Dialog.Close asChild><button type="button" disabled={busy}>Cancel</button></Dialog.Close>
              <button type="button" disabled={!canWrite} className="databank-primary" onClick={() => void mutate(
                write(vaultId, commandCollection.id, commandCollection.id, 'lifecycle', commandCollection.name,
                  { expected_revision: commandCollection.revision, is_deleted: true }), () => select(undefined),
              )}>Archive Collection</button></div>
          </div>}
          {commandCollection && command.type === 'schema' && <DatabankSchemaForm collection={commandCollection}
            destinations={collections} saving={!canWrite} onClose={() => setCommand(null)}
            onBeforeLeave={keep => { beforeDialogClose.current = keep }}
            onSave={draft => mutate(async () => draft)} />}
          {commandCollection && (command.type === 'new-view' || command.type === 'edit-view') && <DatabankViewForm
            collection={commandCollection} view={command.type === 'edit-view' ? commandView ?? undefined : undefined} saving={!canWrite}
            onSave={(name, config) => {
              const old = command.type === 'edit-view' ? commandView : null
              const id = old?.id ?? crypto.randomUUID()
              void mutate(write(vaultId, commandCollection.id, id, old ? 'view-update' : 'view-create', name, {
                name, config, expected_schema_revision: commandCollection.schema_revision,
                ...(old ? { expected_revision: old.revision } : {}),
              }), saved => onSelectView(saved))
            }} onArchive={() => {
              if (commandView) void mutate(write(vaultId, commandCollection.id, commandView.id, 'view-archive', commandView.name,
                { expected_revision: commandView.revision }), () => onSelectView())
            }} />}
          {commandCollection && (command.type === 'new-record' || command.type === 'record') && <RecordPropertyForm
            key={command.type === 'record' ? command.row.id : 'new'} collection={commandCollection}
            record={command.type === 'record' ? command.row : undefined} saving={!canWrite} onOpenCapture={onOpenCapture} onSave={(title, values) => {
              const collectionId = commandCollection.id
              if (command.type === 'record') {
                void mutate(write(vaultId, collectionId, command.row.id, 'record-update', title, {
                  expected_revision: command.row.revision, expected_schema_revision: commandCollection.schema_revision, values,
                }))
              } else {
                void mutate(write(vaultId, collectionId, crypto.randomUUID(), 'record-create', title, {
                  title, expected_schema_revision: commandCollection.schema_revision, values,
                }))
              }
            }} />}
          {commandCollection && command.type === 'file' && commandFiling && <RecordPropertyForm
            collection={commandCollection} filing={commandFiling} saving={!canWrite} onSave={(title, values, proposal) => {
              if (!proposal) return
              const id = crypto.randomUUID()
              void mutate(write(vaultId, commandCollection.id, id, 'record-capture', title, {
                title, values, ...proposal, capture_id: commandFiling.capture_id,
                expected_capture_revision: commandFiling.capture_revision,
                expected_schema_revision: commandCollection.schema_revision,
              }), onFinishFiling)
            }} />}
        </Dialog.Content>
      </Dialog.Portal>}
    </Dialog.Root>
  </section>
}
