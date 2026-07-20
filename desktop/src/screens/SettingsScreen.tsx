import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useNavigate } from 'react-router-dom'
import ModeToggle from '../components/ModeToggle'
import { useAuthStore } from '../store/authStore'
import { useSettingsStore, type DefaultLandingView, type TextScale } from '../store/settingsStore'
import { useThemeStore, type Theme } from '../store/themeStore'
import { useAnalyticsStore } from '../store/analyticsStore'
import { useSynixStore } from '../store/synixStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { SHORTCUTS, SHORTCUT_CATEGORIES } from '../utils/shortcuts'
import type { SoundProfile } from '../utils/soundEngine'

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

const CATEGORIES: { id: SettingsCategory; label: string; summary: string; implemented: boolean }[] = [
  { id: 'general', label: 'General', summary: 'Mode, language, landing, and lock timing', implemented: true },
  { id: 'appearance', label: 'Appearance', summary: 'Theme and motion preferences', implemented: true },
  { id: 'ai', label: 'AI', summary: 'Model, provider, and Synix controls', implemented: true },
  { id: 'privacy', label: 'Privacy', summary: 'Analytics and content boundaries', implemented: true },
  { id: 'notifications', label: 'Notifications', summary: 'Push, sound, and reminder defaults', implemented: true },
  { id: 'security', label: 'Security', summary: 'PIN, lock, and device trust', implemented: true },
  { id: 'sync', label: 'Sync', summary: 'Cloud and local sync behavior', implemented: true },
  { id: 'storage', label: 'Storage', summary: 'Cache and model disk usage', implemented: true },
  { id: 'accessibility', label: 'Accessibility', summary: 'Reading, contrast, and input aids', implemented: true },
  { id: 'shortcuts', label: 'Shortcuts', summary: 'Keyboard command mappings', implemented: true },
  { id: 'about', label: 'About', summary: 'Version and release information', implemented: true },
]

const AUTO_LOCK_OPTIONS = [
  { value: 1, label: '1 minute' },
  { value: 5, label: '5 minutes' },
  { value: 15, label: '15 minutes' },
  { value: 30, label: '30 minutes' },
  { value: 0, label: 'Never' },
]

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: 'blue', label: 'Blue' },
  { value: 'purple', label: 'Purple' },
  { value: 'pink', label: 'Pink' },
  { value: 'teal', label: 'Teal' },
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

const APP_VERSION = import.meta.env.VITE_APP_VERSION ?? '0.1.0'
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

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
        checked ? 'bg-[var(--accent-blue-bright)]' : 'bg-[var(--bg-surface-3)]'
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-[var(--text-primary)] shadow-[0_1px_3px_color-mix(in_srgb,var(--bg-void)_45%,transparent)] transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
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
    <section className="rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-5">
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
  return (
    <label className="flex flex-col gap-2 text-sm text-[var(--text-secondary)]">
      <span className="font-medium">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--border-focus)]"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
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
  const error = useSettingsStore((state) => state.error)

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="rounded-[var(--radius-md)] border border-[var(--color-warning)] bg-[color-mix(in_oklab,var(--color-warning)_12%,var(--bg-surface-1))] px-4 py-3 text-sm text-[var(--text-primary)]">
          {error}
        </div>
      )}

      <SettingCard
        title="App Mode"
        description={isLoading ? 'Saving mode preference...' : 'Choose whether Synix and advanced AI surfaces are available.'}
      >
        <ModeToggle />
      </SettingCard>

      <SettingCard
        title="Inactivity Auto-Lock"
        description="This value is consumed by the inactivity lock hook immediately; changing it changes the next lock timer."
      >
        <SelectField
          label="Lock after"
          value={String(autoLockTimeout)}
          onChange={(value) => setAutoLockTimeout(Number(value))}
          options={AUTO_LOCK_OPTIONS.map((option) => ({ value: String(option.value), label: option.label }))}
        />
      </SettingCard>

      <SettingCard
        title="Language"
        description="V1 ships with English only. The selector is present so the settings shape is ready for later i18n work."
      >
        <SelectField
          label="Display language"
          value={locale}
          onChange={(value) => setLocale(value === 'en' ? 'en' : 'en')}
          options={[{ value: 'en', label: 'English' }]}
        />
      </SettingCard>

      <SettingCard
        title="Default Landing View"
        description="Choose whether Synapse should open to the hub or keep the last-used workspace route when that behavior is available."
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
      </SettingCard>
    </div>
  )
}

