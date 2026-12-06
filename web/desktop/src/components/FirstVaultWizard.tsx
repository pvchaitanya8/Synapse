import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useWorkspaceStore } from '../store/workspaceStore'
import { ChevronLeftIcon, ChevronRightIcon, CloudIcon, LockIcon, SynapseMarkIcon, VaultIcon, WarningTriangleIcon } from './icons'

type WizardStep = 'name' | 'type' | 'creating'
type VaultType = 'cloud' | 'local'

interface FirstVaultWizardProps {
  onComplete: (vaultId: string) => void
}

const vaultOptions: Array<{
  type: VaultType
  title: string
  description: string
}> = [
  {
    type: 'cloud',
    title: 'Cloud Vault',
    description: 'Syncs through your account for multi-device work.',
  },
  {
    type: 'local',
    title: 'Local Vault',
    description: 'Encrypted on this device and kept out of sync.',
  },
]

export default function FirstVaultWizard({ onComplete }: FirstVaultWizardProps) {
  const createVault = useWorkspaceStore((state) => state.createVault)
  const loadVaults = useWorkspaceStore((state) => state.loadVaults)

  const [step, setStep] = useState<WizardStep>('name')
  const [vaultName, setVaultName] = useState('')
  const [vaultType, setVaultType] = useState<VaultType>('cloud')
  const [error, setError] = useState<string | null>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    nameInputRef.current?.focus()
  }, [])

  const trimmedName = vaultName.trim()
  const canContinue = trimmedName.length > 0

  const moveToTypeStep = () => {
    if (!canContinue) return
    setError(null)
    setStep('type')
  }

  const handleNameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    moveToTypeStep()
  }

  const handleCreate = async () => {
    if (!canContinue) return

    const existingVaultIds = new Set(useWorkspaceStore.getState().vaults.map((vault) => vault.id))
    setError(null)
    setStep('creating')

    try {
      await createVault(trimmedName, vaultType)
      await loadVaults()

      const vaults = useWorkspaceStore.getState().vaults
      const newVault =
        vaults.find((vault) => !existingVaultIds.has(vault.id)) ??
        [...vaults]
          .filter((vault) => vault.name === trimmedName && vault.vault_type === vaultType)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]

      if (!newVault) {
        throw new Error('Vault was created, but could not be selected.')
      }

      onComplete(newVault.id)
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Failed to create vault.')
      setStep('type')
    }
  }

  return (
    <div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden bg-[var(--bg-base)] px-8 py-10">
      <svg className="pointer-events-none absolute inset-0 h-full w-full opacity-10" aria-hidden="true">
        <circle cx="50%" cy="48%" r="23%" stroke="var(--accent-blue-bright)" strokeWidth="1" fill="none" />
        <circle cx="50%" cy="48%" r="34%" stroke="var(--accent-blue-deep)" strokeWidth="1" fill="none" strokeDasharray="10 16" />
      </svg>

      <div className="relative z-10 flex w-full max-w-xl flex-col items-center">
        <div className="mb-8 flex h-16 w-16 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-1)] text-[var(--accent-blue-bright)] shadow-[var(--glow-blue)]">
          <SynapseMarkIcon size={34} />
        </div>

        <div className="mb-8 text-center">
          <p className="mb-3 font-mono text-xs uppercase tracking-[3px] text-[var(--text-muted)]">First Vault</p>
          <h1 className="font-display text-3xl font-bold text-[var(--text-primary)]">Welcome to Synapse</h1>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
            Create the workspace that will hold your pages, canvases, tasks, and context.
          </p>
        </div>

        {step === 'creating' ? (
          <div className="flex flex-col items-center gap-4 rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] px-10 py-8 shadow-xl">
            <div className="h-10 w-10 rounded-full border-2 border-[var(--accent-blue-bright)] border-t-transparent animate-spin" />
            <p className="text-sm text-[var(--text-muted)]">Creating your vault...</p>
          </div>
        ) : (
          <div className="w-full rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[color-mix(in_oklab,var(--bg-surface-1)_86%,transparent)] p-6 shadow-xl backdrop-blur">
            {step === 'name' ? (
              <div className="space-y-5">
                <div>
                  <label className="mb-2 block font-mono text-xs uppercase tracking-[2px] text-[var(--text-muted)]">
                    Vault Name
                  </label>
                  <input
                    ref={nameInputRef}
                    type="text"
                    value={vaultName}
                    onChange={(event) => {
                      setVaultName(event.target.value)
                      setError(null)
                    }}
                    onKeyDown={handleNameKeyDown}
                    placeholder="My Knowledge Base"
                    className="w-full rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-4 py-3 text-base text-[var(--text-primary)] outline-none transition-all placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:shadow-[var(--glow-blue)]"
                  />
                </div>

                <button
                  type="button"
                  onClick={moveToTypeStep}
                  disabled={!canContinue}
                  className="flex w-full items-center justify-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent)] py-3 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--glow-blue)] transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Continue
                  <ChevronRightIcon size={16} />
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-mono text-xs uppercase tracking-[2px] text-[var(--text-muted)]">Vault Type</p>
                    <h2 className="mt-1 truncate text-lg font-semibold text-[var(--text-primary)]">{trimmedName}</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep('name')}
                    className="flex items-center gap-1 rounded-[var(--radius-md)] px-3 py-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
                  >
                    <ChevronLeftIcon size={14} />
                    Rename
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {vaultOptions.map((option) => {
                    const isSelected = vaultType === option.type
                    const Icon = option.type === 'local' ? LockIcon : CloudIcon

                    return (
                      <button
                        key={option.type}
                        type="button"
                        onClick={() => setVaultType(option.type)}
                        className={`flex min-h-[138px] flex-col items-start gap-3 rounded-[var(--radius-md)] border p-4 text-left transition-all ${
                          isSelected
                            ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--text-primary)] shadow-[var(--glow-blue)]'
                            : 'border-[var(--border-input)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:border-[var(--accent-blue-bright)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-3)] text-[var(--accent-blue-bright)]">
                          <Icon size={20} />
                        </span>
                        <span className="font-semibold">{option.title}</span>
                        <span className="text-xs leading-relaxed text-[var(--text-muted)]">{option.description}</span>
                      </button>
                    )
                  })}
                </div>

                {vaultType === 'local' && (
                  <p className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[color-mix(in_oklab,var(--color-warning)_12%,var(--bg-surface-1))] px-3 py-2 text-xs font-medium text-[var(--color-warning)]">
                    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                      <WarningTriangleIcon size={14} />
                    </span>
                    <span>Local vaults stay on this device and do not use sync. You can add a cloud vault later.</span>
                  </p>
                )}

                {error && (
                  <p className="flex items-start gap-2 rounded-[var(--radius-md)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-3 py-2 text-sm text-[var(--color-danger)]">
                    <WarningTriangleIcon size={16} />
                    <span>{error}</span>
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void handleCreate()}
                  className="flex w-full items-center justify-center gap-2 rounded-[var(--radius-md)] bg-[var(--accent)] py-3 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--glow-blue)] transition-colors hover:bg-[var(--accent-hover)]"
                >
                  <VaultIcon size={16} />
                  Create Vault and Open Data Bank
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
