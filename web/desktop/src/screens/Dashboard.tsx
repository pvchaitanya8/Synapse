import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import Sidebar from '../components/Sidebar'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useSynixStore } from '../store/synixStore'
import { useAuthStore } from '../store/authStore'
import { useQuestStore } from '../store/questStore'
import { useCaptureStore } from '../store/captureStore'
import { useCalendarStore } from '../store/calendarStore'
import { useNotificationStore } from '../store/notificationStore'
import { useSettingsStore } from '../store/settingsStore'
import { usePrefersReducedMotion } from '../hooks/usePrefersReducedMotion'
import { useNativeCaptureNavigation } from '../hooks/useNativeCaptureNavigation'
import {
  BellIcon,
  CalendarIcon,
  CanvasIcon,
  ChevronRightIcon,
  CloseIcon,
  GraphIcon,
  InboxIcon,
  LockIcon,
  MaximizeIcon,
  MinimizeIcon,
  PageIcon,
  QuestsIcon,
  SettingsIcon,
  SparklesIcon,
  SynapseMarkIcon,
  VaultIcon,
  WarningTriangleIcon,
} from '../components/icons'
import type { Quest } from '../types/workspace'
import type { WorkspaceView } from '../store/workspaceStore'

const CalendarView = lazy(() => import('./CalendarView'))
const CanvasEditor = lazy(() => import('../components/CanvasEditor').then((module) => ({ default: module.CanvasEditor })))
const FirstVaultWizard = lazy(() => import('../components/FirstVaultWizard'))
const FolderBrowser = lazy(() => import('./FolderBrowser'))
const HelpScreen = lazy(() => import('./HelpScreen'))
const InboxView = lazy(() => import('./InboxView'))
const ModelSetupWizard = lazy(() => import('../components/ModelSetupWizard'))
const NotificationCenter = lazy(() => import('../components/NotificationCenter'))
const PageEditor = lazy(() => import('../components/PageEditor'))
const QuestsView = lazy(() => import('./QuestsView'))
const SettingsScreen = lazy(() => import('./SettingsScreen'))
const SynixChatPanel = lazy(() => import('../components/SynixChatPanel'))
const TrashView = lazy(() => import('./TrashView'))
const VaultBrowserScreen = lazy(() => import('./VaultBrowserScreen'))
const KnowledgeGraphPanel = lazy(() => import('../components/KnowledgeGraphPanel'))

interface ModuleCard {
  id: string
  label: string
  icon: ReactNode
  stat: string
  onClick: () => void
}

function formatDueDate(date: string): string {
  return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function priorityDotClass(priority: Quest['priority']): string {
  if (priority === 'high' || priority === 'urgent') return 'bg-[var(--color-danger)]'
  if (priority === 'medium') return 'bg-[var(--color-warning)]'
  if (priority === 'low') return 'bg-[var(--accent-blue-bright)]'
  return 'bg-[var(--text-muted)]'
}

function todayRange(todayIso: string): { start: string; end: string } {
  return {
    start: `${todayIso}T00:00:00.000Z`,
    end: `${todayIso}T23:59:59.999Z`,
  }
}

function viewLabel(view: WorkspaceView): string {
  const labels: Record<WorkspaceView, string> = {
    hub: 'Hub',
    pages: 'Pages',
    quests: 'Quests',
    calendar: 'Chrono',
    inbox: 'Inbox',
    settings: 'Settings',
    'vault-browser': 'Data Bank',
    'knowledge-graph': 'Neural Map',
    trash: 'Trash',
    help: 'Help',
  }
  return labels[view]
}

const workspaceViews: readonly WorkspaceView[] = [
  'hub',
  'pages',
  'quests',
  'calendar',
  'inbox',
  'settings',
  'vault-browser',
  'knowledge-graph',
  'trash',
  'help',
]

function isWorkspaceView(value: string | null): value is WorkspaceView {
  return workspaceViews.includes(value as WorkspaceView)
}

function ShellStatusBanner({
  isOffline,
  error,
  isRetrying,
  onRetry,
}: {
  isOffline: boolean
  error: string | null
  isRetrying: boolean
  onRetry: () => void
}) {
  if (!isOffline && !error) return null

  return (
    <div className="relative z-30 flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--color-warning)_12%,var(--bg-surface-1))] px-4 py-2 text-sm text-[var(--text-primary)]">
      <div className="flex min-w-0 items-center gap-2">
        <WarningTriangleIcon size={16} className="shrink-0 text-[var(--color-warning)]" />
        <span className="truncate">
          {error ?? 'You appear to be offline. Synapse will keep local shell navigation available.'}
        </span>
      </div>
      {error && (
        <button
          type="button"
          onClick={onRetry}
          disabled={isRetrying}
          className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-1 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-2)] disabled:opacity-60"
        >
          {isRetrying ? 'Retrying...' : 'Retry'}
        </button>
      )}
    </div>
  )
}

