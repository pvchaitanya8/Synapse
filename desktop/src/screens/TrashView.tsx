import { useEffect, useMemo, useState } from 'react'
import ConfirmDialog from '../components/ConfirmDialog'
import { CanvasIcon, FolderIcon, PageIcon, StarIcon } from '../components/icons'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Canvas, Folder, Page } from '../types/workspace'

type DeletedItem =
  | (Folder & { type: 'folder'; title: string })
  | (Page & { type: 'page' })
  | (Canvas & { type: 'canvas' })

type PendingPermanentDelete = {
  id: string
  type: DeletedItem['type']
  title: string
}

export default function TrashView() {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const folders = useWorkspaceStore((state) => state.folders)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const loadTrashItems = useWorkspaceStore((state) => state.loadTrashItems)
  const restoreFolder = useWorkspaceStore((state) => state.restoreFolder)
  const restorePage = useWorkspaceStore((state) => state.restorePage)
  const restoreCanvas = useWorkspaceStore((state) => state.restoreCanvas)
  const permanentlyDeleteFolder = useWorkspaceStore((state) => state.permanentlyDeleteFolder)
  const permanentlyDeletePage = useWorkspaceStore((state) => state.permanentlyDeletePage)
  const permanentlyDeleteCanvas = useWorkspaceStore((state) => state.permanentlyDeleteCanvas)

  const [pendingPermanentDelete, setPendingPermanentDelete] = useState<PendingPermanentDelete | null>(null)
  const [busyItemKey, setBusyItemKey] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    if (!activeVaultId) return
    void loadTrashItems(activeVaultId)
  }, [activeVaultId, loadTrashItems])

  const deletedItems = useMemo<DeletedItem[]>(
    () => [
      ...folders
        .filter((folder) => folder.vault_id === activeVaultId && folder.is_deleted)
        .map((folder) => ({ ...folder, title: folder.name, type: 'folder' as const })),
      ...pages
        .filter((page) => page.vault_id === activeVaultId && page.is_deleted)
        .map((page) => ({ ...page, type: 'page' as const })),
      ...canvases
        .filter((canvas) => canvas.vault_id === activeVaultId && canvas.is_deleted)
        .map((canvas) => ({ ...canvas, type: 'canvas' as const })),
    ].sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()),
    [activeVaultId, canvases, folders, pages],
  )

  const getItemIcon = (item: DeletedItem) => {
    if (item.type === 'folder') return <FolderIcon size={24} />
    if (item.type === 'page') return <PageIcon size={24} />
    return <CanvasIcon size={24} />
  }

  const restoreItem = async (item: DeletedItem) => {
    const itemKey = `${item.type}:${item.id}`
    setBusyItemKey(itemKey)
    setActionError(null)
    try {
      if (item.type === 'folder') await restoreFolder(item.id)
      else if (item.type === 'page') await restorePage(item.id)
      else await restoreCanvas(item.id)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `Failed to restore "${item.title}".`)
    } finally {
      setBusyItemKey(null)
    }
  }

  const deletePermanently = async () => {
    if (!pendingPermanentDelete) return

    const itemKey = `${pendingPermanentDelete.type}:${pendingPermanentDelete.id}`
    setBusyItemKey(itemKey)
    setActionError(null)
    try {
      if (pendingPermanentDelete.type === 'folder') await permanentlyDeleteFolder(pendingPermanentDelete.id)
      else if (pendingPermanentDelete.type === 'page') await permanentlyDeletePage(pendingPermanentDelete.id)
      else await permanentlyDeleteCanvas(pendingPermanentDelete.id)
      setPendingPermanentDelete(null)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `Failed to permanently delete "${pendingPermanentDelete.title}".`)
    } finally {
      setBusyItemKey(null)
    }
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg-base)] text-[var(--text-primary)]">
      <div className="flex shrink-0 items-center border-b border-[var(--border-subtle)] px-6 py-4">
        <span className="font-mono text-sm text-[var(--text-secondary)]">
          Vault / <span className="text-[var(--color-danger)]">Trash</span>
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {actionError && (
          <div className="mb-4 rounded-[var(--radius-md)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-4 py-3 text-sm text-[var(--color-danger)]">
            {actionError}
          </div>
        )}

        {deletedItems.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-[var(--text-muted)]">
            <span className="font-mono text-sm">No items in Trash</span>
          </div>
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
            {deletedItems.map((item) => {
              const itemKey = `${item.type}:${item.id}`
              const isBusy = busyItemKey === itemKey

              return (
                <div
                  key={itemKey}
                  className="flex min-h-[156px] flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center text-[var(--accent-blue-bright)]" aria-hidden="true">
                      {getItemIcon(item)}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate font-mono text-xs text-[var(--text-primary)]">{item.title}</span>
                      <span className="text-xs capitalize text-[var(--text-muted)]">{item.type}</span>
                    </div>
                    {item.type === 'page' && item.is_pinned && <StarIcon size={14} className="shrink-0 text-[var(--accent-blue-bright)]" />}
                  </div>

                  <div className="mt-auto flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void restoreItem(item)}
                      className="rounded-[var(--radius-sm)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingPermanentDelete({ id: item.id, type: item.type, title: item.title })}
                      className="rounded-[var(--radius-sm)] px-3 py-1.5 text-sm font-semibold text-[var(--color-danger)] transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Delete permanently
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {pendingPermanentDelete && (
        <ConfirmDialog
          title="Delete permanently?"
          body={`This will permanently delete "${pendingPermanentDelete.title}". This action cannot be undone.`}
          confirmLabel="Delete permanently"
          isDanger
          isBusy={busyItemKey === `${pendingPermanentDelete.type}:${pendingPermanentDelete.id}`}
          onCancel={() => setPendingPermanentDelete(null)}
          onConfirm={() => void deletePermanently()}
        />
      )}
    </div>
  )
}
