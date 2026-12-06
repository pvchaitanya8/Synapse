import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowUpRight, Bell, BookOpen, CalendarDays, CheckSquare, CircleHelp, Database, Download, FileText, Home, Inbox, Lock, LogOut, Menu, Network, Palette, Plus, RefreshCw, RotateCcw, Search, Settings, Sparkles, SquarePen, Tag, Trash2, X } from '../components/ui/icons'
import { useWorkspaceStore, type WorkspaceView } from '../store/workspaceStore'
import { useAuthStore } from '../store/authStore'
import type { SearchResult } from '../api/search'
import { refreshCalendarEvents, useCalendarStore } from '../store/calendarStore'
import { useSynixStore } from '../store/synixStore'
import { useQuestStore } from '../store/questStore'
import { useSearchStore, type SearchFilters } from '../store/searchStore'
import { listDrafts, watchDraftChanges, type RecoveryDraft } from '../platform/drafts'
import { browserDraftAuthority, browserSessionGuard, requestBrowserLock } from '../platform/browserSession'
import { inspectSynixPrompt } from '../platform/synixPromptRecovery'
import { inspectConnectedForm } from '../platform/synixConnected'
import { inspectPageVersionForm } from '../platform/pageVersionFormRecovery'
import { browserSearchVersion, watchBrowserSearchChanges } from '../platform/browserEntityChanges'
import { searchVisitKey } from '../platform/searchHistoryEntry'
import { confirmBrowserSearchTarget, searchResultKey, searchTarget, type SearchTarget } from '../platform/browserSearchTarget'
import { invalidateBrowserEntities } from '../platform/browserRepository'
import { useNavigationWork } from '../platform/navigationContext'
import { groupRecoveryDrafts } from '../platform/recoverySet'
import RecoveryDialog from '../components/RecoveryDialog'
import type { BrowserSyncScope } from '../components/BrowserSyncStatus'
import ResearchHome from '../components/ResearchHome'
import FocusTool from '../components/FocusTool'
import QuestUndoHost from '../components/QuestUndoHost'
import ThemePicker from '../components/ThemePicker'
import ConfirmDialog from '../components/ConfirmDialog'
import CloudExportDialog, { type ExportChoice } from '../components/CloudExportDialog'
import { SynapseMarkIcon } from '../components/icons'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useNotificationStore } from '../store/notificationStore'
import NotificationCenter from '../components/NotificationCenter'
import ResearchSearchDialog from '../components/ResearchSearchDialog'
import Select from '../components/ui/Select'
import FeedbackWidget from '../components/FeedbackWidget'
import { Tooltip } from '../components/ui/Tooltip'

const loadPage = () => import('../components/PageEditor')
const loadDatabank = () => import('./DatabankScreen')
const loadCanvas = () => import('../components/CanvasEditor').then(module => ({ default: module.CanvasEditor }))
const loadQuests = () => import('./QuestsView')
const loadCalendar = () => import('./CalendarView')
const loadCapture = () => import('./InboxView')
const loadSettings = () => import('./SettingsScreen')
const loadTrash = () => import('./TrashView')
const loadGraph = () => import('../components/KnowledgeGraphPanel')
const loadSynix = () => import('../components/SynixChatPanel')
const loadHelp = () => import('./HelpScreen')
const loadVaultTags = () => import('./VaultTagsScreen')
const VaultTags = lazy(loadVaultTags)
const PageEditor = lazy(loadPage)
const Databank = lazy(loadDatabank)
const CanvasEditor = lazy(loadCanvas)
const Quests = lazy(loadQuests)
const Calendar = lazy(loadCalendar)
const Capture = lazy(loadCapture)
const SettingsScreen = lazy(loadSettings)
const Trash = lazy(loadTrash)
const Graph = lazy(loadGraph)
const Synix = lazy(loadSynix)
const Help = lazy(loadHelp)
const routeLoaders: Record<string, (() => Promise<unknown>) | undefined> = {
  page: loadPage, databank: loadDatabank, canvas: loadCanvas, quests: loadQuests, calendar: loadCalendar,
  inbox: loadCapture, tags: loadVaultTags, settings: loadSettings, trash: loadTrash,
  'knowledge-graph': loadGraph, synix: loadSynix, help: loadHelp,
}

const navigation = [
  { id: 'hub', label: 'Home', icon: Home }, { id: 'databank', label: 'Databank', icon: Database }, { id: 'pages', label: 'Pages', icon: BookOpen },
  { id: 'canvas', label: 'Canvas', icon: SquarePen }, { id: 'quests', label: 'Quests', icon: CheckSquare },
  { id: 'calendar', label: 'Calendar', icon: CalendarDays }, { id: 'inbox', label: 'Capture', icon: Inbox },
  { id: 'knowledge-graph', label: 'Knowledge graph', icon: Network }, { id: 'synix', label: 'Synix', icon: Sparkles },
] as const

const routeLabels: Record<string, string> = {
  hub: 'Home', databank: 'Databank', pages: 'Pages', page: 'Page', canvas: 'Canvas', quests: 'Quests', calendar: 'Calendar',
  inbox: 'Capture', tags: 'Vault tags', settings: 'Settings', trash: 'Trash', 'knowledge-graph': 'Knowledge graph', synix: 'Synix', help: 'Help',
}

type SearchVisit = {
  from: string
  destination: string | null
  vaultId: string
  target: SearchTarget
  query: string
  filters: SearchFilters
  verifySession: () => void
}

