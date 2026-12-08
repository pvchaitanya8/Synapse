import { useWorkspaceStore } from '../store/workspaceStore'
import { CloudIcon, LockIcon } from './icons'

interface AirGapBlockerProps {
  feature: string
}

export default function AirGapBlocker({ feature }: AirGapBlockerProps) {
  const setActiveVault = useWorkspaceStore((state) => state.setActiveVault)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const firstCloudVault = vaults.find((vault) => vault.vault_type === 'cloud')

  return (
    <div className="flex h-full flex-col items-center justify-center gap-5 bg-[var(--surface-0)] p-8 text-center">
      <div className="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--surface-2)] text-[var(--accent)] shadow-[var(--shadow-card)]">
        <LockIcon size={34} />
      </div>

      <h2 className="text-xl font-semibold text-[var(--text-primary)]">
        {feature} is unavailable in Local Vault
      </h2>

      <p className="max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
        You are viewing a <strong>Local Vault</strong>. To protect your privacy,{' '}
        <strong>{feature}</strong> and all cloud-synced features are disabled.
        Your local data never leaves this device.
      </p>

      {firstCloudVault && (
        <button
          className="mt-2 inline-flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--accent)] px-5 py-2 text-sm font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--text-on-accent)]"
          onClick={() => setActiveVault(firstCloudVault.id)}
        >
          <CloudIcon size={16} />
          Switch to {firstCloudVault.name}
        </button>
      )}
    </div>
  )
}
