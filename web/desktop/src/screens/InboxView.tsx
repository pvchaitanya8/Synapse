import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import AirGapBlocker from '../components/AirGapBlocker'
import SmartMemoWorkbench from '../components/SmartMemoWorkbench'
import CaptureEditorDialog from '../components/CaptureEditorDialog'
import NativeCaptureRecoveryDialog from '../components/NativeCaptureRecoveryDialog'
import ConfirmDialog from '../components/ConfirmDialog'
import { Button } from '../components/ui/Button'
import { Archive, Bell, Check, FileText, Grid2X2, Inbox, ListChecks, Pin, PinOff, Plus, RotateCcw, Rows3, Search, Trash2, X } from '../components/ui/icons'
import { keepCaptureArchive, reconcileCaptureArchive, refreshCaptureArchive } from '../platform/captureArchive'
import { BrowserRequestError } from '../platform/browserSession'
import { removeDraft, type RecoveryDraft } from '../platform/drafts'
import { useCaptureStore } from '../store/captureStore'
import { useAuthStore } from '../store/authStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useTagStore } from '../store/tagStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { isDesktop } from '../platform/runtime'
import type { CaptureItem } from '../types/workspace'
import { formatSyncTime } from '../utils/syncTimestamp'

type CaptureFilter = 'inbox' | 'all' | 'filed' | 'archive'
const filters = [
  { value: 'inbox', label: 'Inbox', icon: Inbox },
  { value: 'all', label: 'All', icon: FileText },
  { value: 'filed', label: 'Filed', icon: Check },
  { value: 'archive', label: 'Archive', icon: Archive },
] as const

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function checklistItems(body: string): Array<{ done: boolean; text: string }> {
  return body.split('\n').filter((line) => line.trim()).map((line) => {
    const match = /^- \[([xX ])\]\s?(.*)$/.exec(line)
    return { done: match?.[1].toLowerCase() === 'x', text: match?.[2] ?? line }
  })
}

function bodyPreview(capture: CaptureItem): string {
  return capture.body.replace(/^- \[[xX ]\]\s?/gm, '').replace(/\s+/g, ' ').trim()
}