function ShellLoadingSkeleton({ message }: { message: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] text-[var(--accent-blue-bright)] shadow-[var(--glow-blue)]">
        <VaultIcon size={32} />
      </div>
      <div>
        <h1 className="font-ui text-lg font-semibold text-[var(--text-primary)]">{message}</h1>
        <p className="mt-2 max-w-sm text-sm leading-6 text-[var(--text-muted)]">
          Preparing the workspace shell and vault index.
        </p>
      </div>
      <div className="grid w-full max-w-md grid-cols-3 gap-3" aria-hidden="true">
        {[0, 1, 2].map((item) => (
          <div key={item} className="h-20 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] opacity-70" />
        ))}
      </div>
    </div>
  )
}

function ModuleSuspenseFallback({ label = 'Loading module' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-full min-h-64 w-full items-center justify-center bg-[var(--bg-base)] px-6 text-[var(--text-secondary)]"
    >
      <div className="flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-5 py-4 shadow-[var(--shadow-card)]">
        <span
          aria-hidden="true"
          className="h-5 w-5 animate-spin rounded-full border border-[var(--border-subtle)] border-t-[var(--accent-blue-bright)]"
        />
        <span className="text-sm font-medium">{label}</span>
      </div>
    </div>
  )
}

function OverlaySuspenseFallback({ label }: { label: string }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[color-mix(in_oklab,var(--bg-void)_72%,transparent)] p-6">
      <ModuleSuspenseFallback label={label} />
    </div>
  )
}

