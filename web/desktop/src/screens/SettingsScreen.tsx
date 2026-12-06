import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import ModeToggle from '../components/ModeToggle'
import NativePinManagement from '../components/NativePinManagement'
import BrowserSyncStatus, { type BrowserSyncScope } from '../components/BrowserSyncStatus'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore, type DefaultLandingView, type TextScale } from '../store/settingsStore'
import AppearanceControls from '../components/AppearanceControls'
import { useSynixStore } from '../store/synixStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { SHORTCUTS, SHORTCUT_CATEGORIES } from '../utils/shortcuts'
import type { SoundProfile } from '../utils/soundEngine'
import { invoke } from '../platform/invoke'
import { announceBrowserLogout, browserRequest, clearBrowserSession } from '../platform/browserSession'
import { clearDrafts, closeDraftDatabase } from '../platform/drafts'
import { resetBrowserData } from '../platform/resetBrowserData'
import { isDesktop, isResearchDesign } from '../platform/runtime'
import NativePageRestoreRecoveryDialog from '../components/NativePageRestoreRecoveryDialog'
import { Button } from '../components/ui/Button'
import Select from '../components/ui/Select'
import Switch from '../components/ui/Switch'
import { Settings, Palette, Sparkles, ShieldCheck, Bell, Lock, RefreshCw, Database, BookOpen, Keyboard, CircleHelp, type LucideIcon } from '../components/ui/icons'

type SettingsCategory =
  | 'general'
  | 'appearance'
  | 'ai'
  | 'privacy'
  | 'notifications'
  | 'security'
  | 'sync'
  | 'storage'
  | 'accessibility'
  | 'shortcuts'
  | 'about'

const CATEGORIES: { id: SettingsCategory; label: string; summary: string; icon: LucideIcon }[] = [
  { id: 'general', label: 'General', summary: 'App mode and language', icon: Settings },
  { id: 'appearance', label: 'Appearance', summary: 'Color mode, accent and motion', icon: Palette },
  { id: 'ai', label: 'AI', summary: 'Synix availability and privacy', icon: Sparkles },
  { id: 'privacy', label: 'Privacy', summary: 'Diagnostics and AI access', icon: ShieldCheck },
  { id: 'notifications', label: 'Notifications', summary: 'Sounds and do not disturb', icon: Bell },
  { id: 'security', label: 'Security', summary: 'Account and device security', icon: Lock },
  { id: 'sync', label: 'Sync', summary: 'Connection and recovery', icon: RefreshCw },
  { id: 'storage', label: 'Storage', summary: 'Browser and device storage', icon: Database },
  { id: 'accessibility', label: 'Accessibility', summary: 'Text, contrast and motion', icon: BookOpen },
  { id: 'shortcuts', label: 'Shortcuts', summary: 'Available keyboard commands', icon: Keyboard },
  { id: 'about', label: 'About', summary: 'App and build information', icon: CircleHelp },
]

const AUTO_LOCK_OPTIONS = [
  { value: 1, label: '1 minute' },
  { value: 5, label: '5 minutes' },
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 0, label: 'Never' },
]

const TEXT_SCALE_OPTIONS: { value: TextScale; label: string }[] = [
  { value: 0.85, label: 'Small' },
  { value: 1.0, label: 'Default' },
  { value: 1.15, label: 'Large' },
  { value: 1.3, label: 'Extra large' },
]

const SOUND_PROFILE_OPTIONS: { value: SoundProfile; label: string }[] = [
  { value: 'digital', label: 'Digital' },
  { value: 'melodic', label: 'Melodic' },
  { value: 'stringed', label: 'Stringed' },
  { value: 'signal', label: 'Signal' },
  { value: 'resonance', label: 'Resonance' },
]

const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? '0.1.1-alpha'
const BUILD_MODE = import.meta.env.MODE ?? 'development'

interface SyncDiagnostics {
  pending_outbox_count: number
  last_sync_cursor: string | null
  conflict_count: number | null
}