export default function InboxView() {
  const navigate = useNavigate()
  const location = useLocation()
  const userId = useAuthStore((state) => state.user?.id)
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
  const isLocked = useAuthStore((state) => state.isLocked)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useWorkspaceStore((state) => state.vaults.find((vault) => vault.id === state.activeVaultId))
  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const updateCapture = useCaptureStore((state) => state.updateCapture)
  const archiveCapture = useCaptureStore((state) => state.archiveCapture)
  const isCreateOpen = useCaptureStore((state) => state.isOverlayOpen)
  const setCreateOpen = useCaptureStore((state) => state.setOverlayOpen)
  const viewMode = useCaptureStore((state) => state.viewMode)
  const setViewMode = useCaptureStore((state) => state.setViewMode)
  const searchQuery = useCaptureStore((state) => state.searchQuery)
  const setSearchQuery = useCaptureStore((state) => state.setSearchQuery)
  const canArchive = !isDesktop() && isAuthenticated && !isLocked && activeVault?.vault_type === 'cloud'
    && activeVault.user_id === userId && !activeVault.is_deleted

  const tags = useTagStore(state => state.tags)
  const entityTags = useTagStore(state => state.entityTags)
  const loadTags = useTagStore(state => state.loadTags)
  const loadTagLinks = useTagStore(state => state.loadEntityTagsByTag)
  const [tagFilter, setTagFilter] = useState<{ id: string; vaultId: string } | null>(null)
  const [tagLoadError, setTagLoadError] = useState('')
  const [tagLinksReady, setTagLinksReady] = useState<typeof tagFilter>(null)
  const [tagRetry, setTagRetry] = useState(0)
  const captureTags = useMemo(() => canArchive ? tags.filter(tag => tag.vault_id === activeVaultId && !tag.is_deleted)
    .sort((left, right) => left.name.localeCompare(right.name)) : [], [activeVaultId, canArchive, tags])
  const categoryNames = useMemo(() => new Map(captureTags.map(tag => [tag.id, tag.name])), [captureTags])
  const activeTag = canArchive && tagFilter?.vaultId === activeVaultId ? tagFilter?.id : undefined
  const tagFilterPending = Boolean(activeTag && (tagLinksReady?.id !== activeTag || tagLinksReady.vaultId !== activeVaultId))
  const tagUnavailable = Boolean(activeTag && !tagFilterPending && !categoryNames.has(activeTag))

  useEffect(() => {
    let current = true
    setTagLoadError('')
    if (canArchive && activeVaultId) {
      const reads = [loadTags(activeVaultId), ...(activeTag ? [loadTagLinks(activeTag)] : [])]
      void Promise.all(reads).then(() => {
        if (current) setTagLinksReady(activeTag ? { id: activeTag, vaultId: activeVaultId } : null)
      }).catch(() => {
        if (current) setTagLoadError('Capture tags are unavailable. Try again.')
      })
    }
    return () => { current = false }
  }, [activeTag, activeVaultId, canArchive, loadTags, loadTagLinks, tagRetry])

  const [filter, setFilter] = useState<CaptureFilter>('inbox')
  const [archiveNotice, setArchiveNotice] = useState('')
  const [selection, setSelection] = useState<{ id: string; vaultId: string | null; userId: string } | null>(null)
  const selectedId = selection?.id ?? null
  const [deleteRequest, setDeleteRequest] = useState<CaptureItem | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [filingRecovery,setFilingRecovery] = useState(false)
  const recoveryButtonRef = useRef<HTMLButtonElement>(null)
  const readOwner = useRef<{ sequence: number; pending: number | null }>({ sequence: 0, pending: null })
  const createButtonRef = useRef<HTMLButtonElement>(null)
  const [memoVault, setMemoVault] = useState<string | null>(null)
  const memoTrigger = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const deleteOriginRef = useRef<HTMLElement | null>(null)
  const deleteFocusGuard = useRef<(() => boolean) | null>(null)
  const mutationOwner = useRef<{ sequence: number; pending: object | null }>({ sequence: 0, pending: null })
  const archiveRequest = useRef<AbortController | null>(null)
  const filterTabs = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const owner = mutationOwner.current
    owner.sequence++
    owner.pending = null
    setPendingId(null)
    setDeleteRequest(null)
    setDeleteError(null)
    setError(null)
    setArchiveNotice('')
    deleteOriginRef.current = null
    deleteFocusGuard.current = null
    return () => { owner.sequence++; owner.pending = null; archiveRequest.current?.abort(); archiveRequest.current = null }
  }, [activeVaultId, userId, isAuthenticated, isLocked])

  const load = useCallback(async () => {
    const owner = readOwner.current
    if (!activeVaultId || activeVault?.vault_type === 'local' || owner.pending !== null) return
    const sequence = ++owner.sequence
    const guard = workspaceSessionGuard()
    const current = () => {
      try { guard(); return owner.sequence === sequence } catch { return false }
    }
    owner.pending = sequence
    setLoading(true)
    try {
      await loadCaptures()
      if (current()) setReadError(null)
    } catch (failure) {
      if (current()) setReadError(message(failure))
    } finally {
      if (current()) setLoading(false)
      if (owner.pending === sequence) owner.pending = null
    }
  }, [activeVaultId, activeVault?.vault_type, loadCaptures])

  useEffect(() => {
    const owner = readOwner.current
    setReadError(null)
    if (!activeVaultId || activeVault?.vault_type === 'local') {
      setLoading(false)
    } else void load()
    return () => { owner.sequence++; owner.pending = null }
  }, [activeVault?.vault_type, activeVaultId, load])

  const requestedCaptureId = new URLSearchParams(location.search).get('capture')
  const requestedCapture = requestedCaptureId && activeVaultId && userId ? captures.find(capture =>
    capture.id === requestedCaptureId && capture.vault_id === activeVaultId && capture.user_id === userId
    && !capture.is_deleted && (!capture.archived_at || (!isDesktop() && activeVault?.user_id === userId
      && activeVault.vault_type === 'cloud' && !activeVault.is_deleted))) : undefined
  useEffect(() => {
    if (requestedCapture && activeVaultId && userId) {
      setSelection({ id: requestedCapture.id, vaultId: activeVaultId, userId })
    }
  }, [activeVaultId, requestedCapture, userId])

  useEffect(() => {
    if ((isCreateOpen || selectedId) && !restoreFocusRef.current) {
      restoreFocusRef.current = createButtonRef.current
    }
  }, [isCreateOpen, selectedId])

  const vaultCaptures = useMemo(() => captures.filter((capture) => capture.vault_id === activeVaultId
    && capture.user_id === userId && !capture.is_deleted), [activeVaultId, captures, userId])
  const activeCaptures = useMemo(() => vaultCaptures.filter(capture => !capture.archived_at), [vaultCaptures])
  const archivedCaptures = useMemo(() => canArchive ? vaultCaptures.filter(capture => capture.archived_at) : [],
    [canArchive, vaultCaptures])
  const activeFilter = filter === 'archive' && !canArchive ? 'inbox' : filter
  // Once opened, deletion keeps the form and its unavailable/recovery state intact.
  const selectionInScope = selection?.vaultId === activeVaultId && selection?.userId === userId
  const requestedUnavailable = requestedCaptureId && !loading && !readError && !requestedCapture
  const counts = useMemo(() => ({
    inbox: activeCaptures.filter((capture) => !capture.is_triaged).length,
    all: activeCaptures.length,
    filed: activeCaptures.filter((capture) => capture.is_triaged).length,
    archive: archivedCaptures.length,
  }), [activeCaptures, archivedCaptures])

  const visibleCaptures = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    if (tagFilterPending || tagUnavailable) return []
    const taggedIds = activeTag ? new Set(entityTags.filter(link => link.entity_type === 'q_card'
      && link.tag_id === activeTag && !link.is_deleted).map(link => link.entity_id)) : null
    const shown = activeFilter === 'archive' ? archivedCaptures : activeCaptures
      .filter((capture) => activeFilter === 'all' || (activeFilter === 'inbox' ? !capture.is_triaged : capture.is_triaged))
    return shown
      .filter(capture => (!taggedIds || taggedIds.has(capture.id)) && (!query || `${capture.title} ${capture.body} ${categoryNames.get(capture.category_id ?? '') ?? ''}`.toLocaleLowerCase().includes(query)))
      .sort((left, right) => Number(Boolean(right.is_pinned)) - Number(Boolean(left.is_pinned)) || new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime())
  }, [activeFilter, activeTag, entityTags, tagFilterPending, tagUnavailable, categoryNames, searchQuery, activeCaptures, archivedCaptures])

  const closeEditor = () => {
    setCreateOpen(false)
    setSelection(null)
    if (requestedCaptureId) {
      const search = new URLSearchParams(location.search)
      search.delete('capture')
      navigate({ pathname: location.pathname, search: search.toString(), hash: location.hash }, { replace: true })
    }
  }

  const openTriaged = (target: 'page' | 'quest', targetId: string) => {
    closeEditor()
    if (target === 'quest') {
      useQuestStore.getState().setActiveQuestId(targetId)
      useWorkspaceStore.getState().setActiveView('quests')
    } else useWorkspaceStore.getState().setActivePage(targetId)
    if (!isDesktop() || location.pathname !== '/dashboard') {
      navigate(`/workspace/${activeVaultId}/${target === 'quest' ? 'quests' : `page/${targetId}`}`)
    }
  }

  const clearSearch = () => {
    setSearchQuery('')
    searchRef.current?.focus()
  }

  const requestDelete = (event: MouseEvent<HTMLButtonElement>, capture: CaptureItem) => {
    const guard = workspaceSessionGuard()
    deleteOriginRef.current = event.currentTarget
    deleteFocusGuard.current = () => {
      try { guard() } catch { return false }
      return useWorkspaceStore.getState().activeVaultId === capture.vault_id
    }
    setDeleteError(null)
    setDeleteRequest(structuredClone(capture))
  }

  const restoreEditorFocus = () => {
    const target = restoreFocusRef.current?.isConnected ? restoreFocusRef.current : createButtonRef.current
    restoreFocusRef.current = null
    target?.focus()
  }

  const togglePin = async (event: MouseEvent<HTMLButtonElement>, capture: CaptureItem) => {
    event.stopPropagation()
    const operation = beginMutation(capture)
    if (!operation) return
    setPendingId(capture.id)
    setError(null)
    try {
      await updateCapture({ ...capture, is_pinned: !capture.is_pinned }, capture)
    } catch (failure) {
      if (operation.current()) setError(message(failure))
    } finally {
      if (operation.current()) { mutationOwner.current.pending = null; setPendingId(null) }
    }
  }

  const beginMutation = (capture: CaptureItem) => {
    const owner = mutationOwner.current
    const auth = useAuthStore.getState()
    const workspace = useWorkspaceStore.getState()
    const vault = workspace.vaults.find(item => item.id === workspace.activeVaultId && !item.is_deleted)
    if (owner.pending || !auth.isAuthenticated || auth.isLocked || !auth.user || !vault || vault.vault_type !== 'cloud'
      || vault.user_id !== auth.user.id || capture.user_id !== auth.user.id || capture.vault_id !== vault.id || capture.is_deleted) return null
    const identity = {}
    const sequence = owner.sequence
    const guard = workspaceSessionGuard()
    owner.pending = identity
    return { current: () => {
      try { guard() } catch { return false }
      return owner.sequence === sequence && owner.pending === identity
        && useWorkspaceStore.getState().activeVaultId === capture.vault_id
    } }
  }

  const changeArchive = async (event: MouseEvent<HTMLButtonElement>, capture: CaptureItem) => {
    if (!canArchive) return
    const operation = beginMutation(capture)
    if (!operation) return
    const trigger = event.currentTarget
    const wasFocused = document.activeElement === trigger
    const request = new AbortController()
    archiveRequest.current = request
    setPendingId(capture.id); setError(null); setArchiveNotice('')
    let retained: RecoveryDraft | null = null
    try {
      retained = await keepCaptureArchive(capture, !capture.archived_at)
      if (!operation.current()) return
      const result = await reconcileCaptureArchive(retained, request.signal, false)
      if (!operation.current()) return
      const cleared = await removeDraft(retained.key, retained.generation).catch(() => false)
      if (!operation.current()) return
      setArchiveNotice((result.archived ? 'Capture moved to Archive.' : 'Capture restored.')
        + (cleared ? '' : ' The original receipt remains in Recovery.'))
      try { await refreshCaptureArchive() }
      catch { if (operation.current()) setError('The Archive change was saved. Refresh Capture to update this view.') }
      if (operation.current() && wasFocused && !trigger.isConnected && document.activeElement === document.body) {
        filterTabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
      }
    } catch (failure) {
      if (operation.current()) setError(retained
        ? (failure instanceof BrowserRequestError && failure.status < 500
          ? `${failure.message} Check the original request in Recovery.`
          : 'The Archive outcome is unknown. Check the original request in Recovery.')
        : message(failure))
    } finally {
      if (archiveRequest.current === request) archiveRequest.current = null
      if (operation.current()) { mutationOwner.current.pending = null; setPendingId(null) }
    }
  }

  const confirmDelete = async () => {
    if (!deleteRequest) return
    const request = deleteRequest
    const operation = beginMutation(request)
    if (!operation) return
    setPendingId(request.id)
    setDeleteError(null)
    try {
      await archiveCapture(request.id, request)
      if (!operation.current()) return
      setDeleteRequest(null)
      if (selectedId === request.id) closeEditor()
    } catch (failure) {
      if (operation.current()) setDeleteError(message(failure))
    } finally {
      if (operation.current()) { mutationOwner.current.pending = null; setPendingId(null) }
    }
  }

  if (activeVault?.vault_type === 'local') return <AirGapBlocker feature="Capture" />

  return <section className="capture-workspace" aria-labelledby="capture-heading">
    <header className="capture-workspace-heading">
      <div><p className="research-eyebrow">QUICK INBOX</p><h1 id="capture-heading">Capture</h1><p className="research-subtitle">Collect first. Refine, remind, and file when the thought is ready.</p></div>
      <div className="smart-memo-launch">
        {!isDesktop() && activeVaultId && activeVault?.vault_type === 'cloud' && activeVault.user_id === userId &&
          <Button variant="ghost" ref={memoTrigger} onClick={() => setMemoVault(activeVaultId)}>Smart Memo</Button>}
        <button ref={createButtonRef} type="button" className="research-primary" onClick={(event) => { restoreFocusRef.current = event.currentTarget; setCreateOpen(true) }}><Plus size={17} />New capture</button>
      </div>
    </header>

    {memoVault && memoVault === activeVaultId && isAuthenticated && !isLocked &&
      <SmartMemoWorkbench key={memoVault} vaultId={memoVault} updateCapture={load} origin={memoTrigger.current} onClose={() => setMemoVault(null)} />}
    <div className="capture-command-bar">
      <div className="research-search capture-search"><Search size={17} /><input ref={searchRef} aria-label="Search captures" placeholder="Search captures..." value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />{searchQuery && <button type="button" aria-label="Clear capture search" onClick={clearSearch}><X size={16} /></button>}</div>
      <div className="capture-view-switch" role="group" aria-label="Capture view">
        <button type="button" aria-label="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}><Grid2X2 size={17} /></button>
        <button type="button" aria-label="List view" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}><Rows3 size={17} /></button>
      </div>
      {isDesktop() && activeVault && <Button ref={recoveryButtonRef} variant="ghost" onClick={() => setFilingRecovery(true)}>Retained filings</Button>}
    </div>

    <div className="capture-filter-tabs" ref={filterTabs} role="tablist" aria-label="Capture status">
      {filters.filter(tab => tab.value !== 'archive' || canArchive).map(({ value, label, icon: Icon }) =>
        <button key={value} type="button" role="tab" aria-selected={activeFilter === value} onClick={() => setFilter(value)}>
          <Icon size={15} /><span>{label}</span><small>{counts[value]}</small>
        </button>)}
    </div>

    {canArchive && <label className="capture-tag-filter">
      <span>Tag</span>
      <select value={activeTag ?? ''} onChange={event => {
        setTagLinksReady(null)
        setTagFilter(event.target.value && activeVaultId ? { id: event.target.value, vaultId: activeVaultId } : null)
      }}>
        <option value="">All tags</option>
        {captureTags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
        {activeTag && !captureTags.some(tag => tag.id === activeTag) && <option value={activeTag}>Unavailable tag</option>}
      </select>
    </label>}
    {tagLoadError && <div className="capture-error capture-page-error" role="alert">
      <span>{tagLoadError}</span><Button variant="ghost" onClick={() => setTagRetry(previous => previous + 1)}>Retry tags</Button>
    </div>}

    {archiveNotice && <p role="status" className="research-subtitle">{archiveNotice}</p>}
    {error && <div className="capture-error capture-page-error" role="alert"><span>{error}</span><button type="button" aria-label="Dismiss capture error" onClick={() => setError(null)}><X size={16} /></button>{!captures.length && <button type="button" onClick={() => void load()}>Retry</button>}</div>}

    {readError && <div className="capture-error capture-page-error" role="alert"><span>{readError}{vaultCaptures.length > 0 ? ' Shown captures may be out of date.' : ' This list is unavailable, not empty.'}</span><Button variant="ghost" aria-disabled={loading} aria-busy={loading} onClick={() => void load()}>Retry captures</Button></div>}
    {requestedUnavailable && <div className="capture-error capture-page-error" role="alert">This capture is not available in the current workspace.</div>}
    {loading && visibleCaptures.length > 0 && <p role="status" className="research-subtitle">Refreshing captures...</p>}

    {tagFilterPending ? <div className="research-center" role="status">{tagLoadError ? 'Tagged captures are unavailable.' : 'Loading tagged captures...'}</div> : loading && !visibleCaptures.length ? <div className="research-center" role="status">Loading captures...</div> : visibleCaptures.length ? <div className={`capture-collection is-${viewMode}`} aria-label="Captures">{visibleCaptures.map((capture) => {
      const items = capture.kind === 'checklist' ? checklistItems(capture.body) : []
      const category = categoryNames.get(capture.category_id ?? '')
      const completedItems = items.filter((item) => item.done).length
      return <article key={capture.id} className="capture-item" data-capture-color={capture.color ?? 'default'} data-archive-action={canArchive && !capture.archived_at ? 'true' : undefined}>
        <button type="button" className="capture-item-main" onClick={(event) => { restoreFocusRef.current = event.currentTarget; setSelection({ id: capture.id, vaultId: capture.vault_id, userId: capture.user_id }) }} aria-label={`Open ${capture.title.trim() || 'untitled capture'}`}>
          <span className="capture-item-icon">{capture.kind === 'checklist' ? <ListChecks size={17} /> : <FileText size={17} />}</span>
          <span className="capture-item-copy"><strong>{capture.title.trim() || 'Untitled capture'}</strong>{capture.kind === 'checklist' ? <span className="capture-checklist-preview">{items.slice(0, 4).map((item, index) => <span key={`${item.text}-${index}`} data-complete={item.done}><Check size={13} />{item.text}</span>)}{items.length > 4 && <small>+{items.length - 4} more</small>}</span> : <span>{bodyPreview(capture) || 'Empty note'}</span>}</span>
          <span className="capture-item-meta"><time dateTime={capture.updated_at}>{formatSyncTime(capture.updated_at)}</time>{category && <span className="capture-category-chip">{category}</span>}{items.length > 0 && <span>{completedItems}/{items.length} complete</span>}{capture.reminder_at && <span><Bell size={13} />{capture.archived_at ? 'Reminder inactive' : formatSyncTime(capture.reminder_at)}</span>}{capture.is_triaged && <span><Check size={13} />Filed</span>}</span>
        </button>
        <div className="capture-item-actions">
          {!capture.archived_at && <button type="button" aria-label={capture.is_pinned ? `Unpin ${capture.title || 'capture'}` : `Pin ${capture.title || 'capture'}`} aria-pressed={Boolean(capture.is_pinned)} aria-busy={pendingId === capture.id} disabled={pendingId !== null} onClick={(event) => void togglePin(event, capture)}>{capture.is_pinned ? <PinOff size={16} /> : <Pin size={16} />}</button>}
          {canArchive && <button type="button" className="capture-archive-trigger"
            aria-label={`${capture.archived_at ? 'Restore' : 'Archive'} ${capture.title || 'capture'}`}
            title={capture.archived_at ? 'Restore from Archive' : 'Move to Archive'} aria-busy={pendingId === capture.id}
            disabled={pendingId !== null} onClick={event => void changeArchive(event, capture)}>
            {capture.archived_at ? <RotateCcw size={16} /> : <Archive size={16} />}
          </button>}
          {!capture.archived_at && <button type="button" aria-label={`Delete ${capture.title || 'capture'}`} disabled={pendingId !== null} onClick={(event) => requestDelete(event, capture)}><Trash2 size={16} /></button>}
        </div>
      </article>
    })}</div> : readError ? <div className="research-center">Captures are unavailable. Retry when your connection is ready.</div> : <div className="capture-empty">
      {activeFilter === 'archive' ? <Archive size={30} /> : <Inbox size={30} />}
      <h2>{tagUnavailable ? 'Tag unavailable' : searchQuery || activeTag ? 'No matching captures' : activeFilter === 'archive' ? 'Archive clear'
        : activeFilter === 'inbox' ? 'Inbox clear' : activeFilter === 'filed' ? 'Nothing filed yet' : 'No captures yet'}</h2>
      <p>{tagUnavailable ? 'Choose an available tag or show all tags.' : activeTag ? 'Choose another tag or show all tags.' : searchQuery ? 'Try a different search or clear the current query.' : activeFilter === 'archive' ? 'Archived captures can be reopened and restored here.'
        : activeFilter === 'inbox' ? 'New ideas will wait here until you file them.' : 'Capture a note or checklist without interrupting your flow.'}</p>
      {searchQuery ? <button type="button" onClick={clearSearch}>Clear search</button> : activeFilter !== 'archive'
        && <button type="button" className="research-primary" onClick={() => setCreateOpen(true)}><Plus size={16} />New capture</button>}
    </div>}

    <CaptureEditorDialog open={isCreateOpen || Boolean(selectionInScope && selection)} captureId={selectionInScope ? selectedId : null} onClose={closeEditor} restoreFocus={restoreEditorFocus} onTriaged={openTriaged}
      onFileCollection={activeVaultId && !isDesktop() ? id => {
        setSelection(null)
        navigate('/workspace/' + activeVaultId + '/databank?capture=' + encodeURIComponent(id))
      } : undefined} />
    {filingRecovery && isDesktop() && activeVault && <NativeCaptureRecoveryDialog key={`${userId}:${activeVault.id}`} vaultId={activeVault.id} vaultName={activeVault.name}
      restoreFocus={() => recoveryButtonRef.current?.focus()} onClose={() => setFilingRecovery(false)} onResolved={capture => {
        setFilingRecovery(false)
        if ((capture.triaged_to_type === 'page' || capture.triaged_to_type === 'quest') && capture.triaged_to_id) openTriaged(capture.triaged_to_type,capture.triaged_to_id)
      }} />}
    {deleteRequest && <ConfirmDialog workspace title={`Delete “${deleteRequest.title.trim() || 'Untitled capture'}”?`} body="This removes the capture from your active workspace. Any page or quest created from it remains unchanged." confirmLabel="Delete capture" isDanger isBusy={pendingId === deleteRequest.id} error={deleteError} returnFocus={deleteOriginRef.current} resolveReturnFocus={() => !deleteFocusGuard.current?.() ? null : deleteOriginRef.current?.isConnected ? deleteOriginRef.current : searchRef.current} onCancel={() => { setDeleteRequest(null); setDeleteError(null) }} onConfirm={() => void confirmDelete()} />}
  </section>
}
