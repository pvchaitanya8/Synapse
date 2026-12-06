import { useState } from 'react'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useCaptureStore } from '../store/captureStore'

export default function VaultBrowserScreen() {
  const vaults = useWorkspaceStore((state) => state.vaults)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const setActiveVault = useWorkspaceStore((state) => state.setActiveVault)
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  
  const captures = useCaptureStore((state) => state.captures)
  const [carouselIndex, setCarouselIndex] = useState(0)

  const handleOpenVault = () => {
    setActiveView('knowledge-graph')
  }

  const handleCreateVault = () => {
    window.dispatchEvent(new Event('open-create-vault'))
  }

  const maxVisibleCaptures = 5
  const visibleCaptures = captures.slice(carouselIndex, carouselIndex + maxVisibleCaptures)

  return (
    <div className="flex h-full flex-col bg-[var(--bg-base)] text-[var(--text-primary)]">
      <div className="flex shrink-0 items-center px-6 py-4">
        <span className="font-mono text-sm text-[var(--text-secondary)]">∞ &gt; Data Explorer</span>
      </div>

      <div className="flex flex-1 gap-6 overflow-hidden px-6 pb-6">
        {/* Left Panel (~55%) */}
        <div className="panel-card flex w-[55%] flex-col rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
            <span className="font-mono text-sm tracking-[3px] text-[var(--text-muted)]">VAULTS</span>
            <span className="text-[var(--text-muted)]">↕</span>
          </div>

          <div className="flex-1 overflow-y-auto overflow-x-hidden p-6 [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:bg-[var(--accent-blue-deep)] [&::-webkit-scrollbar-thumb]:rounded-full">
            <div className="grid grid-cols-3 gap-3">
              {vaults.map((vault) => {
                const isActive = vault.id === activeVaultId
                return (
                  <button
                    key={vault.id}
                    onClick={() => setActiveVault(vault.id)}
                    className={`group flex flex-col items-center justify-center rounded-[var(--radius-md)] border p-4 transition-all hover:bg-[var(--bg-surface-2)] ${
                      isActive ? 'border-[var(--border-panel)] bg-[var(--bg-surface-3)]' : 'border-transparent bg-transparent'
                    }`}
                  >
                    <div className="relative mb-3 flex h-16 w-16 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] text-2xl">
                      {vault.vault_type === 'local' ? '🔒' : '☁️'}
                      {isActive && (
                        <div className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-[var(--color-success)] shadow-[0_0_8px_var(--color-success)]"></div>
                      )}
                    </div>
                    <span className="font-mono text-sm text-[var(--text-primary)] truncate w-full text-center">{vault.name}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-6 py-4">
            <button
              onClick={handleCreateVault}
              className="rounded-[var(--radius-pill)] px-4 py-2 font-ui text-sm text-[var(--accent-blue-bright)] transition-colors hover:bg-[var(--accent-surface)]"
            >
              New +
            </button>
            <button
              onClick={handleOpenVault}
              className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-6 py-2 font-ui text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-blue-mid)]"
            >
              Open ▶
            </button>
          </div>
        </div>

        {/* Right Panel (~45%) */}
        <div className="panel-card flex w-[45%] flex-col rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
            <span className="font-mono text-sm tracking-[3px] text-[var(--text-muted)]">Q CARDS</span>
            <button
              onClick={() => setActiveView('inbox')}
              className="text-sm text-[var(--accent-blue-bright)] hover:underline"
            >
              View All
            </button>
          </div>

          <div className="flex flex-1 flex-col justify-center p-6">
            {captures.length === 0 ? (
              <div className="text-center font-mono text-sm text-[var(--text-muted)]">No captures yet</div>
            ) : (
              <div className="relative flex items-center">
                <button
                  onClick={() => setCarouselIndex(Math.max(0, carouselIndex - 1))}
                  disabled={carouselIndex === 0}
                  className="absolute left-0 z-10 flex h-8 w-8 -translate-x-4 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  ◀
                </button>

                <div className="flex w-full gap-4 overflow-hidden px-4">
                  {visibleCaptures.map((capture) => (
                    <div
                      key={capture.id}
                      className="flex h-[120px] min-w-[200px] flex-1 flex-col rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] p-4 shadow-[var(--glow-panel)]"
                    >
                      <p className="line-clamp-2 font-mono text-sm text-[var(--text-primary)]">{capture.body}</p>
                    </div>
                  ))}
                </div>

                <button
                  onClick={() => setCarouselIndex(Math.min(captures.length - maxVisibleCaptures, carouselIndex + 1))}
                  disabled={carouselIndex >= captures.length - maxVisibleCaptures}
                  className="absolute right-0 z-10 flex h-8 w-8 translate-x-4 items-center justify-center rounded-full border border-[var(--border-panel)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  ▶
                </button>
              </div>
            )}
          </div>

          <div className="flex shrink-0 justify-end p-6">
            <button
              onClick={() => setActiveView('inbox')}
              className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-4 py-2 font-ui text-sm font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-blue-mid)]"
            >
              New +
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