function AppearanceSettings() {
  const theme = useThemeStore((state) => state.theme)
  const setTheme = useThemeStore((state) => state.setTheme)
  const reduceMotion = useSettingsStore((state) => state.reduceMotion)
  const setReduceMotion = useSettingsStore((state) => state.setReduceMotion)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Theme"
        description="Select a color system. The Settings screen updates live and persists the choice for restart."
      >
        <div className="grid grid-cols-2 gap-3">
          {THEME_OPTIONS.map((option) => {
            const active = theme === option.value
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => setTheme(option.value)}
                data-theme={option.value}
                aria-pressed={active}
                className={`rounded-[var(--radius-md)] border p-4 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)] ${
                  active
                    ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] hover:border-[var(--accent-blue-bright)]'
                }`}
              >
                <div className="mb-3 flex gap-2" aria-hidden="true">
                  <span className="h-7 w-7 rounded-full bg-[var(--accent-blue-bright)]" />
                  <span className="h-7 w-7 rounded-full bg-[var(--accent-blue-mid)]" />
                  <span className="h-7 w-7 rounded-full bg-[var(--accent-blue-node)]" />
                  <span className="h-7 w-7 rounded-full bg-[var(--accent-blue-deep)]" />
                </div>
                <div className="font-semibold text-[var(--text-primary)]">{option.label}</div>
                <div className="mt-1 text-xs text-[var(--text-muted)]">
                  {active ? 'Active theme' : 'Preview theme'}
                </div>
              </button>
            )
          })}
        </div>
      </SettingCard>

      <SettingCard
        title="Reduce Motion"
        description="Reduce motion is applied through the settings store and combines with the OS reduced-motion preference."
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">Limit interface animation</div>
            <div className="mt-1 text-sm text-[var(--text-muted)]">Turns on the app-level reduced motion flag.</div>
          </div>
          <ToggleSwitch checked={reduceMotion} onChange={setReduceMotion} label="Limit interface animation" />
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
  const checkModelReady = useSynixStore((state) => state.checkModelReady)

  const activeVault = useMemo(
    () => vaults.find((vault) => vault.id === activeVaultId) ?? null,
    [activeVaultId, vaults],
  )
  const isLocalVault = activeVault?.vault_type === 'local'
  const isDeletedVault = activeVault?.is_deleted === true
  const aiAvailable = !isMinimalMode && !isLocalVault && !isDeletedVault && modelStatus === 'ready'

  useEffect(() => {
    void checkModelReady()
  }, [checkModelReady])

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Open Cortex Provider"
        description="Live provider status for Synix. Secrets stay server-side and are never rendered here."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4">
            <div className="text-xs font-semibold uppercase tracking-[2px] text-[var(--text-muted)]">Provider</div>
            <div className="mt-3 text-sm font-semibold text-[var(--text-primary)]">{providerStatus?.provider ?? 'Unknown'}</div>
            <p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">{providerStatus?.reason ?? 'Provider health is checked through the backend.'}</p>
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
              <StatusPill tone={backendStatus === 'ready' ? 'ready' : backendStatus === 'unknown' ? 'muted' : 'warning'}>
                {backendStatus === 'ready' ? 'Ready' : backendStatus === 'unknown' ? 'Not checked' : 'Unavailable'}
              </StatusPill>
            </div>
            {backendError && <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">{backendError}</p>}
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
        title="AI Feature Controls"
        description="No additional V1 AI toggles are exposed here because LLD 8 requires reviewed tool flows and per-entity privacy controls, not global fake switches."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          App Mode controls whether Synix surfaces are available. Durable Synix writes still require review before saving.
        </p>
      </SettingCard>
    </div>
  )
}