interface StorageDiagnostics {
  app_data_bytes: number
  cloud_database_bytes: number
  vault_assets_bytes: number
  tmp_cache_bytes: number
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIndex]}`
}

function formatSyncCursor(cursor: string | null): string {
  if (!cursor) return 'No completed pull cursor yet'
  const [millis] = cursor.split(':')
  const timestamp = Number(millis)
  if (!Number.isFinite(timestamp)) return cursor
  return new Date(timestamp).toLocaleString()
}

function SettingCard({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section className={isResearchDesign() ? 'settings-section' : 'rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-5'}>
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
        <p className="mt-1 text-sm leading-6 text-[var(--text-muted)]">{description}</p>
      </div>
      {children}
    </section>
  )
}

function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string; disabled?: boolean }[]
}) {
  const id = useId()
  return (
    <label htmlFor={id} className="flex flex-col gap-2 text-sm text-[var(--text-secondary)]">
      <span className="font-medium">{label}</span>
      <Select id={id} ariaLabel={label} value={value} onValueChange={onChange} options={options} />
    </label>
  )
}

function GeneralSettings() {
  const autoLockTimeout = useSettingsStore((state) => state.autoLockTimeout)
  const setAutoLockTimeout = useSettingsStore((state) => state.setAutoLockTimeout)
  const locale = useSettingsStore((state) => state.locale)
  const setLocale = useSettingsStore((state) => state.setLocale)
  const defaultLandingView = useSettingsStore((state) => state.defaultLandingView)
  const setDefaultLandingView = useSettingsStore((state) => state.setDefaultLandingView)
  const isLoading = useSettingsStore((state) => state.isLoading)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="App Mode"
        description={isLoading ? 'Saving mode preference...' : 'Choose whether Synix and advanced AI surfaces are available.'}
      >
        <ModeToggle />
      </SettingCard>

      {isDesktop() && <SettingCard
        title="Inactivity Auto-Lock"
        description="Lock this desktop installation after a period of inactivity."
      >
        <SelectField
          label="Lock after"
          value={String(autoLockTimeout)}
          onChange={(value) => setAutoLockTimeout(Number(value))}
          options={AUTO_LOCK_OPTIONS.map((option) => ({ value: String(option.value), label: option.label }))}
        />
      </SettingCard>}

      <SettingCard
        title="Language"
        description="English is currently available."
      >
        <SelectField
          label="Display language"
          value={locale}
          onChange={(value) => setLocale(value === 'en' ? 'en' : 'en')}
          options={[{ value: 'en', label: 'English' }]}
        />
      </SettingCard>

      {isDesktop() && <SettingCard
        title="Default Landing View"
        description="Open the desktop app at Home or return to the last-used workspace view."
      >
        <SelectField
          label="Open Synapse to"
          value={defaultLandingView}
          onChange={(value) => setDefaultLandingView(value as DefaultLandingView)}
          options={[
            { value: 'hub', label: 'Hub' },
            { value: 'last-used', label: 'Last-used view' },
          ]}
        />
      </SettingCard>}
    </div>
  )
}

function AppearanceSettings() {
  const reduceMotion = useSettingsStore((state) => state.reduceMotion)
  const setReduceMotion = useSettingsStore((state) => state.setReduceMotion)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Appearance"
        description="Choose a color mode and accent for this device."
      >
        <AppearanceControls />
      </SettingCard>

      <SettingCard
        title="Reduce Motion"
        description="Limit animation on this device. System reduced-motion preferences are also respected."
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">Limit interface animation</div>
          </div>
          <Switch checked={reduceMotion} onCheckedChange={setReduceMotion} label="Limit interface animation" />
        </div>
      </SettingCard>
    </div>
  )
}

function StatusPill({ tone, children }: { tone: 'ready' | 'warning' | 'muted'; children: ReactNode }) {
  const classes =
    tone === 'ready'
      ? 'border-[var(--color-success)] bg-[color-mix(in_oklab,var(--color-success)_12%,transparent)] text-[var(--color-success)]'
      : tone === 'warning'
        ? 'border-[var(--color-warning)] bg-[color-mix(in_oklab,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]'
        : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-muted)]'

  return (
    <span className={`inline-flex rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-semibold ${classes}`}>
      {children}
    </span>
  )
}

function AISettings() {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const isMinimalMode = useSettingsStore((state) => state.isMinimalMode)
  const modelStatus = useSynixStore((state) => state.modelStatus)
  const modelError = useSynixStore((state) => state.modelError)
  const providerStatus = useSynixStore((state) => state.providerStatus)
  const backendStatus = useSynixStore((state) => state.backendStatus)
  const backendError = useSynixStore((state) => state.backendError)
  const conversationListStatus = useSynixStore((state) => state.conversationListStatus)
  const conversationListError = useSynixStore((state) => state.conversationListError)
  const messageLoadError = useSynixStore((state) => state.messageLoadError)
  const checkModelReady = useSynixStore((state) => state.checkModelReady)

  const activeVault = useMemo(
    () => vaults.find((vault) => vault.id === activeVaultId) ?? null,
    [activeVaultId, vaults],
  )
  const isLocalVault = activeVault?.vault_type === 'local'
  const isDeletedVault = activeVault?.is_deleted === true
  const aiAvailable = Boolean(activeVault && !isMinimalMode && !isLocalVault && !isDeletedVault && modelStatus === 'ready')
  const storageError = conversationListError ?? messageLoadError ?? backendError
  const storageReady = !storageError && (conversationListStatus === 'ready' || backendStatus === 'ready')

  useEffect(() => {
    void checkModelReady()
  }, [activeVaultId, checkModelReady])

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="AI provider"
        description="Current server configuration. Provider credentials stay on the server."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">Provider</div>
            <div className="mt-3 text-sm font-semibold text-[var(--text-primary)]">{providerStatus?.provider ?? 'Unknown'}</div>
            <p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">{providerStatus?.reason ?? (modelStatus === 'unknown' ? 'Checking configuration...' : 'Configuration loaded.')}</p>
          </div>
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">Mode</div>
            <div className="mt-3">
              <StatusPill tone={providerStatus?.status === 'ready' ? 'ready' : providerStatus ? 'warning' : 'muted'}>
                {providerStatus?.mode ?? 'Not checked'}
              </StatusPill>
            </div>
          </div>
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">Model</div>
            <div className="mt-3 text-sm font-semibold text-[var(--text-primary)]">{providerStatus?.model ?? 'Unknown'}</div>
          </div>
        </div>
        <Button variant="ghost" className="mt-4" aria-busy={modelStatus === 'unknown'}
          disabled={modelStatus === 'unknown'} onClick={() => void checkModelReady()}>Refresh provider status</Button>
      </SettingCard>

      <SettingCard
        title="Synix Availability"
        description="Read-only status for the active vault and model. Synix controls remain governed by App Mode."
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">Model</div>
            <div className="mt-3">
              <StatusPill tone={modelStatus === 'ready' ? 'ready' : modelStatus === 'unknown' ? 'muted' : 'warning'}>
                {modelStatus === 'ready' ? 'Ready' : modelStatus === 'unknown' ? 'Checking' : 'Unavailable'}
              </StatusPill>
            </div>
            {modelError && <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">{modelError}</p>}
          </div>

          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">Storage</div>
            <div className="mt-3">
              <StatusPill tone={storageError ? 'warning' : storageReady ? 'ready' : 'muted'}>
                {storageError ? 'Unavailable' : conversationListStatus === 'loading' ? 'Checking' : storageReady ? 'Ready' : 'Not checked'}
              </StatusPill>
            </div>
            {storageError && <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">{storageError}</p>}
          </div>
        </div>
      </SettingCard>

      <SettingCard
        title="Active Vault Boundary"
        description="Synix only works with active synced cloud vaults whose content is not excluded from AI."
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone={aiAvailable ? 'ready' : 'warning'}>
              {aiAvailable ? 'Synix enabled' : 'Synix disabled'}
            </StatusPill>
            <span className="text-sm text-[var(--text-muted)]">
              {activeVault ? `${activeVault.name} (${activeVault.vault_type})` : 'No active vault'}
            </span>
          </div>
          {isLocalVault && (
            <p className="text-sm leading-6 text-[var(--text-muted)]">
              This is a local vault. Synix and AI features are disabled by design so local-only data stays air-gapped.
            </p>
          )}
          {isDeletedVault && (
            <p className="text-sm leading-6 text-[var(--text-muted)]">
              This vault is soft-deleted and cannot be used by Synix.
            </p>
          )}
          {isMinimalMode && (
            <p className="text-sm leading-6 text-[var(--text-muted)]">
              Minimal mode is active. Turn on Full mode in General if you want Synix surfaces available.
            </p>
          )}
        </div>
      </SettingCard>

      <SettingCard
        title="Review before saving"
        description="Synix proposes changes; you decide what to apply."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Accept or dismiss each proposed change independently. Suggestions do not change your saved work until you approve them.
        </p>
      </SettingCard>
    </div>
  )
}

function PrivacySettings() {
  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Diagnostics and feedback"
        description="Automatic behavioral analytics and automatic error uploads are disabled."
      >
        <p className="text-sm leading-6 text-[var(--text-secondary)]">Review and save feedback or a content-free diagnostic report locally. Remote submission is unavailable until its processor and retention notice is qualified. Nothing is sent to support automatically.</p>
      </SettingCard>

      <SettingCard
        title="Exclude From AI"
        description="Choose which Pages, canvases and quests Synix can use from each item's privacy control."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          When an entity is excluded from AI, Synix must not retrieve, cite, summarize, or write against that content. Use the entity-level privacy control where the item is edited.
        </p>
      </SettingCard>

      <SettingCard
        title="Content Boundaries"
        description="Synapse keeps privacy boundaries explicit instead of hiding them behind broad global toggles."
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-sm font-semibold text-[var(--text-primary)]">Local-only</div>
            <p className="mt-2 text-sm leading-6 text-[var(--text-muted)]">
              Local vault data remains on this device and is air-gapped from Synix cloud features.
            </p>
          </div>
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-sm font-semibold text-[var(--text-primary)]">Synced cloud vaults</div>
            <p className="mt-2 text-sm leading-6 text-[var(--text-muted)]">
              Synced vault data can move through the backend and may be used by Synix only when the vault and entity allow it.
            </p>
          </div>
        </div>
      </SettingCard>
    </div>
  )
}

function SecuritySettings({ onDeleted }: { onDeleted: () => Promise<void> }) {
  const navigate = useNavigate()
  const setLocked = useAuthStore((state) => state.setLocked)
  const autoLockTimeout = useSettingsStore((state) => state.autoLockTimeout)
  const [lockError, setLockError] = useState<string | null>(null)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteStatus, setDeleteStatus] = useState<string | null>(null)
  const [isDeletingAccount, setIsDeletingAccount] = useState(false)
  const desktop = isDesktop()

  const autoLockLabel = AUTO_LOCK_OPTIONS.find((option) => option.value === autoLockTimeout)?.label ?? 'Never'
  const canDeleteAccount = deleteConfirmation === 'DELETE' && !isDeletingAccount

  const handleLockNow = async () => {
    if (!desktop) return
    setLockError(null)
    try {
      await invoke('lock_app')
      setLocked()
    } catch (error) {
      setLockError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleDeleteAccount = async () => {
    if (!canDeleteAccount) return
    setDeleteError(null)
    setDeleteStatus(null)
    setIsDeletingAccount(true)
    try {
      if (desktop) await invoke('delete_account_route')
      else await browserRequest('/users/me', { method: 'DELETE' })
      setDeleteStatus('Account deleted. Signing out...')
      await onDeleted()
      navigate('/login', { replace: true })
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error))
      setIsDeletingAccount(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {desktop ? <>
        <SettingCard
          title="App Lock"
          description="Immediately lock Synapse and wipe live encryption keys from memory."
        >
        <button
          type="button"
          onClick={() => void handleLockNow()}
          className="rounded-[var(--radius-md)] border border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[color-mix(in_oklab,var(--accent-blue-bright)_20%,transparent)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        >
          Lock now
        </button>
        {lockError && <p className="mt-3 text-sm text-[var(--color-danger)]">{lockError}</p>}
        </SettingCard>

        <SettingCard
          title="PIN Management"
          description="PIN rotation is supported by the desktop crypto layer and re-wraps local and cloud-cache encryption keys."
        >
        <NativePinManagement />
        </SettingCard>
      </> : <SettingCard
        title="Browser Session Security"
        description="The web app uses a secure server session. Device PINs and encrypted local vaults remain desktop capabilities."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Sign out when using a shared browser. Recovery drafts for this account are cleared from this browser during sign out.
        </p>
      </SettingCard>}

      <SettingCard
        title="Inactivity Lock"
        description="The editable timeout remains in General so there is one owner for lock timing."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Current timeout: <span className="font-semibold text-[var(--text-primary)]">{autoLockLabel}</span>.
        </p>
      </SettingCard>

      <SettingCard
        title="Delete Account"
        description={desktop
          ? 'Deletes your backend account and owned server data. This requires typed confirmation.'
          : 'Deletes your account and owned server data. Pending drafts for this account are also cleared from this browser.'}
      >
        <label className="flex flex-col gap-2 text-sm text-[var(--text-secondary)]">
          <span>Type DELETE to confirm</span>
          <input
            value={deleteConfirmation}
            onChange={(event) => setDeleteConfirmation(event.target.value)}
            className="rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          />
        </label>
        <button
          type="button"
          onClick={() => void handleDeleteAccount()}
          disabled={!canDeleteAccount}
          className="mt-3 rounded-[var(--radius-md)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_14%,transparent)] px-4 py-2 text-sm font-semibold text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_oklab,var(--color-danger)_20%,transparent)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        >
          {isDeletingAccount ? 'Deleting account...' : 'Delete account'}
        </button>
        {deleteStatus && <p className="mt-3 text-sm text-[var(--color-success)]">{deleteStatus}</p>}
        {deleteError && <p className="mt-3 text-sm text-[var(--color-danger)]">{deleteError}</p>}
      </SettingCard>
    </div>
  )
}

function MetricTile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
      <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">{label}</div>
      <div className="mt-2 text-lg font-semibold text-[var(--text-primary)]">{value}</div>
      {detail && <div className="mt-1 text-xs leading-5 text-[var(--text-muted)]">{detail}</div>}
    </div>
  )
}

function SyncSettings() {
  const activeVaultId = useWorkspaceStore(state => state.activeVaultId)
  const vaults = useWorkspaceStore(state => state.vaults)
  const vault = vaults.find(row => row.id === activeVaultId && !row.is_deleted)
  const [restoreVaultId, setRestoreVaultId] = useState<string | null>(null)
  const restoreTrigger = useRef<HTMLButtonElement>(null)
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const [diagnostics, setDiagnostics] = useState<SyncDiagnostics | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const desktop = isDesktop()

  useEffect(() => { setRestoreVaultId(null) }, [activeVaultId])

  const loadDiagnostics = useCallback(async () => {
    if (!desktop) return
    setIsLoading(true)
    setError(null)
    try {
      const result = await invoke<SyncDiagnostics>('get_sync_diagnostics')
      setDiagnostics(result)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      setIsLoading(false)
    }
  }, [desktop])

  useEffect(() => {
    if (desktop) void loadDiagnostics()
    const handleOnline = () => setIsOnline(true)
    const handleOffline = () => setIsOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [desktop, loadDiagnostics])

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Sync Status"
        description={desktop ? 'Diagnostics are read from the local sync database. The background worker owns push and pull cycles.' : 'Browser changes are saved directly to your cloud vault with revision checks and recovery drafts.'}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <MetricTile label="Network" value={isOnline ? 'Online' : 'Offline'} />
          <MetricTile label={desktop ? 'Pending outbox' : 'Write path'} value={desktop ? (diagnostics ? String(diagnostics.pending_outbox_count) : 'Unavailable') : 'Cloud'} />
          <MetricTile
            label="Conflicts"
            value={diagnostics?.conflict_count === null || !diagnostics ? 'Not available' : String(diagnostics.conflict_count)}
          />
        </div>
        {desktop && <div className="mt-4 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 text-sm text-[var(--text-muted)]">
          Last sync cursor: <span className="font-semibold text-[var(--text-primary)]">{formatSyncCursor(diagnostics?.last_sync_cursor ?? null)}</span>
        </div>}
        {error && <p className="mt-3 text-sm text-[var(--color-danger)]">{error}</p>}
      </SettingCard>

      {desktop && <SettingCard
        title="Connection diagnostics"
        description="Refresh local connection information. Sync runs automatically in the background."
      >
        <button
          type="button"
          onClick={() => void loadDiagnostics()}
          disabled={isLoading}
          className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-2)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        >
          {isLoading ? 'Refreshing...' : 'Refresh diagnostics'}
        </button>
        <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">
          Sync itself remains automatic: push pending outbox entries first, then pull newer server changes.
        </p>
      </SettingCard>}
      {desktop && <SettingCard title="Retained Page restores" description="Inspect and export restore requests retained by this desktop installation.">
        <Button ref={restoreTrigger} variant="ghost" disabled={!vault || vault.vault_type !== 'cloud'} onClick={() => setRestoreVaultId(vault?.id ?? null)}>Open retained restores</Button>
        {(!vault || vault.vault_type !== 'cloud') && <p>Select a cloud vault to inspect its retained restores. Encrypted local-vault recovery is not available here.</p>}
      </SettingCard>}
      {restoreVaultId === activeVaultId && desktop && vault?.vault_type === 'cloud' && <NativePageRestoreRecoveryDialog key={vault.id} vaultId={vault.id} vaultName={vault.name}
        onClose={() => setRestoreVaultId(null)} restoreFocus={() => restoreTrigger.current?.focus()} />}
    </div>
  )
}

function StorageSettings() {
  const vaults = useWorkspaceStore((state) => state.vaults)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const folders = useWorkspaceStore((state) => state.folders)
  const [diagnostics, setDiagnostics] = useState<StorageDiagnostics | null>(null)
  const [error, setError] = useState<string | null>(null)
  const desktop = isDesktop()

  useEffect(() => {
    if (!desktop) return
    invoke<StorageDiagnostics>('get_storage_diagnostics')
      .then((result) => {
        setDiagnostics(result)
        setError(null)
      })
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      })
  }, [desktop])

  const activeVaults = vaults.filter((vault) => !vault.is_deleted)

  return (
    <div className="flex flex-col gap-4">
      {desktop && <SettingCard
        title="Local Storage"
        description="Disk usage comes from the local app data directory and cloud-cache SQLite files."
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <MetricTile label="App data" value={diagnostics ? formatBytes(diagnostics.app_data_bytes) : 'Unavailable'} />
          <MetricTile label="Cloud SQLite" value={diagnostics ? formatBytes(diagnostics.cloud_database_bytes) : 'Unavailable'} />
          <MetricTile label="Vault assets" value={diagnostics ? formatBytes(diagnostics.vault_assets_bytes) : 'Unavailable'} />
          <MetricTile label="Temporary cache" value={diagnostics ? formatBytes(diagnostics.tmp_cache_bytes) : 'Unavailable'} />
        </div>
        {error && <p className="mt-3 text-sm text-[var(--color-danger)]">{error}</p>}
      </SettingCard>}

      {!desktop && <SettingCard
        title="Browser Storage"
        description="Synapse stores only recovery drafts and interface preferences in this browser. Vault content remains server-authoritative."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Signing out clears account-scoped recovery drafts. Browser storage is never used for encrypted local vaults.
        </p>
      </SettingCard>}

      <SettingCard
        title="Vault Diagnostics"
        description="Currently loaded workspace items. Deleted items are excluded."
      >
        <div className="grid gap-3 sm:grid-cols-4">
          <MetricTile label="Vaults" value={String(activeVaults.length)} />
          <MetricTile label="Folders" value={String(folders.filter((folder) => !folder.is_deleted).length)} />
          <MetricTile label="Pages" value={String(pages.filter((page) => !page.is_deleted).length)} />
          <MetricTile label="Canvases" value={String(canvases.filter((canvas) => !canvas.is_deleted).length)} />
        </div>
      </SettingCard>

    </div>
  )
}

function AccessibilitySettings() {
  const contrastMode = useSettingsStore((state) => state.contrastMode)
  const setContrastMode = useSettingsStore((state) => state.setContrastMode)
  const textScale = useSettingsStore((state) => state.textScale)
  const setTextScale = useSettingsStore((state) => state.setTextScale)
  const reduceMotion = useSettingsStore((state) => state.reduceMotion)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="High Contrast"
        description="Increase contrast across this device's interface."
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">Use high contrast</div>
            <div className="mt-1 text-sm text-[var(--text-muted)]">Current mode: {contrastMode === 'high' ? 'High contrast' : 'Default'}</div>
          </div>
          <Switch
            checked={contrastMode === 'high'}
            onCheckedChange={(enabled) => setContrastMode(enabled ? 'high' : 'default')}
            label="Use high contrast"
          />
        </div>
      </SettingCard>

      <SettingCard
        title="Text Size"
        description="Choose a comfortable interface text size for this device."
      >
        <div className="flex flex-wrap gap-2">
          {TEXT_SCALE_OPTIONS.map((option) => {
            const active = textScale === option.value
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => setTextScale(option.value)}
                aria-pressed={active}
                className={`rounded-[var(--radius-pill)] border px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
                  active
                    ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-2)]'
                }`}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </SettingCard>

      <SettingCard
        title="Motion"
        description="Change the animation preference in Appearance."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Current reduced-motion preference: <span className="font-semibold text-[var(--text-primary)]">{reduceMotion ? 'Enabled' : 'Disabled'}</span>.
        </p>
      </SettingCard>
    </div>
  )
}

function ShortcutsSettings() {
  if (!isDesktop()) return <SettingCard title="Keyboard navigation"
    description="App-wide keyboard commands are a desktop capability.">
    <p className="text-sm leading-6 text-[var(--text-muted)]">Browser shortcuts are not overridden.</p>
  </SettingCard>
  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Keyboard Shortcuts"
        description="Current desktop keyboard commands."
      >
        <div className="flex flex-col gap-5">
          {SHORTCUT_CATEGORIES.map((category) => {
            const shortcuts = SHORTCUTS.filter((shortcut) => shortcut.category === category && shortcut.keys !== 'Ctrl+Shift+J')
            return (
              <div key={category}>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">{category}</h3>
                <div className="mt-2 overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
                  {shortcuts.map((shortcut) => (
                    <div key={`${category}-${shortcut.keys}`} className="grid grid-cols-[150px_1fr] gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-3 last:border-b-0">
                      <kbd className="font-mono text-xs font-semibold text-[var(--accent-blue-bright)]">{shortcut.keys}</kbd>
                      <span className="text-sm text-[var(--text-muted)]">{shortcut.description}</span>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      </SettingCard>

      <SettingCard
        title="Customization"
        description="Keyboard commands cannot currently be remapped."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          These mappings apply to this desktop installation.
        </p>
      </SettingCard>
    </div>
  )
}

function NotificationsSettings() {
  const soundProfile = useSettingsStore((state) => state.soundProfile)
  const setSoundProfile = useSettingsStore((state) => state.setSoundProfile)
  const soundEnabled = useSettingsStore((state) => state.soundEnabled)
  const setSoundEnabled = useSettingsStore((state) => state.setSoundEnabled)
  const uiSoundsEnabled = useSettingsStore((state) => state.uiSoundsEnabled)
  const setUiSoundsEnabled = useSettingsStore((state) => state.setUiSoundsEnabled)
  const dndEnabled = useSettingsStore((state) => state.dndEnabled)
  const setDndEnabled = useSettingsStore((state) => state.setDndEnabled)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Reminder Sounds"
        description="Choose how this device plays notification and interface sounds."
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Notification sounds</div>
              <div className="mt-1 text-sm text-[var(--text-muted)]">Allow reminder and notification alert sounds.</div>
            </div>
            <Switch checked={soundEnabled} onCheckedChange={setSoundEnabled} label="Notification sounds" />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Dynamic UI sounds</div>
              <div className="mt-1 text-sm text-[var(--text-muted)]">Allow lightweight interface sound feedback.</div>
            </div>
            <Switch checked={uiSoundsEnabled} onCheckedChange={setUiSoundsEnabled} label="Dynamic UI sounds" />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Do not disturb</div>
              <div className="mt-1 text-sm text-[var(--text-muted)]">Silence non-critical notification sounds.</div>
            </div>
            <Switch checked={dndEnabled} onCheckedChange={setDndEnabled} label="Do not disturb" />
          </div>
        </div>
      </SettingCard>

      <SettingCard
        title="Sound Profile"
        description="Choose the default sound palette for notification feedback."
      >
        <SelectField
          label="Profile"
          value={soundProfile}
          onChange={(value) => setSoundProfile(value as SoundProfile)}
          options={SOUND_PROFILE_OPTIONS}
        />
      </SettingCard>

    </div>
  )
}

function AboutSettings() {
  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Version"
        description={`Build information for this Synapse ${isDesktop() ? 'desktop app' : 'web app'}.`}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <MetricTile label="App version" value={APP_VERSION} />
          <MetricTile label="Build mode" value={BUILD_MODE} />
        </div>
      </SettingCard>

    </div>
  )
}

export default function SettingsScreen({ browserSync }: { browserSync?: BrowserSyncScope } = {}) {
  const user = useAuthStore((state) => state.user)
  const logout = useAuthStore((state) => state.logout)
  const navigate = useNavigate()
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('general')
  const [isSigningOut, setIsSigningOut] = useState(false)
  const desktop = isDesktop()

  const activeCategoryMeta = useMemo(
    () => CATEGORIES.find((category) => category.id === activeCategory) ?? CATEGORIES[0],
    [activeCategory],
  )

  const handleLogout = async () => {
    setIsSigningOut(true)
    try {
      await logout()
      navigate(desktop ? '/login' : '/', { replace: true })
    } catch {
      setIsSigningOut(false)
    }
  }

  const handleAccountDeleted = async () => {
    if (desktop) {
      await logout()
      return
    }
    const userId = user?.id
    resetBrowserData()
    clearBrowserSession()
    useAuthStore.setState({ user: null, isAuthenticated: false, isLocked: true })
    if (userId) {
      announceBrowserLogout(userId)
      try { await clearDrafts(userId); await closeDraftDatabase() }
      catch { window.dispatchEvent(new Event('synapse-draft-cleanup-failed')) }
    }
  }

  return (
    <div className="settings-shell flex h-full min-h-0 bg-[var(--bg-base)] text-[var(--text-primary)]">
      <aside className="settings-navigation flex w-[320px] shrink-0 flex-col border-r border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
        <div className="border-b border-[var(--border-subtle)] p-5">
          <div className="font-mono text-xs uppercase tracking-[3px] text-[var(--text-muted)]">Settings</div>
          <div className="mt-3 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] font-bold text-[var(--text-on-accent)]">
              {(user?.name || 'U').charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--text-primary)]">{user?.name ?? 'User'}</div>
              <div className="truncate text-xs text-[var(--text-muted)]">{user?.email ?? 'Signed in'}</div>
            </div>
          </div>
        </div>

        <nav className="settings-categories min-h-0 flex-1 overflow-y-auto p-3" aria-label="Settings categories">
          {CATEGORIES.map((category) => {
            const active = activeCategory === category.id
            const Icon = category.icon
            return (
              <button
                key={category.id}
                type="button"
                onClick={() => setActiveCategory(category.id)}
                className={`mb-1 flex w-full items-start gap-3 rounded-[var(--radius-md)] border px-3 py-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
                  active
                    ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)]'
                    : 'border-transparent text-[var(--text-secondary)] hover:border-[var(--border-subtle)] hover:bg-[var(--bg-surface-2)]'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon aria-hidden="true" size={18} className="settings-category-icon" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[var(--text-primary)]">{category.label}</span>
                  <span className="mt-0.5 block text-xs leading-5 text-[var(--text-muted)]">{category.summary}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-4">
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={isSigningOut}
            className="w-full rounded-[var(--radius-md)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_14%,transparent)] px-4 py-2 text-sm font-semibold text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_oklab,var(--color-danger)_20%,transparent)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSigningOut ? 'Signing out...' : 'Log out'}
          </button>
        </div>
      </aside>

      <main className="settings-content min-h-0 flex-1 overflow-y-auto p-8" aria-labelledby="settings-section-title">
        <div className="mb-8 max-w-3xl">
          <h1 id="settings-section-title" className="mt-2 text-2xl font-semibold text-[var(--text-primary)]">
            {activeCategoryMeta.label}
          </h1>
          <p className="mt-2 text-sm leading-6 text-[var(--text-muted)]">{activeCategoryMeta.summary}</p>
        </div>

        <div className="max-w-3xl">
          {activeCategory === 'general' ? (
            <GeneralSettings />
          ) : activeCategory === 'appearance' ? (
            <AppearanceSettings />
          ) : activeCategory === 'ai' ? (
            <AISettings />
          ) : activeCategory === 'privacy' ? (
            <PrivacySettings />
          ) : activeCategory === 'security' ? (
            <SecuritySettings onDeleted={handleAccountDeleted} />
          ) : activeCategory === 'sync' ? (
            desktop ? <SyncSettings /> : browserSync
              ? <BrowserSyncStatus key={browserSync.accountId + ':' + browserSync.vaultId} {...browserSync} />
              : <SettingCard title="Browser sync and recovery" description="Select an owned Cloud Vault to check access and review protected work.">{null}</SettingCard>
          ) : activeCategory === 'storage' ? (
            <StorageSettings />
          ) : activeCategory === 'accessibility' ? (
            <AccessibilitySettings />
          ) : activeCategory === 'shortcuts' ? (
            <ShortcutsSettings />
          ) : activeCategory === 'notifications' ? (
            <NotificationsSettings />
          ) : activeCategory === 'about' ? (
            <AboutSettings />
          ) : (
            <GeneralSettings />
          )}
        </div>
      </main>
    </div>
  )
}