export default function ResearchWorkspace() {
  const workspace = useWorkspaceStore()
  const user = useAuthStore(state => state.user)
  const navigate = useNavigate()
  const location = useLocation()
  const navigationType = useNavigationType()
  const navigationWork = useNavigationWork()
  const refreshInFlight = useRef<Promise<void> | null>(null)
  const refreshPointer = useRef<{ id: number; cancelled: boolean } | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [mobileNav, setMobileNav] = useState(false)
  const [themeOpen, setThemeOpen] = useState(false)
  const [vaultOpen, setVaultOpen] = useState(false)
  const [vaultName, setVaultName] = useState('')
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [logoutReviewError, setLogoutReviewError] = useState<string | null>(null)
  const [logoutDraftsUnavailable, setLogoutDraftsUnavailable] = useState(false)
  const [search, setSearch] = useState<{ locationKey: string; returnResultKey: string | null } | null>(null)
  const searchVisits = useRef(new Map<string, SearchVisit>())
  const previousSearchLocation = useRef(location)
  const initialSearchLocation = useRef(location)
  const [searchRevisit, setSearchRevisit] = useState<{ location: typeof location; status: 'ready' | 'unavailable' } | null>(null)
  // Every POP is a new arrival, even when it reuses the same history entry key.
  const revisitKey = navigationType === 'POP' && location !== initialSearchLocation.current ? searchVisitKey(location.state) : null
  const revisitStatus = revisitKey && (searchRevisit?.location === location ? searchRevisit.status : 'pending')
  const revisitBlocked = Boolean(revisitStatus && revisitStatus !== 'ready')
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [documentExport, setDocumentExport] = useState<{ entry: string; item: ExportChoice; trigger: HTMLElement } | null>(null)
  const [exportStarted, setExportStarted] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<RecoveryDraft[]>([])
  const [draftReadState, setDraftReadState] = useState<'checking' | 'unavailable' | 'ready'>('checking')
  const [recovery, setRecovery] = useState<{ trigger: HTMLElement; vaultId?: string } | null>(null)
  const [versionForm, setVersionForm] = useState<RecoveryDraft | null>(null)
  const [connectedForm, setConnectedForm] = useState<RecoveryDraft | null>(null)
  const [navWidth, setNavWidth] = useState(240)
  const shell = useRef<HTMLDivElement>(null)
  const focusRecoveredQuestion = useRef(false)
  const focusRecoveredVersion = useRef(false)
  const searchTrigger = useRef<HTMLButtonElement>(null)
  const searchOrigin = useRef<HTMLElement | null>(null)
  const librarySearchRef = useRef<HTMLInputElement>(null)
  const notificationTrigger = useRef<HTMLButtonElement>(null)
  const themeTrigger = useRef<HTMLButtonElement>(null)
  const navigationRef = useRef<HTMLElement>(null)
  const narrow = useMediaQuery('(max-width: 760px)')
  const unreadNotifications = useNotificationStore(state => state.unreadCount)
  const searchOpen = search?.locationKey === location.key
  const overlayOpen = searchOpen || notificationsOpen
  const closeNavigation = useCallback(() => setMobileNav(false), [])
  useFocusTrap(navigationRef, { active: narrow && mobileNav && !themeOpen && !vaultOpen && !logoutOpen, onEscape: closeNavigation })
  const parts = location.pathname.split('/').filter(Boolean)
  const routeVault = parts[0] === 'workspace' ? parts[1] : undefined
  const view = parts[0] === 'workspace' ? parts[2] ?? 'hub' : 'hub'
  const entityId = parts[3]
  const filingCaptureId = view === 'databank' ? new URLSearchParams(location.search).get('capture') ?? undefined : undefined
  const query = new URLSearchParams(location.search).get('q') ?? ''
  const requestedQuestScope = new URLSearchParams(location.search).get('scope')
  const questScope = requestedQuestScope === 'trash' || requestedQuestScope === 'all' ? requestedQuestScope : 'myday'
  const setQuery = (value: string) => {
    const search = new URLSearchParams(location.search)
    if (value) search.set('q', value)
    else search.delete('q')
    navigate({ pathname: location.pathname, search: search.toString() }, { replace: true })
  }
  const vaultId = workspace.activeVaultId
  const routeUnavailable = Boolean(routeVault && !workspace.vaults.some(vault => vault.id === routeVault))
  const vaultReady = Boolean(vaultId && (!routeVault || routeVault === vaultId))
  const activeVault = vaultReady ? workspace.vaults.find(vault => vault.id === vaultId) : undefined
  const ownsCloudVault = activeVault?.vault_type === 'cloud' && activeVault.user_id === user?.id && !activeVault.is_deleted
  const recoveryOwner = user?.id
  const scopedRecoveryVault = recovery?.vaultId
    ? workspace.vaults.find(row => row.id === recovery.vaultId && row.user_id === recoveryOwner
      && row.vault_type === 'cloud' && !row.is_deleted)
    : undefined
  const recoveryGroups = useMemo(() => (view === 'settings' || scopedRecoveryVault) && draftReadState === 'ready'
    ? groupRecoveryDrafts(drafts) : [], [draftReadState, drafts, scopedRecoveryVault, view])
  const groupsFor = (scope: string) => recoveryGroups.filter(group =>
    group.every(draft => draft.userId === recoveryOwner && draft.vaultId === scope))
  const showRecovery = recovery && (!recovery.vaultId || scopedRecoveryVault)
  const openRecovery = (trigger: HTMLElement, scopedVault?: string) => setRecovery({ trigger, vaultId: scopedVault })
  const settingsRecoveryGroups = view === 'settings' && vaultId && ownsCloudVault ? groupsFor(vaultId) : []
  const browserSync: BrowserSyncScope | undefined = view === 'settings' && vaultId && ownsCloudVault && recoveryOwner ? {
    accountId: recoveryOwner, vaultId,
    recovery: draftReadState === 'ready' ? {
      state: 'ready', itemCount: settingsRecoveryGroups.length,
      originalRequestCount: settingsRecoveryGroups.filter(group => group.some(draft => draft.operationId || draft.pendingOperationId)).length,
    } : { state: draftReadState },
    onOpenRecovery: trigger => openRecovery(trigger, vaultId),
  } : undefined
  const documentKind = view === 'page' || view === 'canvas' ? view : null
  const exportableDocument = !revisitBlocked && documentKind && activeVault?.vault_type === 'cloud' && activeVault.user_id === user?.id
    ? (documentKind === 'page' ? workspace.pages : workspace.canvases)
      .find(item => item.vault_id === vaultId && item.id === entityId && !item.is_deleted)
    : undefined
  const exportLabel = documentKind === 'page' ? 'Export Page' : 'Export Canvas'
  useEffect(() => {
    setDocumentExport(current => current?.entry === location.key ? current : null)
    setExportStarted(current => current === location.key ? current : null)
  }, [location.key])

  const loadWorkspace = useCallback(async () => {
    const guard = browserSessionGuard()
    const current = () => { guard(); return mounted.current }
    setLoading(true)
    setError(null)
    setLoadFailed(false)
    try { await useWorkspaceStore.getState().loadVaults() }
    catch (failure) {
      try { if (current()) { setLoadFailed(true); setError(failure instanceof Error ? failure.message : 'Could not load your workspace.') } } catch { /* Retired session feedback is discarded. */ }
    }
    finally { try { if (current()) setLoading(false) } catch { /* Private state cannot reopen after sign-out. */ } }
  }, [])
  const refresh = useCallback((returnFocus?: HTMLElement): Promise<void> => {
    if (refreshInFlight.current) return refreshInFlight.current
    const guard = browserSessionGuard()
    const run = async () => {
      const approved = await (navigationWork?.requestRefresh(returnFocus) ?? Promise.resolve(true))
      if (!approved || !mounted.current) return
      try {
        guard()
        invalidateBrowserEntities()
        await loadWorkspace()
        guard()
        await refreshCalendarEvents(view === 'calendar' ? vaultId ?? undefined : undefined)
      } catch { /* A retired refresh cannot act in a new session. */ }
    }
    const operation = run().finally(() => { if (refreshInFlight.current === operation) refreshInFlight.current = null })
    refreshInFlight.current = operation
    return operation
  }, [loadWorkspace, navigationWork, vaultId, view])
  useEffect(() => { void loadWorkspace() }, [loadWorkspace])
  useEffect(() => {
    if ((view === 'page' || view === 'canvas') && !entityId) return
    // Overlap active-screen code loading with sync; the authorized render gates remain below.
    void routeLoaders[view]?.().catch(() => undefined)
  }, [view, entityId])
  useEffect(() => {
    if (loading || !vaultId) return
    if (!routeVault) navigate(`/workspace/${vaultId}/hub`, { replace: true })
    else if (routeVault !== vaultId && workspace.vaults.some(vault => vault.id === routeVault)) workspace.setActiveVault(routeVault)
  }, [loading, vaultId, routeVault, navigate, workspace])
  useEffect(() => {
    if (loading || !vaultId || revisitBlocked || (routeVault && routeVault !== vaultId)) return
    const state = useWorkspaceStore.getState()
    if (view === 'page' && entityId) state.setActivePage(entityId)
    else if (view === 'canvas' && entityId) {
      state.setActiveCanvas(entityId)
      void state.loadCanvasContent(entityId).catch(failure => setError(String(failure)))
    } else if (view !== 'synix' && view !== 'canvas') state.setActiveView((view === 'databank' ? 'pages' : view === 'tags' ? 'vault-browser' : view) as WorkspaceView)
    document.title = `${routeLabels[view] ?? 'Workspace'} - Synapse`
  }, [view, entityId, vaultId, loading, routeVault, revisitBlocked])
  useEffect(() => {
    if (!recoveryOwner) return
    let active = true
    let generation = 0
    const { assertCurrent } = browserDraftAuthority(recoveryOwner)
    const update = async () => {
      const request = ++generation
      if (document.visibilityState !== 'visible') return
      setDraftReadState('checking')
      try {
        const values = await listDrafts(recoveryOwner)
        assertCurrent()
        if (active && request === generation) {
          setDrafts(values)
          setDraftReadState('ready')
        }
      } catch {
        if (active && request === generation) {
          setDraftReadState('unavailable')
          setError('Could not read protected recovery drafts.')
        }
      }
    }
    const stop = watchDraftChanges(recoveryOwner, () => { void update() })
    void update()
    return () => { active = false; stop() }
  }, [recoveryOwner])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (drafts.length) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [drafts.length])

  const go = useCallback((next: string, trigger?: HTMLElement) => {
    if (!vaultId) return
    // Safari pointer activation need not focus a button; retain the navigation origin.
    trigger?.focus({ preventScroll: true })
    setMobileNav(false); navigate(`/workspace/${vaultId}/${next}`)
  }, [navigate, vaultId])
  const closeSearch = useCallback(() => {
    setSearch(null)
    const origin = searchOrigin.current
    searchOrigin.current = null
    window.requestAnimationFrame(() => {
      if (origin?.isConnected) origin.focus()
      else searchTrigger.current?.focus()
    })
  }, [])
  const openSearchResult = (next: string, result: SearchResult) => {
    if (!vaultId || !vaultReady) return
    const { query, filters } = useSearchStore.getState()
    const visitKey = crypto.randomUUID(), visits = searchVisits.current
    // History carries only an opaque key. Search text and filters stay in this session's memory.
    visits.set(visitKey, { from: location.key, destination: null, vaultId, target: searchTarget(result), query,
      filters: { ...filters, entityTypes: [...filters.entityTypes] }, verifySession: browserSessionGuard() })
    if (visits.size > 24) {
      const oldest = visits.keys().next().value
      if (oldest) visits.delete(oldest)
    }
    setSearch(null)
    searchOrigin.current = null
    setMobileNav(false)
    navigate('/workspace/' + vaultId + '/' + next, { state: { synapseSearchVisit: visitKey } })
  }
  useEffect(() => {
    const left = previousSearchLocation.current
    previousSearchLocation.current = location
    setSearch(current => current?.locationKey === location.key ? current : null)
    const visits = searchVisits.current
    if (!vaultId || routeVault !== vaultId) { visits.clear(); return }
    const arrivedKey = searchVisitKey(location.state)
    const arrived = arrivedKey && visits.get(arrivedKey)
    if (navigationType === 'PUSH' && arrived && arrived.destination === null
      && arrived.from === left.key && arrived.vaultId === vaultId) {
      arrived.destination = location.key
      document.getElementById('research-main')?.focus({ preventScroll: true })
    }
    const leftKey = searchVisitKey(left.state)
    const visit = leftKey && visits.get(leftKey)
    if (navigationType !== 'POP' || !visit || left.key !== visit.destination
      || location.key !== visit.from || vaultId !== visit.vaultId) return
    try {
      visit.verifySession()
      useSearchStore.getState().restoreSearch(visit.query, visit.filters)
      setSearch({ locationKey: location.key, returnResultKey: searchResultKey(visit.target) })
    } catch {
      visits.clear()
    }
  }, [location, navigationType, routeVault, vaultId])
  useLayoutEffect(() => {
    if (!revisitKey || loading || !vaultId || routeVault !== vaultId) return
    document.getElementById('research-main')?.focus({ preventScroll: true })
    const visit = searchVisits.current.get(revisitKey)
    if (!ownsCloudVault || !visit || visit.destination !== location.key || visit.vaultId !== vaultId) {
      setSearchRevisit({ location, status: 'unavailable' })
      return
    }
    const validation = new AbortController()
    const version = browserSearchVersion()
    const requireCurrent = () => {
      visit.verifySession()
      if (!navigator.onLine || validation.signal.aborted || useWorkspaceStore.getState().activeVaultId !== vaultId
        || document.visibilityState !== 'visible' || version === null || browserSearchVersion() !== version) {
        throw new Error('Search navigation was retired.')
      }
    }
    const makeUnavailable = () => {
      if (validation.signal.aborted) return
      validation.abort()
      setSearchRevisit({ location, status: 'unavailable' })
    }
    const stopWatching = watchBrowserSearchChanges(makeUnavailable)
    const onVisibility = () => { if (document.visibilityState !== 'visible') makeUnavailable() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('offline', makeUnavailable)
    const stopObserving = () => {
      stopWatching()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('offline', makeUnavailable)
    }
    const confirm = async () => {
      try {
        const current = await confirmBrowserSearchTarget(visit.target, visit.query, visit.filters, validation.signal, requireCurrent)
        requireCurrent()
        if (current.entity_type === 'page') useWorkspaceStore.getState().setActivePage(current.entity_id)
        if (current.entity_type === 'block' && current.parent?.entity_type === 'page') {
          useWorkspaceStore.getState().setActivePage(current.parent.entity_id)
        }
        if (current.entity_type === 'quest') useQuestStore.getState().setActiveQuestId(current.entity_id)
        if (current.entity_type === 'calendar_event') useCalendarStore.getState().setActiveEventId(current.entity_id)
        setSearchRevisit({ location, status: 'ready' })
      } catch { makeUnavailable() }
      finally { stopObserving() }
    }
    void confirm()
    return () => { validation.abort(); stopObserving() }
  }, [ownsCloudVault, loading, location, revisitKey, routeVault, vaultId])
  const closeNotifications = useCallback(() => {
    setNotificationsOpen(false)
    window.requestAnimationFrame(() => notificationTrigger.current?.focus())
  }, [])
  useEffect(() => {
    const openEntity = (event: Event) => {
      const route = (event as CustomEvent<{ route?: string }>).detail?.route
      if (route && vaultReady) go(route)
    }
    window.addEventListener('synapse-open-entity', openEntity)
    return () => window.removeEventListener('synapse-open-entity', openEntity)
  }, [go, vaultReady])
  const perform = async (action: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(null)
    try { await action() } catch (failure) { setError(failure instanceof Error ? failure.message : 'The action could not be completed.') }
    finally { setBusy(false) }
  }
  const create = (canvas: boolean) => perform(async () => {
    if (!vaultId) { setVaultOpen(true); return }
    if (canvas) { const created = await workspace.createCanvas(vaultId, null, 'Untitled canvas'); go(`canvas/${created.id}`) }
    else { const page = await workspace.createPage(vaultId, null, 'Untitled'); go(`page/${page.id}`) }
  })
  const openLogout = () => perform(async () => {
    if (!user) return
    const guard = browserSessionGuard()
    let latest: RecoveryDraft[]
    try { latest = await listDrafts(user.id) }
    catch {
      guard()
      setLogoutDraftsUnavailable(true)
      setLogoutReviewError(null)
      setLogoutOpen(true)
      return
    }
    guard()
    setDrafts(latest)
    setLogoutDraftsUnavailable(false)
    setLogoutReviewError(null)
    setLogoutOpen(true)
  })
  const logout = () => perform(async () => {
    if (!user) return
    const guard = browserSessionGuard()
    let latest: RecoveryDraft[]
    try { latest = await listDrafts(user.id) }
    catch {
      guard()
      if (!logoutDraftsUnavailable) {
        setLogoutDraftsUnavailable(true)
        setLogoutReviewError('Recovery storage became unavailable. Review the updated warning and confirm again.')
        return
      }
      await useAuthStore.getState().logout()
      return
    }
    guard()
    const identity = (values: RecoveryDraft[]) => JSON.stringify(values.map(draft => [draft.key, draft.generation ?? draft.savedAt]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
    if (logoutDraftsUnavailable || identity(latest) !== identity(drafts)) {
      setDrafts(latest)
      setLogoutDraftsUnavailable(false)
      setLogoutReviewError('Recovery drafts changed. Review this updated warning and confirm again, or cancel to recover your work.')
      return
    }
    await useAuthStore.getState().logout()
  })
  const documents = (view === 'canvas' ? workspace.canvases : workspace.pages).filter(item => item.vault_id === vaultId && !item.is_deleted && item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const validView = ['hub', 'page', 'canvas', 'pages', 'databank', 'quests', 'calendar', 'inbox', 'tags', 'settings', 'trash', 'knowledge-graph', 'synix', 'help'].includes(view)

  return <div ref={shell} className="research-workspace" style={{ '--navigation-width': `${navWidth}px` } as CSSProperties}>
    <nav aria-label="Skip links"><a className="skip-to-content" href="#research-main">Skip to content</a></nav>
    {mobileNav && <button type="button" className="research-nav-backdrop" aria-label="Close navigation" onClick={() => setMobileNav(false)} />}
    <aside ref={navigationRef} inert={overlayOpen || (narrow && !mobileNav)} className={`research-navigation ${mobileNav ? 'is-open' : ''}`} aria-label="Workspace navigation">
      <div className="research-wordmark"><SynapseMarkIcon size={22} /><span>Synapse</span></div>
      {narrow && <button type="button" className="research-nav-close" aria-label="Close navigation" onClick={closeNavigation}><X size={18} /></button>}
      <div className="research-vault-picker"><Select ariaLabel="Active vault" value={vaultId ?? ''} onValueChange={value => navigate(`/workspace/${value}/hub`)} options={workspace.vaults.map(vault => ({ value: vault.id, label: vault.name }))} placeholder="Choose a vault" /></div>
      <nav>{navigation.map(item => <button key={item.id} type="button" aria-current={(view === item.id || (view === 'page' && item.id === 'pages')) ? 'page' : undefined} onClick={event => go(item.id, event.currentTarget)} disabled={!vaultReady}><item.icon size={18} /><span>{item.label}</span></button>)}</nav>
      <div className="research-nav-recent"><p>Recent pages</p>{vaultReady && !revisitBlocked && workspace.pages.filter(page => page.vault_id === vaultId && !page.is_deleted).slice(-5).reverse().map(page => <button key={page.id} type="button" onClick={event => go(`page/${page.id}`, event.currentTarget)}><FileText size={15} /><span>{page.title}</span></button>)}</div>
      <div className="research-nav-bottom">
        <button type="button" onClick={() => setVaultOpen(true)}><Plus size={17} />New vault</button>
        {ownsCloudVault && <button type="button" onClick={event => go('tags', event.currentTarget)}
          aria-current={view === 'tags' ? 'page' : undefined}><Tag size={17} />Vault tags</button>}
        <button type="button" onClick={event => go('trash', event.currentTarget)} disabled={!vaultReady}><Trash2 size={17} />Trash</button>
        <button type="button" onClick={event => go('settings', event.currentTarget)} disabled={!vaultReady}><Settings size={17} />Settings</button>
        <button type="button" onClick={event => go('help', event.currentTarget)} disabled={!vaultReady} aria-current={view === 'help' ? 'page' : undefined}><CircleHelp size={17} />Help</button>
        <button ref={themeTrigger} type="button" onClick={() => setThemeOpen(true)}><Palette size={17} />Appearance</button>
        <button type="button" disabled={busy} onClick={event => {
          const trigger = event.currentTarget
          void perform(async () => {
            if (!navigationWork || await navigationWork.requestLock(trigger)) await requestBrowserLock()
          })
        }}><Lock size={17} /><span>Lock</span></button>
        <button type="button" disabled={busy} aria-busy={busy} onClick={() => void openLogout()}><LogOut size={17} /><span>{user?.name ?? 'Sign out'}</span></button>
      </div>
      <div role="separator" aria-label="Navigation width" aria-orientation="vertical" aria-valuenow={navWidth} aria-valuemin={200} aria-valuemax={340} tabIndex={0} className="research-resizer" onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setNavWidth(width => Math.max(200, Math.min(340, width + (event.key === 'ArrowRight' ? 10 : -10)))) } }} onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) setNavWidth(Math.max(200, Math.min(340, event.clientX - (shell.current?.getBoundingClientRect().left ?? 0)))) }} />
    </aside>
    <div className="research-content" inert={overlayOpen || (narrow && mobileNav)}>