function PrivacySettings() {
  const analyticsOptedIn = useAnalyticsStore((state) => state.isOptedIn)
  const setAnalyticsOptIn = useAnalyticsStore((state) => state.setOptIn)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Analytics Consent"
        description="Analytics are off by default and controlled locally. This backend does not expose an analytics-consent field yet."
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">Share anonymous usage analytics</div>
            <div className="mt-1 text-sm text-[var(--text-muted)]">
              Sends feature usage counts only when enabled; content is not included.
            </div>
          </div>
          <ToggleSwitch checked={analyticsOptedIn} onChange={setAnalyticsOptIn} label="Share anonymous usage analytics" />
        </div>
      </SettingCard>

      <SettingCard
        title="Exclude From AI"
        description="Pages, canvases, and quests own their own exclude-from-AI switches."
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
  const [oldPin, setOldPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [pinStatus, setPinStatus] = useState<string | null>(null)
  const [pinError, setPinError] = useState<string | null>(null)
  const [isChangingPin, setIsChangingPin] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteStatus, setDeleteStatus] = useState<string | null>(null)
  const [isDeletingAccount, setIsDeletingAccount] = useState(false)

  const autoLockLabel = AUTO_LOCK_OPTIONS.find((option) => option.value === autoLockTimeout)?.label ?? 'Never'
  const canChangePin = oldPin.length > 0 && newPin.length >= 4 && newPin === confirmPin
  const canDeleteAccount = deleteConfirmation === 'DELETE' && !isDeletingAccount

  const handleLockNow = async () => {
    setLockError(null)
    try {
      await invoke('lock_app')
      setLocked()
    } catch (error) {
      setLockError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleChangePin = async () => {
    setPinStatus(null)
    setPinError(null)
    if (!canChangePin) {
      setPinError('Enter the current PIN and matching new PIN values of at least four characters.')
      return
    }

    setIsChangingPin(true)
    try {
      await invoke('change_pin', { oldPin, newPin })
      setPinStatus('PIN changed. Lock and unlock with the new PIN to verify it.')
    } catch (error) {
      setPinError(error instanceof Error ? error.message : String(error))
    } finally {
      setOldPin('')
      setNewPin('')
      setConfirmPin('')
      setIsChangingPin(false)
    }
  }

  const handleDeleteAccount = async () => {
    if (!canDeleteAccount) return
    setDeleteError(null)
    setDeleteStatus(null)
    setIsDeletingAccount(true)
    try {
      await invoke('delete_account_route')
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
        <div className="grid gap-3 sm:grid-cols-3">
          <input
            type="password"
            value={oldPin}
            onChange={(event) => setOldPin(event.target.value)}
            placeholder="Current PIN"
            className="rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          />
          <input
            type="password"
            value={newPin}
            onChange={(event) => setNewPin(event.target.value)}
            placeholder="New PIN"
            className="rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          />
          <input
            type="password"
            value={confirmPin}
            onChange={(event) => setConfirmPin(event.target.value)}
            placeholder="Confirm PIN"
            className="rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
          />
        </div>
        <button
          type="button"
          onClick={() => void handleChangePin()}
          disabled={isChangingPin || !canChangePin}
          className="mt-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-2)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        >
          {isChangingPin ? 'Changing PIN...' : 'Change PIN'}
        </button>
        {pinStatus && <p className="mt-3 text-sm text-[var(--color-success)]">{pinStatus}</p>}
        {pinError && <p className="mt-3 text-sm text-[var(--color-danger)]">{pinError}</p>}
      </SettingCard>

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
        description="Deletes your backend account and cascades owned server data. This requires typed confirmation."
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
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const [diagnostics, setDiagnostics] = useState<SyncDiagnostics | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  const loadDiagnostics = async () => {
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
  }

  useEffect(() => {
    void loadDiagnostics()
    const handleOnline = () => setIsOnline(true)
    const handleOffline = () => setIsOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Sync Status"
        description="Diagnostics are read from the local sync database. The background worker owns push and pull cycles."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <MetricTile label="Network" value={isOnline ? 'Online' : 'Offline'} />
          <MetricTile label="Pending outbox" value={diagnostics ? String(diagnostics.pending_outbox_count) : 'Unavailable'} />
          <MetricTile
            label="Conflicts"
            value={diagnostics?.conflict_count === null || !diagnostics ? 'Not tracked in V1' : String(diagnostics.conflict_count)}
          />
        </div>
        <div className="mt-4 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 text-sm text-[var(--text-muted)]">
          Last sync cursor: <span className="font-semibold text-[var(--text-primary)]">{formatSyncCursor(diagnostics?.last_sync_cursor ?? null)}</span>
        </div>
        {error && <p className="mt-3 text-sm text-[var(--color-danger)]">{error}</p>}
      </SettingCard>

      <SettingCard
        title="Manual Sync"
        description="No registered manual sync trigger exists in the current Tauri command set."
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
      </SettingCard>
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

  useEffect(() => {
    invoke<StorageDiagnostics>('get_storage_diagnostics')
      .then((result) => {
        setDiagnostics(result)
        setError(null)
      })
      .catch((loadError: unknown) => {
        setError(loadError instanceof Error ? loadError.message : String(loadError))
      })
  }, [])

  const activeVaults = vaults.filter((vault) => !vault.is_deleted)

  return (
    <div className="flex flex-col gap-4">
      <SettingCard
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
      </SettingCard>

      <SettingCard
        title="Vault Diagnostics"
        description="Counts are sourced from the loaded workspace stores and exclude soft-deleted rows where applicable."
      >
        <div className="grid gap-3 sm:grid-cols-4">
          <MetricTile label="Vaults" value={String(activeVaults.length)} />
          <MetricTile label="Folders" value={String(folders.filter((folder) => !folder.is_deleted).length)} />
          <MetricTile label="Pages" value={String(pages.filter((page) => !page.is_deleted).length)} />
          <MetricTile label="Canvases" value={String(canvases.filter((canvas) => !canvas.is_deleted).length)} />
        </div>
      </SettingCard>

      <SettingCard
        title="Cache Actions"
        description="No clear-cache command is registered for V1, so this pane does not expose a destructive fake action."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Cache clearing remains a maintenance task until a real Tauri command owns the cleanup lifecycle.
        </p>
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
        description="Sets data-contrast on the document root so token overrides apply globally."
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-[var(--text-primary)]">Use high contrast tokens</div>
            <div className="mt-1 text-sm text-[var(--text-muted)]">Current mode: {contrastMode === 'high' ? 'High contrast' : 'Default'}</div>
          </div>
          <ToggleSwitch
            checked={contrastMode === 'high'}
            onChange={(enabled) => setContrastMode(enabled ? 'high' : 'default')}
            label="Use high contrast tokens"
          />
        </div>
      </SettingCard>

      <SettingCard
        title="Text Size"
        description="Updates --text-scale on the document root and persists the selected scale."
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
        description="Reduce Motion is owned by Appearance so the animation preference has one editable control."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Current reduced-motion preference: <span className="font-semibold text-[var(--text-primary)]">{reduceMotion ? 'Enabled' : 'Disabled'}</span>.
        </p>
      </SettingCard>
    </div>
  )
}

function ShortcutsSettings() {
  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Keyboard Shortcuts"
        description="Read-only V1 reference rendered from desktop/src/utils/shortcuts.ts."
      >
        <div className="flex flex-col gap-5">
          {SHORTCUT_CATEGORIES.map((category) => {
            const shortcuts = SHORTCUTS.filter((shortcut) => shortcut.category === category)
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
        description="Shortcut remapping is deferred until a real shortcut persistence contract exists."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          The current shortcut system exposes fixed command mappings for V1.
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
        description="These defaults apply to notification and reminder sound behavior already owned by settingsStore."
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Notification sounds</div>
              <div className="mt-1 text-sm text-[var(--text-muted)]">Allow reminder and notification alert sounds.</div>
            </div>
            <ToggleSwitch checked={soundEnabled} onChange={setSoundEnabled} label="Notification sounds" />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Dynamic UI sounds</div>
              <div className="mt-1 text-sm text-[var(--text-muted)]">Allow lightweight interface sound feedback.</div>
            </div>
            <ToggleSwitch checked={uiSoundsEnabled} onChange={setUiSoundsEnabled} label="Dynamic UI sounds" />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">Do not disturb</div>
              <div className="mt-1 text-sm text-[var(--text-muted)]">Silence non-critical notification sounds.</div>
            </div>
            <ToggleSwitch checked={dndEnabled} onChange={setDndEnabled} label="Do not disturb" />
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

      <SettingCard
        title="V1 Scope"
        description="Synapse V1 does not include social notifications, shared workspace mentions, or collaboration feeds."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Reminder delivery remains personal and module-owned: quests, habits, calendar events, and Q Cards.
        </p>
      </SettingCard>
    </div>
  )
}

function AboutSettings() {
  return (
    <div className="flex flex-col gap-4">
      <SettingCard
        title="Version"
        description="Build information for this Synapse desktop client."
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <MetricTile label="App version" value={APP_VERSION} />
          <MetricTile label="Build mode" value={BUILD_MODE} />
        </div>
      </SettingCard>

      <SettingCard
        title="Release Notes"
        description="Phase S14 completes Notifications and Settings for the V1 release path."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          See docs/roadmap/active/v1_release/phase_S14_notifications_settings.md for the current phase scope and exit gate.
        </p>
      </SettingCard>

      <SettingCard
        title="Legal"
        description="Formal legal documents are not bundled in this local checkout."
      >
        <p className="text-sm leading-6 text-[var(--text-muted)]">
          Privacy boundaries are documented in the Privacy settings pane and the V1 scope documents.
        </p>
      </SettingCard>
    </div>
  )
}

export default function SettingsScreen() {
  const user = useAuthStore((state) => state.user)
  const logout = useAuthStore((state) => state.logout)
  const navigate = useNavigate()
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('general')
  const [isSigningOut, setIsSigningOut] = useState(false)

  const activeCategoryMeta = useMemo(
    () => CATEGORIES.find((category) => category.id === activeCategory) ?? CATEGORIES[0],
    [activeCategory],
  )

  const handleLogout = async () => {
    setIsSigningOut(true)
    try {
      await logout()
      navigate('/login', { replace: true })
    } catch {
      setIsSigningOut(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 bg-[var(--bg-base)] text-[var(--text-primary)]">
      <aside className="flex w-[320px] shrink-0 flex-col border-r border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
        <div className="border-b border-[var(--border-subtle)] p-5">
          <div className="font-mono text-xs uppercase tracking-[3px] text-[var(--text-muted)]">Settings</div>
          <div className="mt-3 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] font-bold text-[var(--text-primary)] shadow-[var(--glow-blue)]">
              {(user?.name || 'U').charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-[var(--text-primary)]">{user?.name ?? 'User'}</div>
              <div className="truncate text-xs text-[var(--text-muted)]">{user?.email ?? 'Signed in'}</div>
            </div>
          </div>
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto p-3" aria-label="Settings categories">
          {CATEGORIES.map((category) => {
            const active = activeCategory === category.id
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
                <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${active ? 'bg-[var(--accent-blue-bright)] shadow-[0_0_8px_var(--accent-blue-bright)]' : 'bg-[var(--bg-surface-3)]'}`} />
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

      <main className="min-h-0 flex-1 overflow-y-auto p-8" aria-labelledby="settings-section-title">
        <div className="mb-8 max-w-3xl">
          <div className="font-mono text-xs uppercase tracking-[3px] text-[var(--text-muted)]">
            {activeCategoryMeta.implemented ? 'Configured now' : 'Deferred scope'}
          </div>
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
            <SecuritySettings onDeleted={logout} />
          ) : activeCategory === 'sync' ? (
            <SyncSettings />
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