export default function Dashboard() {
  useNativeCaptureNavigation()
  const activeView = useWorkspaceStore((state) => state.activeView)
  const activePageId = useWorkspaceStore((state) => state.activePageId)
  const activeCanvasId = useWorkspaceStore((state) => state.activeCanvasId)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeFolderId = useWorkspaceStore((state) => state.activeFolderId)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const isVaultsLoaded = useWorkspaceStore((state) => state.isVaultsLoaded)
  const folders = useWorkspaceStore((state) => state.folders)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const loadVaults = useWorkspaceStore((state) => state.loadVaults)
  const setActiveVault = useWorkspaceStore((state) => state.setActiveVault)
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  const initEventListeners = useSynixStore((state) => state.initEventListeners)
  const isChatOpen = useSynixStore((state) => state.isChatOpen)
  const setChatOpen = useSynixStore((state) => state.setChatOpen)
  const user = useAuthStore((state) => state.user)
  const setLocked = useAuthStore((state) => state.setLocked)
  const quests = useQuestStore((state) => state.quests)
  const loadQuests = useQuestStore((state) => state.loadQuests)
  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const events = useCalendarStore((state) => state.events)
  const loadEventsForRange = useCalendarStore((state) => state.loadEventsForRange)
  const unreadNotificationCount = useNotificationStore((state) => state.unreadCount)
  const reduceMotion = useSettingsStore((state) => state.reduceMotion)
  const defaultLandingView = useSettingsStore((state) => state.defaultLandingView)
  const prefersReducedMotion = usePrefersReducedMotion()

  const [showWizard, setShowWizard] = useState(false)
  const [wizardDismissed, setWizardDismissed] = useState(false)
  const [showNotifications, setShowNotifications] = useState(false)
  const [isFirstVaultWizardActive, setIsFirstVaultWizardActive] = useState(false)
  const [vaultLoadError, setVaultLoadError] = useState<string | null>(null)
  const [isRetryingVaultLoad, setIsRetryingVaultLoad] = useState(false)
  const [isOffline, setIsOffline] = useState(() => (typeof navigator === 'undefined' ? false : !navigator.onLine))
  const hasAppliedLandingViewRef = useRef(false)

  const todayIso = new Date().toISOString().split('T')[0] ?? ''
  const activeVault = useMemo(
    () => vaults.find((vault) => vault.id === activeVaultId),
    [vaults, activeVaultId],
  )
  const activePage = useMemo(
    () => pages.find((page) => page.id === activePageId),
    [pages, activePageId],
  )
  const activeCanvas = useMemo(
    () => canvases.find((canvas) => canvas.id === activeCanvasId),
    [canvases, activeCanvasId],
  )
  const activeFolder = useMemo(() => {
    const folderId = activePage?.folder_id ?? activeCanvas?.folder_id ?? activeFolderId
    return folders.find((folder) => folder.id === folderId)
  }, [folders, activePage, activeCanvas, activeFolderId])
  const vaultPages = useMemo(
    () => pages.filter((page) => !page.is_deleted && page.vault_id === activeVaultId),
    [pages, activeVaultId],
  )
  const vaultCanvases = useMemo(
    () => canvases.filter((canvas) => !canvas.is_deleted && canvas.vault_id === activeVaultId),
    [canvases, activeVaultId],
  )
  const activeQuests = useMemo(
    () => quests.filter((quest) => !quest.is_deleted && quest.status !== 'done' && quest.vault_id === activeVaultId),
    [quests, activeVaultId],
  )
  const todayEvents = useMemo(
    () => events.filter((event) => !event.is_deleted && event.vault_id === activeVaultId && event.start_time.startsWith(todayIso)),
    [events, activeVaultId, todayIso],
  )
  const inboxCount = useMemo(
    () => activeVault?.vault_type === 'cloud' ? captures.filter((capture) => !capture.is_deleted && !capture.archived_at
      && !capture.is_triaged && capture.vault_id === activeVaultId && capture.user_id === user?.id).length : 0,
    [activeVault?.vault_type, activeVaultId, captures, user?.id],
  )
  const visibleQuests = useMemo(
    () =>
      [...activeQuests]
        .sort((a, b) => {
          if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date)
          if (a.due_date) return -1
          if (b.due_date) return 1
          return a.updated_at.localeCompare(b.updated_at)
        })
        .slice(0, 5),
    [activeQuests],
  )

  const pageCount = vaultPages.length
  const activeQuestCount = activeQuests.length
  const todayEventCount = todayEvents.length
  const transitionKey = `${activeView}-${activePageId ?? ''}-${activeCanvasId ?? ''}`
  const breadcrumbs = useMemo(() => {
    const items: string[] = []
    if (activeVault) items.push(activeVault.name)
    if (activeFolder) items.push(activeFolder.name)
    if (activePage) items.push(activePage.title)
    else if (activeCanvas) items.push(activeCanvas.title)
    else if (activeView !== 'hub') items.push(viewLabel(activeView))
    return items.length > 0 ? items : [viewLabel(activeView)]
  }, [activeVault, activeFolder, activePage, activeCanvas, activeView])

  const refreshVaults = useCallback(async () => {
    setIsRetryingVaultLoad(true)
    setVaultLoadError(null)
    try {
      await loadVaults()
    } catch (error) {
      const detail = error instanceof Error && error.message ? ` ${error.message}` : ''
      setVaultLoadError(`Could not finish loading the workspace.${detail}`)
    } finally {
      setIsRetryingVaultLoad(false)
    }
  }, [loadVaults])

  useEffect(() => {
    invoke<Array<{ id: string; status: string }>>('check_model_status')
      .then((models) => {
        const gemma = models.find((model) => model.id === 'gemma-4')
        if (gemma && gemma.status !== 'ready') {
          setShowWizard(true)
        }
      })
      .catch((error) => {
        console.warn('Model status check failed', error)
      })
  }, [])

  useEffect(() => {
    void refreshVaults()
  }, [refreshVaults])

  useEffect(() => {
    if (hasAppliedLandingViewRef.current) return
    hasAppliedLandingViewRef.current = true

    if (defaultLandingView === 'hub') {
      setActiveView('hub')
      return
    }

    const storedView = window.localStorage.getItem('synapse-last-workspace-view')
    if (isWorkspaceView(storedView) && storedView !== 'pages') {
      setActiveView(storedView)
    }
  }, [defaultLandingView, setActiveView])

  useEffect(() => {
    if (defaultLandingView !== 'last-used' || activeView === 'pages') return
    window.localStorage.setItem('synapse-last-workspace-view', activeView)
  }, [activeView, defaultLandingView])

  useEffect(() => {
    const handleOnline = () => setIsOffline(false)
    const handleOffline = () => setIsOffline(true)

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  useEffect(() => {
    if (isVaultsLoaded && vaults.length === 0) {
      setIsFirstVaultWizardActive(true)
    }
  }, [isVaultsLoaded, vaults.length])

  useEffect(() => {
    if (!activeVaultId) return
    const { start, end } = todayRange(todayIso)
    void Promise.all([
      loadQuests(activeVaultId),
      activeVault?.vault_type === 'cloud' ? loadCaptures() : Promise.resolve(),
      loadEventsForRange(activeVaultId, start, end),
    ]).catch((error) => {
      console.warn('Shell module summary load failed', error)
    })
  }, [activeVaultId, activeVault?.vault_type, todayIso, loadQuests, loadCaptures, loadEventsForRange])

  useEffect(() => {
    initEventListeners()
  }, [initEventListeners])

  const lockApp = async () => {
    try {
      await invoke('lock_app')
      setLocked()
    } catch {
      // Lock failure is non-fatal; the user remains authenticated.
    }
  }

  const moduleCards: ModuleCard[] = [
    {
      id: 'data-bank',
      label: 'DATA BANK',
      icon: <PageIcon size={24} />,
      stat: `${vaultPages.length} pages`,
      onClick: () => setActiveView('vault-browser'),
    },
    {
      id: 'quests',
      label: 'QUESTS',
      icon: <QuestsIcon size={24} />,
      stat: `${activeQuests.length} active`,
      onClick: () => setActiveView('quests'),
    },
    {
      id: 'chrono',
      label: 'CHRONO',
      icon: <CalendarIcon size={24} />,
      stat: `${todayEvents.length} today`,
      onClick: () => setActiveView('calendar'),
    },
    {
      id: 'neural-map',
      label: 'NEURAL MAP',
      icon: <GraphIcon size={24} />,
      stat: `${vaultPages.length + vaultCanvases.length} nodes`,
      onClick: () => setActiveView('knowledge-graph'),
    },
    {
      id: 'canvas',
      label: 'CANVAS',
      icon: <CanvasIcon size={24} />,
      stat: `${vaultCanvases.length} boards`,
      onClick: () => setActiveView('vault-browser'),
    },
    {
      id: 'inbox',
      label: 'INBOX',
      icon: <InboxIcon size={24} />,
      stat: inboxCount > 0 ? `${inboxCount} untriaged` : 'Clear',
      onClick: () => setActiveView('inbox'),
    },
  ]

  const isHubMode = activeView === 'hub' && !activePageId && !activeCanvasId
  const shouldReduceMotion = reduceMotion || prefersReducedMotion
  const clockwiseOrbitStyle = shouldReduceMotion
    ? { transformOrigin: '50% 55%' }
    : { transformOrigin: '50% 55%', animation: 'rotateArcClockwise 20s linear infinite' }
  const counterOrbitStyle = shouldReduceMotion
    ? { transformOrigin: '50% 55%' }
    : { transformOrigin: '50% 55%', animation: 'rotateArcCounter 20s linear infinite' }

  if (!isVaultsLoaded && !vaultLoadError) {
    return (
      <div className="flex h-screen bg-[var(--bg-base)] text-[var(--text-primary)]">
        <Sidebar />
        <main id="main-content" className="min-w-0 flex-1 overflow-hidden" role="main" aria-label="Loading workspace" tabIndex={-1}>
          <ShellLoadingSkeleton message="Loading your workspace" />
        </main>
      </div>
    )
  }

  if (!isVaultsLoaded && vaultLoadError) {
    return (
      <div className="flex h-screen bg-[var(--bg-base)] text-[var(--text-primary)]">
        <Sidebar />
        <main id="main-content" className="min-w-0 flex-1 overflow-hidden" role="main" aria-label="Workspace load error" tabIndex={-1}>
          <div className="flex h-full flex-col">
            <ShellStatusBanner isOffline={isOffline} error={vaultLoadError} isRetrying={isRetryingVaultLoad} onRetry={() => void refreshVaults()} />
            <ShellLoadingSkeleton message="Workspace unavailable" />
          </div>
        </main>
      </div>
    )
  }

  if (isFirstVaultWizardActive) {
    return (
      <div className="flex h-screen bg-[var(--bg-base)] text-[var(--text-primary)]">
        <Sidebar />
        <main id="main-content" className="min-w-0 flex-1 overflow-hidden" role="main" aria-label="Create your first vault" tabIndex={-1}>
          <Suspense fallback={<ModuleSuspenseFallback label="Loading vault setup" />}>
            <FirstVaultWizard
              onComplete={(vaultId) => {
                setIsFirstVaultWizardActive(false)
                setActiveVault(vaultId)
                setActiveView('vault-browser')
              }}
            />
          </Suspense>
        </main>
      </div>
    )
  }

  if (isHubMode) {
    return (
      <div className="relative flex h-screen w-full flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
        <svg
          className="pointer-events-none absolute inset-0 z-0 h-full w-full opacity-15"
          aria-hidden="true"
        >
          {!shouldReduceMotion && (
            <style>
              {`
                @keyframes rotateArcClockwise { to { transform: rotate(360deg); } }
                @keyframes rotateArcCounter { to { transform: rotate(-360deg); } }
              `}
            </style>
          )}
          <g style={clockwiseOrbitStyle}>
            <ellipse
              cx="50%"
              cy="55%"
              rx="45%"
              ry="65%"
              stroke="var(--accent-blue-bright)"
              strokeWidth={3}
              fill="none"
              strokeDasharray="70% 30%"
              filter="blur(1px)"
            />
          </g>
          <g style={counterOrbitStyle}>
            <ellipse
              cx="50%"
              cy="55%"
              rx="65%"
              ry="45%"
              stroke="var(--accent-blue-bright)"
              strokeWidth={3}
              fill="none"
              strokeDasharray="70% 30%"
              filter="blur(1px)"
            />
          </g>
        </svg>

        <div
          data-tauri-drag-region
          className="relative z-20 flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4"
        >
          <button
            onClick={() => setActiveView('hub')}
            className="flex items-center gap-2 text-[var(--accent-blue-bright)] transition-opacity hover:opacity-80"
            aria-label="Go to Synapse home"
          >
            <SynapseMarkIcon size={20} />
            <span className="font-display text-xl select-none">Synapse</span>
          </button>

          <div className="flex items-center gap-1" role="toolbar" aria-label="Window controls and global actions">
            <button
              onClick={() => setShowNotifications(true)}
              aria-label="Notifications"
              className="relative flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <BellIcon size={16} />
              {unreadNotificationCount > 0 && (
                <span className="absolute -right-1 -top-1 flex min-w-5 items-center justify-center rounded-[var(--radius-pill)] bg-[var(--color-danger)] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[var(--text-primary)]">
                  {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                </span>
              )}
            </button>
            <button
              onClick={() => void lockApp()}
              aria-label="Lock application"
              className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <LockIcon size={16} />
            </button>
            <button
              onClick={() => setActiveView('settings')}
              aria-label="Settings"
              className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <SettingsIcon size={16} />
            </button>

            <div className="mx-2 h-4 w-px bg-[var(--text-muted)] opacity-40" aria-hidden="true" />

            <button
              onClick={() => void getCurrentWindow().minimize()}
              aria-label="Minimize window"
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <MinimizeIcon size={14} />
            </button>
            <button
              onClick={() => void getCurrentWindow().toggleMaximize()}
              aria-label="Maximize window"
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <MaximizeIcon size={14} />
            </button>
            <button
              onClick={() => void getCurrentWindow().close()}
              aria-label="Close window"
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--color-danger)]"
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        <ShellStatusBanner isOffline={isOffline} error={vaultLoadError} isRetrying={isRetryingVaultLoad} onRetry={() => void refreshVaults()} />

        <main
          id="main-content"
          className="relative z-10 flex min-h-0 flex-1 gap-6 overflow-hidden p-6"
          role="main"
          aria-label="Synapse hub"
          tabIndex={-1}
        >
          <div className="panel-card flex h-full w-[24%] min-w-[280px] flex-col rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[color-mix(in_oklab,var(--bg-surface-1)_80%,transparent)] backdrop-blur">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] p-4">
              <span className="font-mono text-xs tracking-[3px] text-[var(--text-muted)]">QUESTS</span>
              <button
                onClick={() => setActiveView('quests')}
                className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent-blue-node)] text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-blue-bright)]"
                aria-label="Open quests"
              >
                <QuestsIcon size={14} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {visibleQuests.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-[var(--text-muted)]">
                  <QuestsIcon size={22} />
                  <span>No active quests</span>
                </div>
              ) : (
                visibleQuests.map((quest) => (
                  <button
                    key={quest.id}
                    className="group flex w-full cursor-pointer items-center gap-3 rounded-[var(--radius-md)] p-2 text-left transition-colors hover:bg-[var(--bg-surface-2)]"
                    onClick={() => setActiveView('quests')}
                  >
                    <div className={`h-2 w-2 shrink-0 rounded-full ${priorityDotClass(quest.priority)}`} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm text-[var(--text-primary)]">{quest.title}</div>
                      {quest.due_date && (
                        <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                          Due {formatDueDate(quest.due_date)}
                        </div>
                      )}
                    </div>
                    <QuestsIcon size={12} className="shrink-0 opacity-0 transition-opacity group-hover:opacity-40" />
                  </button>
                ))
              )}
            </div>
            <div className="flex items-center justify-between border-t border-[var(--border-subtle)] p-4">
              <div className="flex items-center gap-2">
                <div className="h-2 w-2 rounded-full bg-[var(--color-success)] shadow-[0_0_8px_var(--color-success)]" />
                <span className="font-mono text-xs text-[var(--text-secondary)]">Online</span>
              </div>
              <span className="font-mono text-xs text-[var(--text-secondary)]">{activeQuestCount} active</span>
            </div>
          </div>

          <div className="relative flex flex-1 flex-col items-center justify-center">
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
              <svg width="600" height="600" className="opacity-60" viewBox="0 0 600 600">
                <circle cx="300" cy="300" r="180" stroke="var(--accent-blue-deep)" strokeWidth="1" fill="none" />
                <circle cx="300" cy="300" r="260" stroke="var(--accent-blue-deep)" strokeWidth="1" fill="none" strokeDasharray="10 16" />
              </svg>
            </div>

            <div className={`relative z-10 mb-6 flex h-[140px] w-[140px] items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-1)] shadow-[var(--glow-blue)] ${shouldReduceMotion ? '' : 'animate-breathing-glow'}`}>
              <div className="flex h-32 w-32 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-5xl font-bold text-[var(--text-primary)]">
                {(user?.name || 'U').charAt(0).toUpperCase()}
              </div>
            </div>

            <div className="z-10 text-center">
              <h1 className="font-ui text-lg text-[var(--text-primary)]">{user?.name || 'User'}</h1>
              <p className="mt-1 font-ui text-xs text-[var(--text-muted)]">Vault activity at a glance</p>
            </div>

            <div className="z-10 mt-6 flex items-center gap-6">
              <div className="flex flex-col items-center">
                <span className="font-mono text-xl font-bold text-[var(--text-primary)]">{pageCount}</span>
                <span className="font-mono text-[10px] uppercase tracking-[2px] text-[var(--text-muted)]">Pages</span>
              </div>
              <div className="h-6 w-px bg-[var(--text-muted)] opacity-40" />
              <div className="flex flex-col items-center">
                <span className="font-mono text-xl font-bold text-[var(--text-primary)]">{activeQuestCount}</span>
                <span className="font-mono text-[10px] uppercase tracking-[2px] text-[var(--text-muted)]">Active Quests</span>
              </div>
              <div className="h-6 w-px bg-[var(--text-muted)] opacity-40" />
              <div className="flex flex-col items-center">
                <span className="font-mono text-xl font-bold text-[var(--text-primary)]">{todayEventCount}</span>
                <span className="font-mono text-[10px] uppercase tracking-[2px] text-[var(--text-muted)]">Events Today</span>
              </div>
            </div>

            <div className="z-10 mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                onClick={() => setActiveView('vault-browser')}
                className="flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
              >
                <PageIcon size={12} /> New Page
              </button>
              <button
                onClick={() => setActiveView('quests')}
                className="flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
              >
                <QuestsIcon size={12} /> New Quest
              </button>
              <button
                onClick={() => setActiveView('calendar')}
                className="flex items-center gap-1.5 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
              >
                <CalendarIcon size={12} /> New Event
              </button>
            </div>

            <div className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2">
              <button
                onClick={() => setChatOpen(true)}
                className="flex items-center gap-2 rounded-[var(--radius-pill)] px-4 py-2 transition-colors hover:bg-[var(--bg-surface-2)]"
              >
                <span className="text-[var(--text-muted)]">Hey {user?.name || 'User'}, need any help?</span>
                <SparklesIcon size={18} className="text-[var(--accent-blue-bright)]" />
              </button>
            </div>
          </div>

          <div className="panel-card flex h-full w-[24%] min-w-[280px] flex-col rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[color-mix(in_oklab,var(--bg-surface-1)_80%,transparent)] p-4 backdrop-blur">
            <span className="mb-4 font-mono text-xs tracking-[3px] text-[var(--text-muted)]">MODULES</span>
            <div className="grid flex-1 grid-cols-2 gap-2">
              {moduleCards.map((card) => (
                <button
                  key={card.id}
                  onClick={card.onClick}
                  className="flex min-h-[112px] flex-col items-center justify-center gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 text-[var(--text-secondary)] transition-all hover:border-[var(--accent-blue-bright)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)] hover:shadow-[var(--glow-blue)]"
                >
                  <span className="text-[var(--accent-blue-bright)]">{card.icon}</span>
                  <span className="text-center font-mono text-[10px] leading-tight tracking-[2px]">{card.label}</span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">{card.stat}</span>
                </button>
              ))}
            </div>
          </div>
        </main>

        {showWizard && !wizardDismissed && (
          <Suspense fallback={<OverlaySuspenseFallback label="Loading model setup" />}>
            <ModelSetupWizard
              onDismiss={() => setWizardDismissed(true)}
              onReady={() => {
                setShowWizard(false)
                setWizardDismissed(true)
              }}
            />
          </Suspense>
        )}
        {showNotifications && (
          <Suspense fallback={<OverlaySuspenseFallback label="Loading notifications" />}>
            <NotificationCenter onClose={() => setShowNotifications(false)} />
          </Suspense>
        )}
        {isChatOpen && (
          <Suspense fallback={null}>
            <SynixChatPanel />
          </Suspense>
        )}
      </div>
    )
  }

  return (
    <div className="flex h-screen bg-[var(--bg-base)] text-[var(--text-primary)]">
      <Sidebar />
      <div className="flex min-h-0 flex-1 flex-col">
        <ShellStatusBanner isOffline={isOffline} error={vaultLoadError} isRetrying={isRetryingVaultLoad} onRetry={() => void refreshVaults()} />
        {activeView !== 'hub' && (
          <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-void)] px-4 text-xs text-[var(--text-muted)]">
            {breadcrumbs.map((crumb, index) => (
              <span key={`${crumb}-${index}`} className="flex min-w-0 items-center gap-1.5">
                {index > 0 && <ChevronRightIcon size={10} />}
                <span className={`truncate ${index === breadcrumbs.length - 1 ? 'text-[var(--text-secondary)]' : ''}`}>
                  {crumb}
                </span>
              </span>
            ))}
            <button
              type="button"
              onClick={() => setShowNotifications(true)}
              aria-label="Notifications"
              className="relative ml-auto flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <BellIcon size={14} />
              {unreadNotificationCount > 0 && (
                <span className="absolute -right-1 -top-1 flex min-w-5 items-center justify-center rounded-[var(--radius-pill)] bg-[var(--color-danger)] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-[var(--text-primary)]">
                  {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                </span>
              )}
            </button>
          </div>
        )}
        <main id="main-content" className="relative min-h-0 flex-1 overflow-y-auto" role="main" aria-label="Main content" tabIndex={-1}>
          {showWizard && !wizardDismissed && (
            <Suspense fallback={<OverlaySuspenseFallback label="Loading model setup" />}>
              <ModelSetupWizard
                onDismiss={() => setWizardDismissed(true)}
                onReady={() => {
                  setShowWizard(false)
                  setWizardDismissed(true)
                }}
              />
            </Suspense>
          )}
          <div key={transitionKey} className={shouldReduceMotion ? 'h-full w-full' : 'view-enter h-full w-full'}>
            <Suspense fallback={<ModuleSuspenseFallback label={`Loading ${viewLabel(activeView)}`} />}>
              {activeView === 'help' ? (
                <HelpScreen />
              ) : activeView === 'settings' ? (
                <SettingsScreen />
              ) : activeView === 'calendar' ? (
                <CalendarView />
              ) : activeView === 'inbox' ? (
                <InboxView />
              ) : activeView === 'quests' ? (
                <QuestsView />
              ) : activeView === 'vault-browser' ? (
                activeVaultId ? <FolderBrowser /> : <VaultBrowserScreen />
              ) : activeView === 'knowledge-graph' ? (
                activeVaultId ? <KnowledgeGraphPanel entityType="page" entityId="" vaultId={activeVaultId} /> : <VaultBrowserScreen />
              ) : activeView === 'trash' ? (
                <TrashView />
              ) : activePageId ? (
                <div className="mx-auto max-w-3xl px-8 py-6">
                  <PageEditor />
                </div>
              ) : activeCanvasId ? (
                <div className="h-full w-full p-6">
                  <CanvasEditor />
                </div>
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-6 px-6 text-center text-[var(--text-muted)]">
                  <div className="flex flex-col items-center">
                    <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] text-[var(--accent-blue-bright)] shadow-[var(--glow-blue)]">
                      <VaultIcon size={32} />
                    </div>
                    <h2 className="text-lg font-semibold text-[var(--text-primary)]">Your vault is ready</h2>
                    <p className="mt-2 max-w-sm text-sm leading-relaxed">
                      Create a page or canvas to start building your knowledge base.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveView('vault-browser')}
                    className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--accent-blue-bright)] px-4 py-2 text-sm font-medium text-[var(--accent-blue-bright)] transition-colors hover:bg-[var(--accent-surface)]"
                  >
                    <PageIcon size={16} />
                    Open Data Bank
                  </button>
                </div>
              )}
            </Suspense>
          </div>
        </main>
      </div>
      {showNotifications && (
        <Suspense fallback={<OverlaySuspenseFallback label="Loading notifications" />}>
          <NotificationCenter onClose={() => setShowNotifications(false)} />
        </Suspense>
      )}
      {isChatOpen && (
        <Suspense fallback={null}>
          <SynixChatPanel />
        </Suspense>
      )}
    </div>
  )
}