<header className="research-toolbar">
  <button type="button" className="research-mobile-menu" aria-label="Open navigation" onClick={() => setMobileNav(true)}><Menu size={20} /></button>
  <span>{activeVault?.name ?? 'Workspace'}</span><span aria-hidden="true">/</span>
  <strong title={routeLabels[view] ?? 'Workspace'}>{routeLabels[view] ?? 'Workspace'}</strong>
  <div className="research-toolbar-actions">
    <FeedbackWidget placement="toolbar" />
    {vaultReady && vaultId && user?.id && <FocusTool key={`${user.id}:${vaultId}`} userId={user.id} vaultId={vaultId} />}
    <button ref={searchTrigger} type="button" className="research-toolbar-search" aria-label="Search workspace" disabled={!vaultReady} onClick={() => setSearch({ locationKey: location.key, returnResultKey: null })}><Search size={16} /><span>Search</span></button>
    <button ref={notificationTrigger} type="button" className="research-toolbar-notifications" aria-label={unreadNotifications ? `Notifications, ${unreadNotifications} unread` : 'Notifications'} onClick={() => setNotificationsOpen(true)}><Bell size={17} />{unreadNotifications > 0 && <span>{unreadNotifications > 99 ? '99+' : unreadNotifications}</span>}</button>
    {documentKind && exportableDocument && <Tooltip content={exportLabel}>
      <button type="button" aria-label={exportLabel} onClick={event => {
        setExportStarted(null)
        setDocumentExport({ entry: location.key, trigger: event.currentTarget,
          item: { kind: documentKind, id: exportableDocument.id, title: exportableDocument.title || (documentKind === 'page' ? 'Untitled Page' : 'Untitled Canvas') } })
      }}><Download size={17} aria-hidden="true" /></button>
    </Tooltip>}
    <button type="button" aria-label="Refresh workspace" disabled={loading}
      onPointerDown={event => {
        if (event.button !== 0) return
        navigationWork?.cancelPreparedRefresh()
        refreshPointer.current = null
        if (event.pointerType === 'mouse') event.preventDefault()
        else {
          // Pause before blur without cancelling the browser's native touch click.
          navigationWork?.prepareRefresh()
          refreshPointer.current = { id: event.pointerId, cancelled: false }
        }
      }}
      onPointerCancel={event => {
        if (refreshPointer.current?.id === event.pointerId) {
          refreshPointer.current.cancelled = true
          navigationWork?.cancelPreparedRefresh()
        }
      }}
      onPointerUp={event => {
        const press = refreshPointer.current
        if (!press || press.id !== event.pointerId) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
          press.cancelled = true
          navigationWork?.cancelPreparedRefresh()
        }
      }}
      onClick={event => {
        const cancelled = refreshPointer.current?.cancelled
        refreshPointer.current = null
        if (event.detail > 0 && cancelled) return
        void refresh(event.currentTarget); event.currentTarget.focus()
      }}><RefreshCw size={17} /></button>
    {drafts.length > 0 && <Tooltip content={`${drafts.length} recovery draft${drafts.length === 1 ? '' : 's'}`}>
      <button type="button" className="research-toolbar-recovery" aria-label={`${drafts.length} recovery draft${drafts.length === 1 ? '' : 's'}`} onClick={event => openRecovery(event.currentTarget)}>
        <RotateCcw size={17} aria-hidden="true" />
        <span className="research-recovery-label" aria-hidden="true">{drafts.length} recovery draft{drafts.length === 1 ? '' : 's'}</span>
        <span className="research-recovery-count" aria-hidden="true">{drafts.length > 99 ? '99+' : drafts.length}</span>
      </button>
    </Tooltip>}
  </div>
