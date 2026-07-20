import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { CanvasIcon, FolderIcon, PageIcon, PlusIcon, SearchIcon } from './icons'

interface VaultOverviewProps {
  vaultId: string
}

type CreateType = 'page' | 'canvas' | 'folder'

export default function VaultOverview({ vaultId }: VaultOverviewProps) {
  const vaults = useWorkspaceStore((state) => state.vaults)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore((state) => state.setActiveCanvas)
  const createPage = useWorkspaceStore((state) => state.createPage)
  const createCanvas = useWorkspaceStore((state) => state.createCanvas)
  const createFolder = useWorkspaceStore((state) => state.createFolder)

  const [isFabOpen, setIsFabOpen] = useState(false)
  const [createType, setCreateType] = useState<CreateType | null>(null)
  const [createValue, setCreateValue] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const createDialogRef = useRef<HTMLDivElement>(null)
  const createInputRef = useRef<HTMLInputElement>(null)

  const vault = vaults.find((v) => v.id === vaultId)

  const closeCreateDialog = useCallback(() => {
    setCreateType(null)
    setCreateValue('')
    setCreateError(null)
    setIsCreating(false)
  }, [])

  useFocusTrap(createDialogRef, {
    active: createType !== null,
    onEscape: closeCreateDialog,
    initialFocusRef: createInputRef,
  })

  const recentItems = useMemo(() => {
    const vaultPages = pages
      .filter((page) => page.vault_id === vaultId && !page.is_deleted)
      .map((page) => ({ ...page, type: 'page' as const }))
    const vaultCanvases = canvases
      .filter((canvas) => canvas.vault_id === vaultId && !canvas.is_deleted)
      .map((canvas) => ({ ...canvas, type: 'canvas' as const }))

    return [...vaultPages, ...vaultCanvases]
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      .slice(0, 5)
  }, [pages, canvases, vaultId])

  if (!vault) return null

  const handleFabAction = (action: CreateType) => {
    setIsFabOpen(false)
    setCreateType(action)
    setCreateValue('')
    setCreateError(null)
  }

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!createType || isCreating) return

    const value = createValue.trim()
    if (!value) {
      setCreateError(createType === 'folder' ? 'Folder name is required.' : 'Title is required.')
      return
    }

    setIsCreating(true)
    setCreateError(null)
    try {
      if (createType === 'page') {
        await createPage(vaultId, null, value)
      } else if (createType === 'canvas') {
        await createCanvas(vaultId, null, value)
      } else {
        await createFolder(vaultId, value, null)
      }
      closeCreateDialog()
    } catch {
      setCreateError(`Could not create ${createType}.`)
      setIsCreating(false)
    }
  }

  const createLabel = createType === 'folder' ? 'New Folder' : createType === 'canvas' ? 'New Canvas' : 'New Page'
  const createPlaceholder = createType === 'folder' ? 'Folder name' : 'Title'

  return (
    <div className="flex h-full gap-6 bg-[var(--bg-base)] p-6 text-[var(--text-primary)]">
      <div className="panel-card flex w-[60%] flex-col rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
          <span className="font-mono text-sm text-[var(--text-secondary)]">Vault / {vault.name}</span>
          <div className="flex gap-2 text-[var(--text-secondary)]">
            <button
              type="button"
              aria-label="Search neural preview"
              className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            >
              <SearchIcon size={16} />
            </button>
            <button
              type="button"
              aria-label="Open neural map"
              onClick={() => setActiveView('knowledge-graph')}
              className="rounded-[var(--radius-sm)] px-3 py-1.5 text-xs transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            >
              Open
            </button>
          </div>
        </div>
        <div className="flex-1 p-6">
          <div className="flex h-full w-full items-center justify-center rounded-[var(--radius-md)] bg-[var(--bg-surface-2)]">
            <span className="font-mono text-[var(--text-muted)]">Neural Map Preview</span>
          </div>
        </div>
      </div>

      <div className="relative flex w-[40%] flex-col gap-8 rounded-[var(--radius-card)] p-6">
        <div>
          <h1 className="font-ui text-lg font-bold text-[var(--text-primary)]">{vault.name}</h1>
          <p className="mt-2 line-clamp-2 font-ui text-sm text-[var(--text-secondary)]">
            Central repository for {vault.name} assets. All data is encrypted and managed securely within Synapse.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setActiveView('vault-browser')}
            className="w-full rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-4 py-3 text-left font-ui text-sm transition-colors hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)]"
          >
            Data Explorer
          </button>
          <button
            type="button"
            className="w-full rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-4 py-3 text-left font-ui text-sm transition-colors hover:bg-[var(--bg-surface-3)]"
          >
            <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[var(--color-success)] shadow-[0_0_8px_var(--color-success)]" />
            Sync
          </button>
          <button
            type="button"
            className="w-full rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-4 py-3 text-left font-ui text-sm transition-colors hover:bg-[var(--bg-surface-3)]"
          >
            <span className="mr-2 inline-block h-2 w-2 rounded-full bg-[var(--color-warning)] shadow-[0_0_8px_var(--color-warning)]" />
            Tag Manager
          </button>
        </div>

        <div className="flex flex-1 flex-col">
          <span className="mb-4 font-mono text-xs tracking-[3px] text-[var(--text-muted)]">RECENT</span>
          <div className="flex flex-col gap-2 overflow-y-auto">
            {recentItems.length === 0 ? (
              <span className="font-mono text-sm text-[var(--text-muted)]">No recent items</span>
            ) : (
              recentItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => (item.type === 'page' ? setActivePage(item.id) : setActiveCanvas(item.id))}
                  className="flex items-center gap-3 rounded-[var(--radius-md)] p-2 text-left transition-colors hover:bg-[var(--bg-surface-2)]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center text-[var(--accent-blue-bright)]" aria-hidden="true">
                    {item.type === 'page' ? <PageIcon size={18} /> : <CanvasIcon size={18} />}
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-mono text-sm text-[var(--text-primary)]">{item.title}</span>
                    <span className="font-mono text-xs text-[var(--text-secondary)]">
                      {new Date(item.updated_at).toLocaleDateString()}
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="absolute bottom-6 right-6">
          {isFabOpen && (
            <div className="absolute bottom-14 right-0 z-50 w-48 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] py-1 shadow-lg">
              <button
                type="button"
                onClick={() => handleFabAction('page')}
                aria-label="Create page"
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--accent-blue-bright)]"
              >
                <PageIcon size={16} /> New Page
              </button>
              <button
                type="button"
                onClick={() => handleFabAction('canvas')}
                aria-label="Create canvas"
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--accent-blue-bright)]"
              >
                <CanvasIcon size={16} /> New Canvas
              </button>
              <button
                type="button"
                onClick={() => handleFabAction('folder')}
                aria-label="Create folder"
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--accent-blue-bright)]"
              >
                <FolderIcon size={16} /> New Folder
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setIsFabOpen(!isFabOpen)}
            aria-label="Open create menu"
            aria-expanded={isFabOpen}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-[var(--text-primary)] shadow-[var(--glow-blue)] transition-transform hover:scale-105"
          >
            <PlusIcon size={24} />
          </button>
        </div>
      </div>

      {createType && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-[color-mix(in_oklab,var(--bg-void)_72%,transparent)] p-4">
          <div
            ref={createDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="vault-overview-create-title"
            tabIndex={-1}
            className="w-full max-w-md rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-5 shadow-xl outline-none"
          >
            <form onSubmit={submitCreate}>
              <h2 id="vault-overview-create-title" className="font-ui text-lg font-semibold text-[var(--text-primary)]">
                {createLabel}
              </h2>
              <label
                className="mt-4 block text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]"
                htmlFor="vault-overview-create-input"
              >
                {createPlaceholder}
              </label>
              <input
                ref={createInputRef}
                id="vault-overview-create-input"
                value={createValue}
                onChange={(event) => {
                  setCreateValue(event.target.value)
                  setCreateError(null)
                }}
                className="mt-2 w-full rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue-bright)]"
                placeholder={createPlaceholder}
              />
              {createError && <p className="mt-2 text-sm text-[var(--color-danger)]">{createError}</p>}
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={closeCreateDialog}
                  className="rounded-[var(--radius-md)] px-4 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
                  disabled={isCreating}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-[var(--radius-md)] bg-[var(--accent-blue-bright)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:opacity-60"
                  disabled={isCreating}
                >
                  {isCreating ? 'Creating...' : 'Create'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