</header>
      {error && <div className="research-error" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError(null)}><X size={16} /></button></div>}
      {exportStarted === location.key && <p className="research-subtitle" role="status">Cloud export download started.</p>}
      <main id="research-main" tabIndex={-1} className="research-main">
{loading ? <div className="research-center" role="status">Loading your workspace...</div> : loadFailed ? <div className="research-empty"><h1>Workspace unavailable</h1><p>Your data has not been loaded. Try again when the connection is available.</p><button type="button" className="research-primary" onClick={() => void refresh()}>Try again</button></div> : routeUnavailable ? <div className="research-empty"><h1>Vault unavailable</h1><p>This vault does not exist or is not available to your account.</p><button type="button" onClick={() => go('hub')}>Return to your workspace</button></div> : routeVault && routeVault !== vaultId ? <div className="research-center" role="status">Opening vault...</div> : !workspace.vaults.length ? <div className="research-empty"><BookOpen size={36} /><h1>Your workspace starts here</h1><p>Create a cloud vault for your notes, plans, and ideas.</p><button type="button" className="research-primary" onClick={() => setVaultOpen(true)}><Plus size={18} />Create vault</button></div> :
        revisitStatus === 'pending' ? <div className="research-center" role="status">Checking Search result…</div> :
        revisitStatus === 'unavailable' ? <div className="research-empty"><h1>Search result unavailable</h1>
          <p>Search again to check whether this result is still available.</p>
          <button type="button" className="research-primary" onClick={() => setSearch({ locationKey: location.key, returnResultKey: null })}>Open Search again</button>
        </div> : <Suspense fallback={<div className="research-center" role="status">Opening...</div>}>
          {!validView && <div className="research-empty"><h1>Page not found</h1><button type="button" onClick={() => go('hub')}>Return home</button></div>}
          {view === 'hub' && vaultId && <ResearchHome vaultId={vaultId} userName={user?.name} busy={busy} onCreatePage={() => { void create(false) }} onCreateCanvas={() => { void create(true) }} onNavigate={go} />}
          {(view === 'pages' || (view === 'canvas' && !entityId)) && <div className="research-library"><div className="research-heading"><div><h1>{view === 'canvas' ? 'Canvases' : 'Pages'}</h1><p className="research-subtitle">{documents.length} {view === 'canvas' ? 'boards' : 'pages'}</p></div><button type="button" className="research-primary" disabled={busy} onClick={() => void create(view === 'canvas')}><Plus size={17} />New {view === 'canvas' ? 'canvas' : 'page'}</button></div><div className="research-search"><Search size={17} /><input ref={librarySearchRef} aria-label={`Search ${view}`} placeholder={`Search ${view}...`} value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); librarySearchRef.current?.focus() }}><X size={16} /></button>}</div><div className="research-document-list">{documents.map(item => <button key={item.id} type="button" onClick={() => go(`${view === 'canvas' ? 'canvas' : 'page'}/${item.id}`)}>{view === 'canvas' ? <SquarePen size={18} /> : <FileText size={18} />}<span>{item.title}</span><small>{new Date(item.updated_at).toLocaleDateString()}</small><ArrowUpRight size={16} /></button>)}{!documents.length && <p className="research-subtitle">{query ? 'No matching items.' : 'Nothing here yet.'}</p>}</div></div>}
          {view === 'databank' && vaultId && activeVault && <Databank vaultId={vaultId} vaultName={activeVault.name}
            isVaultOwner={activeVault.user_id === user?.id}
            collectionId={entityId} viewId={new URLSearchParams(location.search).get('view') ?? undefined} captureId={filingCaptureId}
            archived={new URLSearchParams(location.search).get('archived') === '1'}
            onSetArchived={archived => go(archived ? 'databank?archived=1' : 'databank')}
            onSelect={id => go((id ? 'databank/' + id : 'databank') + (filingCaptureId ? '?capture=' + encodeURIComponent(filingCaptureId) : ''))}
            onFinishFiling={() => go(entityId ? 'databank/' + entityId : 'databank')}
            onOpenCapture={id => go('inbox?capture=' + encodeURIComponent(id))}
            onSelectView={id => {
              if (entityId) go('databank/' + entityId + (id ? '?view=' + encodeURIComponent(id) : ''))
            }}
            onOpenCanvas={async (id, canNavigate) => {
              const guard = browserSessionGuard()
              invalidateBrowserEntities()
              await useWorkspaceStore.getState().loadCanvases(vaultId)
              guard()
              if (canNavigate() && mounted.current && useWorkspaceStore.getState().activeVaultId === vaultId) go('canvas/' + id)
            }}
            onOpenPage={async (id, canNavigate) => {
              const guard = browserSessionGuard()
              invalidateBrowserEntities()
              await useWorkspaceStore.getState().loadPages(vaultId)
              guard()
              if (canNavigate() && mounted.current && useWorkspaceStore.getState().activeVaultId === vaultId) go('page/' + id)
            }} />}
          {view === 'page' && entityId && <PageEditor recoveredVersionForm={versionForm?.userId === user?.id ? versionForm : null}
            onVersionFormClosed={draft => setVersionForm(current => current?.key === draft.key && current.generation === draft.generation ? null : current)} />}{view === 'canvas' && entityId && <CanvasEditor />}
          {view === 'tags' && (ownsCloudVault && vaultId ? <VaultTags key={vaultId} vaultId={vaultId} onSearch={(tagId, origin) => {
            searchOrigin.current = origin
            const filters = useSearchStore.getState()
            filters.clearFilters(); filters.setQuery(''); filters.setTagId(tagId, vaultId)
            setSearch({ locationKey: location.key, returnResultKey: null })
          }} /> : <p className="research-center">Vault tags are unavailable in this workspace.</p>)}
          {view === 'quests' && <Quests key={questScope} initialScope={questScope} />}{view === 'calendar' && <Calendar />}{view === 'inbox' && <Capture />}
          {view === 'settings' && <SettingsScreen browserSync={browserSync} />}{view === 'trash' && <Trash />}
          {view === 'knowledge-graph' && vaultId && <Graph entityType="page" entityId="" vaultId={vaultId} />}{view === 'synix' &&
            <Synix embedded connectedForm={connectedForm} onConnectedFormOpened={() => setConnectedForm(null)} />}
          {view === 'help' && <Help browserMode onNavigate={go} />}
        </Suspense>}
      </main>
    </div>
    <QuestUndoHost />
    <Dialog.Root open={themeOpen} onOpenChange={setThemeOpen}><Dialog.Portal><Dialog.Overlay className="research-overlay" /><Dialog.Content className="research-dialog research-theme-dialog" onCloseAutoFocus={event => {
      event.preventDefault()
      requestAnimationFrame(() => themeTrigger.current?.focus({ preventScroll: true }))
    }}><Dialog.Title className="sr-only">Appearance</Dialog.Title><Dialog.Description className="sr-only">Choose a color mode and accent.</Dialog.Description><ThemePicker onClose={() => setThemeOpen(false)} /></Dialog.Content></Dialog.Portal></Dialog.Root>
    <Dialog.Root open={vaultOpen} onOpenChange={open => { if (!busy) setVaultOpen(open) }}><Dialog.Portal><Dialog.Overlay className="research-overlay" /><Dialog.Content className="research-dialog"><Dialog.Title>Create a vault</Dialog.Title><Dialog.Description>A cloud workspace for your notes, plans, and canvases.</Dialog.Description><form noValidate onSubmit={event => { event.preventDefault(); if (!vaultName.trim()) return; void perform(async () => { await workspace.createVault(vaultName.trim(), 'cloud'); setVaultName(''); setVaultOpen(false); await refresh() }) }}><label htmlFor="vault-name">Vault name</label><input id="vault-name" maxLength={120} value={vaultName} onChange={event => setVaultName(event.target.value)} autoComplete="off" /><div className="research-dialog-actions"><Dialog.Close asChild><button type="button" disabled={busy}>Cancel</button></Dialog.Close><button type="submit" className="research-primary" disabled={busy || !vaultName.trim()}>{busy ? 'Creating...' : 'Create vault'}</button></div></form></Dialog.Content></Dialog.Portal></Dialog.Root>
    {showRecovery && <RecoveryDialog restoreFocus={() => {
      if (focusRecoveredQuestion.current) {
        focusRecoveredQuestion.current = false
        requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.synix-composer textarea')?.focus({ preventScroll: true }))
      } else if (focusRecoveredVersion.current) {
        focusRecoveredVersion.current = false
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-version-title]')?.focus({ preventScroll: true }))
      } else (recovery.trigger.isConnected ? recovery.trigger : document.getElementById('research-main'))?.focus()
    }} drafts={scopedRecoveryVault ? groupsFor(scopedRecoveryVault.id).flat() : drafts} listState={recovery.vaultId ? draftReadState : 'ready'} vaultNames={Object.fromEntries(workspace.vaults.map(vault => [vault.id, vault.name]))} onClose={() => setRecovery(null)} onSaved={async () => {
      // Close the completed review before the shared refresh decision takes focus.
      if (navigationWork?.snapshot().length) setRecovery(null)
      await refresh()
    }} onTrash={(id, target) => { setRecovery(null); navigate(target === 'quests' ? `/workspace/${id}/quests?scope=trash` : `/workspace/${id}/trash`) }} onSynixRecovered={(response, draft) => {
      useSynixStore.getState().showRecoveredAgent(response, draft.vaultId)
      setRecovery(null); navigate(`/workspace/${draft.vaultId}/synix`)
    }} onSynixPromptRecovered={async draft => {
      const guard = browserSessionGuard()
      // Resume explicitly keeps open edits locally; it never submits them.
      await navigationWork?.keep()
      guard()
      await inspectSynixPrompt(draft)
      guard()
      if (!mounted.current || useSynixStore.getState().isStreaming) throw new Error('Wait for the current response before reopening this question.')
      useSynixStore.setState({ recoveredPrompt: draft })
      // Routing owns vault selection. The mounted panel resumes history in that scope.
      navigate(`/workspace/${draft.vaultId}/synix`)
      focusRecoveredQuestion.current = true
      setRecovery(null)
    }} onConnectedFormRecovered={async draft => {
      const guard = browserSessionGuard()
      await navigationWork?.keep()
      guard()
      const current = await inspectConnectedForm(draft)
      guard()
      if (!mounted.current) return
      setConnectedForm(current)
      navigate(`/workspace/${current.vaultId}/synix`)
      setRecovery(null)
    }} onVersionTitleRecovered={async draft => {
      const guard = browserSessionGuard()
      await navigationWork?.keep()
      guard()
      const review = await inspectPageVersionForm(draft)
      guard()
      if (!mounted.current || review.pending) throw new Error('Review the submitted snapshot before resuming this title.')
      setVersionForm(draft)
      navigate(`/workspace/${draft.vaultId}/page/${review.form.pageId}`)
      focusRecoveredVersion.current = true
      setRecovery(null)
    }} />}
    {searchOpen && vaultReady && vaultId && <ResearchSearchDialog key={location.key} vaultId={vaultId} returnResultKey={search?.returnResultKey ?? null} onClose={closeSearch} onNavigate={openSearchResult} />}
    {notificationsOpen && <NotificationCenter onClose={closeNotifications} onNavigate={go} />}
    {documentExport?.entry === location.key && activeVault && documentKind === documentExport.item.kind
      && exportableDocument?.id === documentExport.item.id &&
      <CloudExportDialog vaultId={activeVault.id} vaultName={activeVault.name} allowWholeVault={false} savedDocumentOnly
        choices={[documentExport.item]} initial={documentExport.item} trigger={documentExport.trigger}
        onClose={() => setDocumentExport(null)}
        onSaved={() => { setDocumentExport(null); setExportStarted(location.key) }} />}
    {logoutOpen && <ConfirmDialog title="Sign out?" body={[logoutDraftsUnavailable ? 'Recovery drafts could not be checked. Signing out will close this workspace and attempt to clear your drafts. If cleanup fails, clear site data before using a shared device.' : drafts.length ? `${drafts.length} recovery draft${drafts.length === 1 ? '' : 's'} on this browser will be discarded. Cancel to recover your work first.` : 'You can sign in again to reopen your cloud workspace.', logoutReviewError].filter(Boolean).join(' ')} confirmLabel="Sign out" isBusy={busy} onCancel={() => setLogoutOpen(false)} onConfirm={() => void logout()} />}
  </div>
}
