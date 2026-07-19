import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { CanvasIcon, CheckIcon, ChevronRightIcon, CloseIcon, ClockIcon, FolderIcon, GridIcon, ListIcon, PageIcon, PlusIcon, StarIcon } from '../components/icons'
import ConfirmDialog from '../components/ConfirmDialog'
import PageTemplateModal from '../components/PageTemplateModal'
import { useWorkspaceStore, type FolderBrowserSort, type PageTemplate } from '../store/workspaceStore'
import { clearFolderDragPayload, folderBrowserDragType, getFolderDragPayload, setFolderDragPayload, type FolderDragPayload } from '../utils/folderDrag'

type BrowserItemType = 'page' | 'canvas' | 'folder'
type BrowserView = 'list' | 'grid'
type BrowserScope = 'folder' | 'favorites' | 'recent'
type DropState = 'valid' | 'invalid'
type BatchItemStatus = 'pending' | 'success' | 'failure'
type BatchNoticeKind = 'info' | 'error' | 'success'

interface BrowserItem {
  id: string
  type: BrowserItemType
  name: string
  updatedAt: string
  isPinned?: boolean
}

interface BreadcrumbCrumb {
  id: string | null
  name: string
}

interface BatchFeedbackItem {
  key: string
  name: string
  type: BrowserItemType
  status: BatchItemStatus
  message?: string
}

interface BatchNotice {
  kind: BatchNoticeKind
  message: string
}

const sortLabels: Record<FolderBrowserSort, string> = {
  'type': 'Type',
  'name-asc': 'Name A-Z',
  'name-desc': 'Name Z-A',
  'modified-desc': 'Modified newest',
  'modified-asc': 'Modified oldest',
}

const typeOrder: Record<BrowserItemType, number> = {
  folder: 0,
  page: 1,
  canvas: 2,
}

const FOLDER_BROWSER_FOCUS_KEY = 'synapse.folderBrowser.focusKey'

function getLastFolderBrowserFocusKey(): string | null {
  return window.sessionStorage.getItem(FOLDER_BROWSER_FOCUS_KEY)
}

function setLastFolderBrowserFocusKey(key: string): void {
  window.sessionStorage.setItem(FOLDER_BROWSER_FOCUS_KEY, key)
}

export default function FolderBrowser() {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const folders = useWorkspaceStore((state) => state.folders)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const blocks = useWorkspaceStore((state) => state.blocks)
  const canvasNodes = useWorkspaceStore((state) => state.canvasNodes)

  const createFolder = useWorkspaceStore((state) => state.createFolder)
  const renameFolder = useWorkspaceStore((state) => state.renameFolder)
  const deleteFolder = useWorkspaceStore((state) => state.deleteFolder)
  const moveFolder = useWorkspaceStore((state) => state.moveFolder)
  const renamePage = useWorkspaceStore((state) => state.renamePage)
  const deletePage = useWorkspaceStore((state) => state.deletePage)
  const movePage = useWorkspaceStore((state) => state.movePage)
  const createPageFromTemplate = useWorkspaceStore((state) => state.createPageFromTemplate)
  const createCanvas = useWorkspaceStore((state) => state.createCanvas)
  const renameCanvas = useWorkspaceStore((state) => state.renameCanvas)
  const deleteCanvas = useWorkspaceStore((state) => state.deleteCanvas)
  const moveCanvas = useWorkspaceStore((state) => state.moveCanvas)
  const setPagePinned = useWorkspaceStore((state) => state.setPagePinned)

  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore((state) => state.setActiveCanvas)
  const setActiveFolder = useWorkspaceStore((state) => state.setActiveFolder)
  const activeFolderId = useWorkspaceStore((state) => state.activeFolderId)
  const folderBrowserSort = useWorkspaceStore((state) => state.folderBrowserSort)
  const setFolderBrowserSort = useWorkspaceStore((state) => state.setFolderBrowserSort)

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [selectedItemType, setSelectedItemType] = useState<BrowserItemType | null>(null)
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [contextMenuItem, setContextMenuItem] = useState<BrowserItem | null>(null)
  const [renamingItemId, setRenamingItemId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null)
  const [isCreatingFolder, setIsCreatingFolder] = useState(false)
  const [createFolderError, setCreateFolderError] = useState<string | null>(null)
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [browserView, setBrowserView] = useState<BrowserView>('list')
  const [browserScope, setBrowserScope] = useState<BrowserScope>('folder')
  const [draggedItem, setDraggedItem] = useState<FolderDragPayload | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [dropState, setDropState] = useState<DropState | null>(null)
  const [isMovePickerOpen, setIsMovePickerOpen] = useState(false)
  const [moveDestinationId, setMoveDestinationId] = useState<string | null>(activeFolderId)
  const [batchFeedback, setBatchFeedback] = useState<BatchFeedbackItem[]>([])
  const [batchNotice, setBatchNotice] = useState<BatchNotice | null>(null)
  const [isBatchWorking, setIsBatchWorking] = useState(false)
  const [deleteCandidate, setDeleteCandidate] = useState<BrowserItem | null>(null)
  const [pendingBatchDeleteItems, setPendingBatchDeleteItems] = useState<BrowserItem[] | null>(null)
  const [focusedItemKey, setFocusedItemKey] = useState<string | null>(() => getLastFolderBrowserFocusKey())
  const renameInputRef = useRef<HTMLInputElement>(null)
  const newFolderInputRef = useRef<HTMLInputElement>(null)
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  const activeVault = vaults.find((vault) => vault.id === activeVaultId)
  const vaultFolders = folders.filter((folder) => folder.vault_id === activeVaultId && !folder.is_deleted)
  const currentPages = pages.filter((page) => page.vault_id === activeVaultId && page.folder_id === activeFolderId && !page.is_deleted)
  const currentCanvases = canvases.filter((canvas) => canvas.vault_id === activeVaultId && canvas.folder_id === activeFolderId && !canvas.is_deleted)
  const currentFolders = vaultFolders.filter((folder) => folder.parent_folder_id === activeFolderId)
  const activeFolderName = activeFolderId ? vaultFolders.find((folder) => folder.id === activeFolderId)?.name || 'Unknown' : 'Unfiled'
  const favoritePages = useMemo(
    () => pages.filter((page) => page.vault_id === activeVaultId && page.is_pinned && !page.is_deleted),
    [activeVaultId, pages],
  )
  const recentObjects = useMemo(
    () => [
      ...pages.filter((page) => page.vault_id === activeVaultId && !page.is_deleted),
      ...canvases.filter((canvas) => canvas.vault_id === activeVaultId && !canvas.is_deleted),
    ]
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      .slice(0, 12),
    [activeVaultId, canvases, pages],
  )
  const unsortedBrowserItems = useMemo<BrowserItem[]>(
    () => {
      if (browserScope === 'favorites') {
        return favoritePages.map((page) => ({
          id: page.id,
          type: 'page' as const,
          name: page.title,
          updatedAt: page.updated_at,
          isPinned: page.is_pinned,
        }))
      }

      if (browserScope === 'recent') {
        return recentObjects.map((item) => ({
          id: item.id,
          type: 'viewport_state' in item ? 'canvas' as const : 'page' as const,
          name: item.title,
          updatedAt: item.updated_at,
          isPinned: 'is_pinned' in item ? item.is_pinned : undefined,
        }))
      }

      return [
        ...currentFolders.map((folder) => ({ id: folder.id, type: 'folder' as const, name: folder.name, updatedAt: folder.updated_at })),
        ...currentPages.map((page) => ({ id: page.id, type: 'page' as const, name: page.title, updatedAt: page.updated_at, isPinned: page.is_pinned })),
        ...currentCanvases.map((canvas) => ({ id: canvas.id, type: 'canvas' as const, name: canvas.title, updatedAt: canvas.updated_at })),
      ]
    },
    [browserScope, currentCanvases, currentFolders, currentPages, favoritePages, recentObjects],
  )
  const browserItems = useMemo<BrowserItem[]>(
    () => {
      const sortedItems = [...unsortedBrowserItems]
      sortedItems.sort((a, b) => {
        if (folderBrowserSort === 'name-asc') return a.name.localeCompare(b.name)
        if (folderBrowserSort === 'name-desc') return b.name.localeCompare(a.name)
        if (folderBrowserSort === 'modified-desc') return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        if (folderBrowserSort === 'modified-asc') return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()
        const typeCompare = typeOrder[a.type] - typeOrder[b.type]
        return typeCompare === 0 ? a.name.localeCompare(b.name) : typeCompare
      })
      return sortedItems
    },
    [folderBrowserSort, unsortedBrowserItems],
  )
  const totalItems = browserItems.length
  const activeBrowserLabel =
    browserScope === 'favorites'
      ? 'Favorites'
      : browserScope === 'recent'
        ? 'Recent'
        : activeFolderName
  const breadcrumbPath = useMemo<BreadcrumbCrumb[]>(() => {
    const path: BreadcrumbCrumb[] = [{ id: null, name: activeVault?.name ?? 'Vault' }]
    let current = activeFolderId
    const visited = new Set<string>()

    while (current && !visited.has(current)) {
      visited.add(current)
      const folder = vaultFolders.find((item) => item.id === current)
      if (!folder) break
      path.splice(1, 0, { id: folder.id, name: folder.name })
      current = folder.parent_folder_id
    }

    return path
  }, [activeFolderId, activeVault?.name, vaultFolders])
  const isMultiSelect = selectedKeys.size > 0

  const getItemKey = (item: BrowserItem) => `${item.type}:${item.id}`

  const allBrowserItems = useMemo<BrowserItem[]>(
    () => [
      ...vaultFolders.map((folder) => ({ id: folder.id, type: 'folder' as const, name: folder.name, updatedAt: folder.updated_at })),
      ...pages
        .filter((page) => page.vault_id === activeVaultId && !page.is_deleted)
        .map((page) => ({ id: page.id, type: 'page' as const, name: page.title, updatedAt: page.updated_at, isPinned: page.is_pinned })),
      ...canvases
        .filter((canvas) => canvas.vault_id === activeVaultId && !canvas.is_deleted)
        .map((canvas) => ({ id: canvas.id, type: 'canvas' as const, name: canvas.title, updatedAt: canvas.updated_at })),
    ],
    [activeVaultId, canvases, pages, vaultFolders],
  )

  const itemByKey = useMemo(
    () => new Map(allBrowserItems.map((item) => [getItemKey(item), item])),
    [allBrowserItems],
  )
  const selectedItems = useMemo(
    () => Array.from(selectedKeys).map((key) => itemByKey.get(key)).filter((item): item is BrowserItem => Boolean(item)),
    [itemByKey, selectedKeys],
  )
  const selectedPageItems = selectedItems.filter((item) => item.type === 'page')
  const batchFavoritePinnedState = selectedPageItems.some((item) => !item.isPinned)

  const isDescendantFolder = (folderId: string, candidateParentId: string): boolean => {
    let current: string | null = candidateParentId
    const visited = new Set<string>()

    while (current) {
      if (current === folderId) return true
      if (visited.has(current)) return true
      visited.add(current)
      current = vaultFolders.find((folder) => folder.id === current)?.parent_folder_id ?? null
    }

    return false
  }

  const readDragPayload = (event: ReactDragEvent): FolderDragPayload | null => {
    const rawPayload = event.dataTransfer.getData(folderBrowserDragType)
    if (!rawPayload) return draggedItem ?? getFolderDragPayload()

    try {
      const payload = JSON.parse(rawPayload) as FolderDragPayload
      if (payload.type !== 'folder' && payload.type !== 'page' && payload.type !== 'canvas') return null
      if (!payload.id) return null
      return payload
    } catch {
      return draggedItem ?? getFolderDragPayload()
    }
  }

  const getDragItems = (payload: FolderDragPayload | null): FolderDragPayload[] => {
    if (!payload) return []
    const payloadKey = `${payload.type}:${payload.id}`
    if (!selectedKeys.has(payloadKey)) return [payload]

    const selectedDragItems = selectedItems.map((item) => ({ id: item.id, type: item.type }))
    return selectedDragItems.length > 0 ? selectedDragItems : [payload]
  }

  const validateMoveItems = (items: FolderDragPayload[], targetFolderId: string | null, requireFolderScope = false): string | null => {
    if (requireFolderScope && browserScope !== 'folder') return 'Drag moves are available in Folder scope only.'
    if (items.length === 0) return 'Select at least one item to move.'

    for (const item of items) {
      if (item.type !== 'folder') continue
      const folderName = vaultFolders.find((folder) => folder.id === item.id)?.name ?? 'Folder'
      if (targetFolderId === item.id) return `"${folderName}" cannot be moved into itself.`
      if (targetFolderId && isDescendantFolder(item.id, targetFolderId)) {
        return `"${folderName}" cannot be moved into one of its own subfolders.`
      }
    }

    return null
  }

  const canDropOnFolder = (payload: FolderDragPayload | null, targetFolderId: string | null): boolean => {
    return validateMoveItems(getDragItems(payload), targetFolderId, true) === null
  }

  const clearDropState = () => {
    setDropTargetId(null)
    setDropState(null)
  }

  const moveItems = async (items: FolderDragPayload[], targetFolderId: string | null) => {
    for (const item of items) {
      if (item.type === 'folder') await moveFolder(item.id, targetFolderId)
      else if (item.type === 'page') await movePage(item.id, targetFolderId)
      else await moveCanvas(item.id, targetFolderId)
    }
  }

  const handleDragStart = (event: ReactDragEvent, item: BrowserItem) => {
    if (browserScope !== 'folder' || renamingItemId === item.id) {
      event.preventDefault()
      return
    }

    const payload: FolderDragPayload = { id: item.id, type: item.type }
    const dragItems = getDragItems(payload)
    setDraggedItem(payload)
    setFolderDragPayload(payload)
    setBatchNotice(null)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(folderBrowserDragType, JSON.stringify(payload))
    event.dataTransfer.setData('text/plain', dragItems.length > 1 ? `${dragItems.length} selected items` : item.name)
  }

  const handleDragEnd = () => {
    setDraggedItem(null)
    clearFolderDragPayload()
    clearDropState()
  }

  const handleDropTargetDragOver = (event: ReactDragEvent, targetFolderId: string | null) => {
    event.stopPropagation()
    const payload = readDragPayload(event)
    const isValid = canDropOnFolder(payload, targetFolderId)
    setDropTargetId(targetFolderId)
    setDropState(isValid ? 'valid' : 'invalid')
    event.dataTransfer.dropEffect = isValid ? 'move' : 'none'
    event.preventDefault()
  }

  const handleDropTargetDrop = async (event: ReactDragEvent, targetFolderId: string | null) => {
    event.stopPropagation()
    event.preventDefault()
    const payload = readDragPayload(event)
    const dragItems = getDragItems(payload)
    const invalidReason = validateMoveItems(dragItems, targetFolderId, true)
    const isValid = invalidReason === null
    clearDropState()
    setDraggedItem(null)
    clearFolderDragPayload()
    if (!payload || !isValid) {
      if (invalidReason) setBatchNotice({ kind: 'error', message: invalidReason })
      return
    }
    await moveItems(dragItems, targetFolderId)
    if (dragItems.length > 1) {
      setSelectedKeys(new Set())
      setBatchNotice({ kind: 'success', message: `Moved ${dragItems.length} selected items.` })
    }
  }

  useEffect(() => {
    if (!renamingItemId) return
    renameInputRef.current?.focus()
    renameInputRef.current?.select()
  }, [renamingItemId])

  useEffect(() => {
    if (!isCreatingFolder) return
    newFolderInputRef.current?.focus()
  }, [isCreatingFolder])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (browserItems.length === 0) {
        setFocusedItemKey(null)
        return
      }

      const visibleKeys = new Set(browserItems.map(getItemKey))
      if (focusedItemKey && visibleKeys.has(focusedItemKey)) return

      const lastFocusKey = getLastFolderBrowserFocusKey()
      const restoredKey = lastFocusKey && visibleKeys.has(lastFocusKey)
        ? lastFocusKey
        : getItemKey(browserItems[0])
      setFocusedItemKey(restoredKey)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [browserItems, focusedItemKey])

  const clearSelection = () => {
    setContextMenuPos(null)
    setSelectedItemId(null)
    setSelectedItemType(null)
  }

  const resetCreateFolder = () => {
    setIsCreatingFolder(false)
    setNewFolderName('')
    setCreateFolderError(null)
  }

  const toggleSelected = (item: BrowserItem) => {
    const key = getItemKey(item)
    setSelectedKeys((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const clearMultiSelect = () => {
    setSelectedKeys(new Set())
    setBatchFeedback([])
    setBatchNotice(null)
    setIsMovePickerOpen(false)
  }

  const updateBatchFeedback = (key: string, updates: Partial<BatchFeedbackItem>) => {
    setBatchFeedback((previous) => previous.map((item) => (item.key === key ? { ...item, ...updates } : item)))
  }

  const openMovePicker = () => {
    if (selectedItems.length === 0) return
    setMoveDestinationId(activeFolderId)
    setBatchFeedback([])
    setBatchNotice(null)
    setIsMovePickerOpen(true)
  }

  const handleBatchMove = async () => {
    const moveItemsList = selectedItems.map((item) => ({ id: item.id, type: item.type }))
    const invalidReason = validateMoveItems(moveItemsList, moveDestinationId)
    if (invalidReason) {
      setBatchNotice({ kind: 'error', message: invalidReason })
      return
    }

    setIsBatchWorking(true)
    setBatchFeedback(selectedItems.map((item) => ({ key: getItemKey(item), name: item.name, type: item.type, status: 'pending' })))

    const failedKeys = new Set<string>()
    for (const item of selectedItems) {
      const key = getItemKey(item)
      try {
        await moveItems([{ id: item.id, type: item.type }], moveDestinationId)
        updateBatchFeedback(key, { status: 'success', message: 'Moved' })
      } catch (error) {
        failedKeys.add(key)
        updateBatchFeedback(key, { status: 'failure', message: error instanceof Error ? error.message : 'Move failed' })
      }
    }

    setIsBatchWorking(false)
    setIsMovePickerOpen(false)
    if (failedKeys.size > 0) {
      setSelectedKeys(new Set(Array.from(selectedKeys).filter((key) => failedKeys.has(key))))
      setBatchNotice({ kind: 'error', message: `${failedKeys.size} item${failedKeys.size === 1 ? '' : 's'} failed to move.` })
    } else {
      setSelectedKeys(new Set())
      setBatchNotice({ kind: 'success', message: `Moved ${selectedItems.length} item${selectedItems.length === 1 ? '' : 's'}.` })
    }
  }

  const handleBatchFavorite = async () => {
    if (selectedPageItems.length === 0) return

    setIsBatchWorking(true)
    setBatchFeedback(selectedPageItems.map((item) => ({ key: getItemKey(item), name: item.name, type: item.type, status: 'pending' })))

    const failedKeys = new Set<string>()
    for (const item of selectedPageItems) {
      const key = getItemKey(item)
      try {
        await setPagePinned(item.id, batchFavoritePinnedState)
        updateBatchFeedback(key, { status: 'success', message: batchFavoritePinnedState ? 'Favorited' : 'Unfavorited' })
      } catch (error) {
        failedKeys.add(key)
        updateBatchFeedback(key, { status: 'failure', message: error instanceof Error ? error.message : 'Favorite update failed' })
      }
    }

    setIsBatchWorking(false)
    setBatchNotice({
      kind: failedKeys.size > 0 ? 'error' : 'success',
      message:
        failedKeys.size > 0
          ? `${failedKeys.size} page${failedKeys.size === 1 ? '' : 's'} failed to update.`
          : `${batchFavoritePinnedState ? 'Favorited' : 'Unfavorited'} ${selectedPageItems.length} page${selectedPageItems.length === 1 ? '' : 's'}.`,
    })
  }

  const requestBatchDelete = () => {
    const itemsToDelete = selectedItems
    if (itemsToDelete.length === 0) return
    setPendingBatchDeleteItems(itemsToDelete)
  }

  const handleBatchDelete = async () => {
    const itemsToDelete = pendingBatchDeleteItems ?? selectedItems
    if (itemsToDelete.length === 0) return

    setIsBatchWorking(true)
    setDeletingItemId(null)
    setBatchNotice(null)
    setBatchFeedback(itemsToDelete.map((item) => ({ key: getItemKey(item), name: item.name, type: item.type, status: 'pending' })))

    const failedKeys = new Set<string>()
    for (const item of itemsToDelete) {
      const key = getItemKey(item)
      try {
        if (item.type === 'page') await deletePage(item.id)
        else if (item.type === 'canvas') await deleteCanvas(item.id)
        else await deleteFolder(item.id)
        updateBatchFeedback(key, { status: 'success', message: 'Deleted' })
      } catch (error) {
        failedKeys.add(key)
        updateBatchFeedback(key, { status: 'failure', message: error instanceof Error ? error.message : 'Delete failed' })
      }
    }

    setIsBatchWorking(false)
    if (failedKeys.size > 0) {
      setSelectedKeys(new Set(Array.from(selectedKeys).filter((key) => failedKeys.has(key))))
      setBatchNotice({ kind: 'error', message: `${failedKeys.size} item${failedKeys.size === 1 ? '' : 's'} failed to delete.` })
    } else {
      setSelectedKeys(new Set())
      setBatchNotice({ kind: 'success', message: `Deleted ${itemsToDelete.length} item${itemsToDelete.length === 1 ? '' : 's'}.` })
    }
    setPendingBatchDeleteItems(null)
  }

  const submitCreateFolder = async (): Promise<boolean> => {
    const folderName = newFolderName.trim()
    if (!folderName) {
      setCreateFolderError('Folder name is required')
      requestAnimationFrame(() => {
        newFolderInputRef.current?.focus()
      })
      return false
    }
    if (!activeVaultId) {
      setCreateFolderError('Select a vault before creating a folder')
      return false
    }

    await createFolder(activeVaultId, folderName, activeFolderId)
    resetCreateFolder()
    return true
  }

  const openTemplateModal = () => {
    setIsTemplateModalOpen(true)
    setDeletingItemId(null)
    setDeleteCandidate(null)
    setRenamingItemId(null)
    setContextMenuItem(null)
    setContextMenuPos(null)
  }

  const selectTemplate = async (template: PageTemplate) => {
    if (!activeVaultId) return
    await createPageFromTemplate(activeVaultId, activeFolderId, template)
    setIsTemplateModalOpen(false)
  }

  const createCanvasInCurrentFolder = async () => {
    if (!activeVaultId) return
    await createCanvas(activeVaultId, activeFolderId, 'Untitled Canvas')
    setDeletingItemId(null)
    setDeleteCandidate(null)
    setRenamingItemId(null)
    setContextMenuItem(null)
    setContextMenuPos(null)
  }

  const togglePageFavorite = async (item: BrowserItem) => {
    if (item.type !== 'page') return
    await setPagePinned(item.id, !item.isPinned)
    setContextMenuItem(null)
    setContextMenuPos(null)
  }

  const handleCreateFolderKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submitCreateFolder()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      resetCreateFolder()
    }
  }

  const startRename = (item: BrowserItem) => {
    setRenamingItemId(item.id)
    setRenameValue(item.name)
    setRenameError(null)
    setDeletingItemId(null)
    setDeleteCandidate(null)
    setContextMenuItem(null)
    setContextMenuPos(null)
  }

  const cancelRename = () => {
    setRenamingItemId(null)
    setRenameValue('')
    setRenameError(null)
  }

  const submitRename = async (item: BrowserItem): Promise<boolean> => {
    const nextName = renameValue.trim()
    if (!nextName) {
      setRenameError(`${item.type === 'folder' ? 'Folder' : item.type === 'page' ? 'Page' : 'Canvas'} name is required`)
      requestAnimationFrame(() => {
        renameInputRef.current?.focus()
      })
      return false
    }
    if (nextName === item.name) {
      cancelRename()
      return true
    }

    if (item.type === 'page') await renamePage(item.id, nextName)
    else if (item.type === 'canvas') await renameCanvas(item.id, nextName)
    else await renameFolder(item.id, nextName)

    cancelRename()
    return true
  }

  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>, item: BrowserItem) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submitRename(item)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancelRename()
    }
  }

  const startDelete = (item: BrowserItem) => {
    setDeleteCandidate(item)
    setRenamingItemId(null)
    setContextMenuItem(null)
    setContextMenuPos(null)
  }

  const confirmDelete = async (item: BrowserItem) => {
    setDeletingItemId(item.id)
    try {
      if (item.type === 'page') await deletePage(item.id)
      else if (item.type === 'canvas') await deleteCanvas(item.id)
      else await deleteFolder(item.id)

      if (selectedItemId === item.id) {
        setSelectedItemId(null)
        setSelectedItemType(null)
      }
      setSelectedKeys((previous) => {
        const next = new Set(previous)
        next.delete(getItemKey(item))
        return next
      })
      setDeleteCandidate(null)
    } finally {
      setDeletingItemId(null)
    }
  }

  const focusBrowserItem = (item: BrowserItem) => {
    const key = getItemKey(item)
    setLastFolderBrowserFocusKey(key)
    setFocusedItemKey(key)
    setSelectedItemId(item.id)
    setSelectedItemType(item.type)
    requestAnimationFrame(() => {
      itemRefs.current.get(key)?.focus()
    })
  }

  const focusBrowserItemAt = (index: number) => {
    if (browserItems.length === 0) return
    const boundedIndex = Math.max(0, Math.min(index, browserItems.length - 1))
    focusBrowserItem(browserItems[boundedIndex])
  }

  const navigateUpOrClearSelection = () => {
    if (selectedKeys.size > 0) {
      clearMultiSelect()
      return
    }

    if (activeFolderId) {
      const parentId = vaultFolders.find((folder) => folder.id === activeFolderId)?.parent_folder_id ?? null
      setActiveFolder(parentId)
      return
    }

    clearSelection()
  }

  const handleItemKeyboardNavigation = (event: ReactKeyboardEvent<HTMLDivElement>, item: BrowserItem) => {
    if (event.defaultPrevented) return
    if (renamingItemId === item.id || isCreatingFolder || isMovePickerOpen || isTemplateModalOpen) return

    const currentIndex = browserItems.findIndex((browserItem) => getItemKey(browserItem) === getItemKey(item))
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusBrowserItemAt(currentIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusBrowserItemAt(currentIndex - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusBrowserItemAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusBrowserItemAt(browserItems.length - 1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      handleDoubleClick(item.id, item.type)
    } else if (event.key === ' ') {
      event.preventDefault()
      focusBrowserItem(item)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      focusBrowserItem(item)
      startDelete(item)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      navigateUpOrClearSelection()
    }
  }

  const handleFolderBrowserKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    if (renamingItemId || isCreatingFolder || isMovePickerOpen || isTemplateModalOpen) return
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement ||
      event.target instanceof HTMLSelectElement
    ) {
      return
    }

    event.preventDefault()
    if (contextMenuPos) {
      setContextMenuPos(null)
      setContextMenuItem(null)
      return
    }
    navigateUpOrClearSelection()
  }

  const handleContextMenu = (event: ReactMouseEvent, item: BrowserItem) => {
    event.preventDefault()
    event.stopPropagation()
    setContextMenuItem(item)
    setContextMenuPos({ x: event.clientX, y: event.clientY })
    setSelectedItemId(item.id)
    setSelectedItemType(item.type)
  }

  const handleDoubleClick = (id: string, type: BrowserItemType) => {
    if (type === 'page') setActivePage(id)
    else if (type === 'canvas') setActiveCanvas(id)
    else setActiveFolder(id)
  }

  const getItemIcon = (type: BrowserItemType): ReactNode => {
    if (type === 'folder') return <FolderIcon size={32} />
    if (type === 'page') return <PageIcon size={32} />
    return <CanvasIcon size={32} />
  }

  const getPreviewContent = () => {
    if (!selectedItemId || !selectedItemType) {
      return <span className="text-[var(--text-muted)]">Select an item to preview</span>
    }

    if (selectedItemType === 'page') {
      const page = pages.find((item) => item.id === selectedItemId)
      const pageBlocks = blocks
        .filter((block) => block.page_id === selectedItemId && !block.is_deleted)
        .sort((a, b) => a.ordering_index.localeCompare(b.ordering_index))
      const content = pageBlocks.map((block) => block.content).join('\n').substring(0, 200)

      return (
        <div className="flex flex-col gap-2">
          <span className="font-ui font-semibold text-[var(--text-primary)]">{page?.title}</span>
          <span className="font-mono text-xs text-[var(--text-secondary)]">{content || 'No content...'}</span>
        </div>
      )
    }

    if (selectedItemType === 'canvas') {
      const canvas = canvases.find((item) => item.id === selectedItemId)
      const nodeCount = canvasNodes.filter((node) => node.canvas_id === selectedItemId).length

      return (
        <div className="flex flex-col gap-2">
          <span className="font-ui font-semibold text-[var(--text-primary)]">{canvas?.title}</span>
          <span className="font-mono text-xs text-[var(--text-secondary)]">{nodeCount} nodes</span>
        </div>
      )
    }

    const folder = folders.find((item) => item.id === selectedItemId)
    const folderItemCount =
      pages.filter((page) => page.folder_id === selectedItemId && !page.is_deleted).length +
      canvases.filter((canvas) => canvas.folder_id === selectedItemId && !canvas.is_deleted).length

    return (
      <div className="flex flex-col gap-2">
        <span className="font-ui font-semibold text-[var(--text-primary)]">{folder?.name}</span>
        <span className="font-mono text-xs text-[var(--text-secondary)]">{folderItemCount} items</span>
      </div>
    )
  }

  const renderMoveDestination = (folderId: string | null, name: string, depth = 0) => {
    const isSelectedDestination = moveDestinationId === folderId
    return (
      <div key={folderId ?? 'root-destination'} className="flex flex-col">
        <button
          type="button"
          onClick={() => setMoveDestinationId(folderId)}
          className={`flex items-center gap-2 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm transition-colors ${
            isSelectedDestination
              ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]'
          }`}
          style={{ paddingLeft: `${12 + depth * 18}px` }}
        >
          <FolderIcon size={16} className="shrink-0" />
          <span className="min-w-0 truncate">{name}</span>
        </button>
        {vaultFolders
          .filter((folder) => folder.parent_folder_id === folderId)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((folder) => renderMoveDestination(folder.id, folder.name, depth + 1))}
      </div>
    )
  }

  const renderItem = (item: BrowserItem) => {
    const itemKey = getItemKey(item)
    const isSelected = selectedKeys.has(getItemKey(item))
    const isCurrentItem = selectedItemId === item.id && selectedItemType === item.type
    const isFocusedItem = focusedItemKey === itemKey
    const itemIcon = getItemIcon(item.type)
    const itemDropState = item.type === 'folder' && dropTargetId === item.id ? dropState : null
    const dropClass =
      itemDropState === 'valid'
        ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-surface)]'
        : itemDropState === 'invalid'
          ? 'border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))]'
          : ''
    const itemShellClass =
      browserView === 'grid'
        ? `group relative flex min-h-[112px] flex-col items-center gap-2 rounded-[var(--radius-md)] p-3 transition-colors outline-none hover:bg-[var(--bg-surface-2)] ${
            isCurrentItem ? 'border border-[var(--border-panel)] bg-[var(--bg-surface-3)]' : 'border border-transparent'
          } ${isFocusedItem ? 'ring-2 ring-[var(--accent-blue-bright)] ring-offset-2 ring-offset-[var(--bg-base)]' : ''} ${dropClass}`
        : `group relative flex min-h-[44px] items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 transition-colors outline-none hover:bg-[var(--bg-surface-2)] ${
            isCurrentItem ? 'border border-[var(--border-panel)] bg-[var(--bg-surface-3)]' : 'border border-transparent'
          } ${isFocusedItem ? 'ring-2 ring-[var(--accent-blue-bright)] ring-offset-2 ring-offset-[var(--bg-base)]' : ''} ${dropClass}`

    return (
    <div key={`${item.type}-${item.id}`} className="flex flex-col">
      <div
        ref={(node) => {
          if (node) itemRefs.current.set(itemKey, node)
          else itemRefs.current.delete(itemKey)
        }}
        role="button"
        tabIndex={isFocusedItem ? 0 : -1}
        draggable={browserScope === 'folder' && renamingItemId !== item.id}
        onDragStart={(event) => handleDragStart(event, item)}
        onDragEnd={handleDragEnd}
        onDragOver={item.type === 'folder' ? (event) => handleDropTargetDragOver(event, item.id) : undefined}
        onDragLeave={item.type === 'folder' ? clearDropState : undefined}
        onDrop={item.type === 'folder' ? (event) => void handleDropTargetDrop(event, item.id) : undefined}
        onClick={(event) => {
          event.stopPropagation()
          focusBrowserItem(item)
        }}
        onFocus={() => {
          setLastFolderBrowserFocusKey(itemKey)
          setFocusedItemKey(itemKey)
          setSelectedItemId(item.id)
          setSelectedItemType(item.type)
        }}
        onKeyDown={(event) => {
          handleItemKeyboardNavigation(event, item)
        }}
        onDoubleClick={(event) => {
          event.stopPropagation()
          handleDoubleClick(item.id, item.type)
        }}
        onContextMenu={(event) => handleContextMenu(event, item)}
        className={itemShellClass}
      >
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            toggleSelected(item)
          }}
          aria-label={`Select ${item.name}`}
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border transition-all ${
            isSelected
              ? 'border-[var(--accent-blue-bright)] bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
              : 'border-[var(--border-subtle)] text-[var(--text-muted)] opacity-0 group-hover:opacity-100'
          } ${isMultiSelect ? 'opacity-100' : ''}`}
        >
          {isSelected && <CheckIcon size={12} />}
        </button>
        <span
          className={`${browserView === 'grid' ? 'h-10 w-10' : 'h-7 w-7'} flex shrink-0 items-center justify-center text-[var(--accent-blue-bright)]`}
          aria-hidden="true"
        >
          {itemIcon}
        </span>
        {renamingItemId === item.id ? (
          <input
            ref={renameInputRef}
            type="text"
            value={renameValue}
            onChange={(event) => {
              setRenameValue(event.target.value)
              setRenameError(null)
            }}
            onKeyDown={(event) => handleRenameKeyDown(event, item)}
            onBlur={() => {
              void submitRename(item)
            }}
            onClick={(event) => event.stopPropagation()}
            aria-invalid={Boolean(renameError)}
            aria-describedby={renameError ? `rename-error-${item.id}` : undefined}
            className={`${browserView === 'grid' ? 'text-center' : 'text-left'} w-full border-b bg-transparent py-0.5 font-mono text-xs text-[var(--text-primary)] outline-none ${
              renameError ? 'border-[var(--color-danger)]' : 'border-[var(--accent-blue-bright)]'
            }`}
          />
        ) : (
          <span className={`${browserView === 'grid' ? 'justify-center text-center' : 'justify-start text-left'} flex w-full min-w-0 items-center gap-1 font-mono text-xs text-[var(--text-primary)]`}>
            <span className="truncate">{item.name}</span>
            {item.type === 'page' && item.isPinned && <StarIcon size={12} className="shrink-0 text-[var(--accent-blue-bright)]" />}
          </span>
        )}
      </div>

      {renamingItemId === item.id && renameError && (
        <span id={`rename-error-${item.id}`} className="mx-3 mt-1 text-xs text-[var(--color-danger)]">
          {renameError}
        </span>
      )}

    </div>
    )
  }

  return (
    <div
      className="relative flex h-full flex-col bg-[var(--bg-base)] text-[var(--text-primary)]"
      onClick={clearSelection}
      onKeyDownCapture={handleFolderBrowserKeyDownCapture}
    >
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[var(--border-subtle)] px-6 py-4">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 font-mono text-sm">
          {breadcrumbPath.map((crumb, index) => {
            const isLast = index === breadcrumbPath.length - 1
            return (
              <span key={crumb.id ?? 'root'} className="flex min-w-0 items-center gap-1.5">
                {index > 0 && <ChevronRightIcon size={12} className="shrink-0 text-[var(--text-muted)]" />}
                <button
                  type="button"
                  disabled={isLast}
                  onDragOver={(event) => {
                    if (crumb.id === null) handleDropTargetDragOver(event, null)
                  }}
                  onDragLeave={crumb.id === null ? clearDropState : undefined}
                  onDrop={(event) => {
                    if (crumb.id === null) void handleDropTargetDrop(event, null)
                  }}
                  onClick={(event) => {
                    event.stopPropagation()
                    setBrowserScope('folder')
                    setActiveFolder(crumb.id)
                  }}
                  className={`max-w-[180px] truncate transition-colors ${
                    crumb.id === null && dropTargetId === null && dropState === 'valid'
                      ? 'rounded-[var(--radius-sm)] bg-[var(--accent-surface)] px-1 text-[var(--accent-blue-bright)]'
                      : crumb.id === null && dropTargetId === null && dropState === 'invalid'
                        ? 'rounded-[var(--radius-sm)] bg-[color-mix(in_oklab,var(--color-danger)_12%,transparent)] px-1 text-[var(--color-danger)]'
                        : isLast
                      ? 'cursor-default font-semibold text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {crumb.name}
                </button>
              </span>
            )
          })}
        </nav>
        <div className="flex shrink-0 items-center gap-2">
          <label className="flex items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs text-[var(--text-muted)]">
            Sort
            <select
              value={folderBrowserSort}
              onChange={(event) => setFolderBrowserSort(event.target.value as FolderBrowserSort)}
              className="bg-transparent text-sm text-[var(--text-primary)] outline-none"
              aria-label="Sort folder items"
            >
              {Object.entries(sortLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-1">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              setBrowserView('list')
            }}
            aria-label="List view"
            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-pill)] transition-colors ${
              browserView === 'list'
                ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ListIcon size={14} />
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation()
              setBrowserView('grid')
            }}
            aria-label="Grid view"
            className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-pill)] transition-colors ${
              browserView === 'grid'
                ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <GridIcon size={14} />
          </button>
          </div>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div className="flex flex-1 flex-col overflow-hidden p-6">
          <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--accent-blue-deep)] [&::-webkit-scrollbar]:h-1">
            <div className="flex shrink-0 items-center gap-1 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-1">
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  setBrowserScope('folder')
                }}
                className={`flex h-7 items-center gap-1.5 rounded-[var(--radius-pill)] px-3 text-xs transition-colors ${
                  browserScope === 'folder'
                    ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FolderIcon size={13} />
                Folder
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  setBrowserScope('favorites')
                }}
                className={`flex h-7 items-center gap-1.5 rounded-[var(--radius-pill)] px-3 text-xs transition-colors ${
                  browserScope === 'favorites'
                    ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <StarIcon size={13} />
                Favorites
              </button>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  setBrowserScope('recent')
                }}
                className={`flex h-7 items-center gap-1.5 rounded-[var(--radius-pill)] px-3 text-xs transition-colors ${
                  browserScope === 'recent'
                    ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <ClockIcon size={13} />
                Recent
              </button>
            </div>
            <button
              type="button"
              onDragOver={(event) => handleDropTargetDragOver(event, null)}
              onDragLeave={clearDropState}
              onDrop={(event) => void handleDropTargetDrop(event, null)}
              onClick={(event) => {
                event.stopPropagation()
                setBrowserScope('folder')
                setActiveFolder(null)
              }}
              className={`whitespace-nowrap rounded-[var(--radius-pill)] px-4 py-1.5 text-sm transition-colors ${
                dropTargetId === null && dropState === 'valid'
                  ? 'border border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                  : dropTargetId === null && dropState === 'invalid'
                    ? 'border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] text-[var(--color-danger)]'
                    : activeFolderId === null
                  ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Unfiled
            </button>
            {vaultFolders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onDragOver={(event) => handleDropTargetDragOver(event, folder.id)}
                onDragLeave={clearDropState}
                onDrop={(event) => void handleDropTargetDrop(event, folder.id)}
                onClick={(event) => {
                  event.stopPropagation()
                  setBrowserScope('folder')
                  setActiveFolder(folder.id)
                }}
                className={`whitespace-nowrap rounded-[var(--radius-pill)] px-4 py-1.5 text-sm transition-colors ${
                  dropTargetId === folder.id && dropState === 'valid'
                    ? 'border border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                    : dropTargetId === folder.id && dropState === 'invalid'
                      ? 'border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] text-[var(--color-danger)]'
                      : activeFolderId === folder.id
                    ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {folder.name}
              </button>
            ))}
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                openTemplateModal()
              }}
              disabled={!activeVaultId}
              className="ml-auto flex h-8 items-center gap-2 rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 text-sm text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <PageIcon size={16} />
              New Page
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                void createCanvasInCurrentFolder()
              }}
              disabled={!activeVaultId}
              className="flex h-8 items-center gap-2 rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 text-sm text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CanvasIcon size={16} />
              New Canvas
            </button>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setIsCreatingFolder(true)
                setCreateFolderError(null)
                setDeletingItemId(null)
                setDeleteCandidate(null)
                setRenamingItemId(null)
              }}
              aria-label="Create folder"
              className="flex h-8 items-center gap-2 rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 text-sm text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
            >
              <PlusIcon size={16} />
              New Folder
            </button>
          </div>

          <div className="mb-6 flex items-center justify-between rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-2">
            <span className="font-mono text-sm text-[var(--text-secondary)]">Desktop / {activeVault?.name} / {activeBrowserLabel}</span>
            <span className="text-[var(--text-muted)]">{totalItems} items</span>
          </div>

          <div className="flex-1 overflow-y-auto">
            {isCreatingFolder && (
              <div
                className={`mb-4 flex flex-col gap-1 rounded-[var(--radius-md)] border bg-[var(--bg-surface-2)] px-3 py-2 ${
                  createFolderError ? 'border-[var(--color-danger)]' : 'border-[var(--accent-blue-bright)]'
                }`}
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex items-center gap-2">
                  <FolderIcon size={16} className="shrink-0 text-[var(--accent-blue-bright)]" />
                  <input
                    ref={newFolderInputRef}
                    type="text"
                    value={newFolderName}
                    onChange={(event) => {
                      setNewFolderName(event.target.value)
                      setCreateFolderError(null)
                    }}
                    onKeyDown={handleCreateFolderKeyDown}
                    onBlur={() => {
                      void submitCreateFolder()
                    }}
                    placeholder="Folder name..."
                    aria-invalid={Boolean(createFolderError)}
                    aria-describedby={createFolderError ? 'create-folder-error' : undefined}
                    className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                  />
                  <button
                    type="button"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={resetCreateFolder}
                    aria-label="Cancel folder creation"
                    className="flex h-6 w-6 items-center justify-center text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
                {createFolderError && (
                  <span id="create-folder-error" className="pl-6 text-xs text-[var(--color-danger)]">
                    {createFolderError}
                  </span>
                )}
              </div>
            )}

            <div className={browserView === 'grid' ? 'grid grid-cols-3 gap-4' : 'flex flex-col gap-2'}>
              {browserItems.map((item) => renderItem(item))}
              {browserItems.length === 0 && (
                <div className="flex h-32 items-center justify-center rounded-[var(--radius-md)] border border-dashed border-[var(--border-subtle)] text-sm text-[var(--text-muted)]">
                  {browserScope === 'favorites'
                    ? 'No favorite pages yet'
                    : browserScope === 'recent'
                      ? 'No recent pages or canvases'
                      : 'This folder is empty'}
                </div>
              )}
            </div>
          </div>

          {isMultiSelect && (
            <div
              className="mt-4 flex shrink-0 flex-wrap items-center gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-4 py-3 shadow-[var(--glow-panel)]"
              onClick={(event) => event.stopPropagation()}
            >
              <span className="mr-1 text-sm font-semibold text-[var(--text-primary)]">{selectedKeys.size} selected</span>
              <button
                type="button"
                onClick={openMovePicker}
                disabled={isBatchWorking}
                className="rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Move to...
              </button>
              <button
                type="button"
                onClick={() => void handleBatchFavorite()}
                disabled={selectedPageItems.length === 0 || isBatchWorking}
                className="rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {batchFavoritePinnedState ? 'Favorite' : 'Unfavorite'}
              </button>
              <button
                type="button"
                onClick={requestBatchDelete}
                disabled={isBatchWorking}
                className="rounded-[var(--radius-sm)] px-2 py-1 text-sm font-semibold text-[var(--color-danger)] transition-opacity hover:opacity-80"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={clearMultiSelect}
                className="ml-auto rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                Clear
              </button>
            </div>
          )}

          {(batchNotice || batchFeedback.length > 0) && (
            <div
              className="mt-3 flex shrink-0 flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] px-4 py-3 text-sm"
              onClick={(event) => event.stopPropagation()}
            >
              {batchNotice && (
                <span
                  className={
                    batchNotice.kind === 'error'
                      ? 'text-[var(--color-danger)]'
                      : batchNotice.kind === 'success'
                        ? 'text-[var(--accent-blue-bright)]'
                        : 'text-[var(--text-secondary)]'
                  }
                >
                  {batchNotice.message}
                </span>
              )}
              {batchFeedback.length > 0 && (
                <div className="grid max-h-28 gap-1 overflow-y-auto pr-1">
                  {batchFeedback.map((item) => (
                    <div key={item.key} className="flex items-center gap-2 text-xs">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          item.status === 'success'
                            ? 'bg-[var(--accent-blue-bright)]'
                            : item.status === 'failure'
                              ? 'bg-[var(--color-danger)]'
                              : 'bg-[var(--text-muted)]'
                        }`}
                      />
                      <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{item.name}</span>
                      <span className={item.status === 'failure' ? 'text-[var(--color-danger)]' : 'text-[var(--text-muted)]'}>
                        {item.message ?? (item.status === 'pending' ? 'Working...' : item.status)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="panel-card flex w-64 flex-col rounded-l-[var(--radius-card)] border-l border-[var(--border-panel)] bg-[var(--bg-surface-1)]">
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">{getPreviewContent()}</div>
          <div className="shrink-0 border-t border-[var(--border-subtle)] p-4 text-center">
            <span className="font-mono text-xs text-[var(--text-muted)]">{totalItems} Items</span>
          </div>
        </div>
      </div>

      {isMovePickerOpen && (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center bg-[var(--overlay-backdrop-light)] px-4"
          onClick={() => setIsMovePickerOpen(false)}
        >
          <div
            className="flex max-h-[70vh] w-full max-w-md flex-col rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="flex min-w-0 flex-col">
                <span className="font-ui text-sm font-semibold text-[var(--text-primary)]">Move selected items</span>
                <span className="text-xs text-[var(--text-muted)]">{selectedItems.length} item{selectedItems.length === 1 ? '' : 's'} selected</span>
              </div>
              <button
                type="button"
                onClick={() => setIsMovePickerOpen(false)}
                aria-label="Close move picker"
                className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
              >
                <CloseIcon size={14} />
              </button>
            </div>

            {batchNotice?.kind === 'error' && (
              <div className="border-b border-[var(--border-subtle)] px-4 py-2 text-xs text-[var(--color-danger)]">
                {batchNotice.message}
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {renderMoveDestination(null, 'Unfiled')}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-4 py-3">
              <button
                type="button"
                onClick={() => setIsMovePickerOpen(false)}
                className="rounded-[var(--radius-sm)] px-3 py-1.5 text-sm text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleBatchMove()}
                disabled={isBatchWorking}
                className="rounded-[var(--radius-sm)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Move
              </button>
            </div>
          </div>
        </div>
      )}

      {contextMenuPos && (
        <div
          className="absolute z-50 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] shadow-lg"
          style={{ top: contextMenuPos.y, left: contextMenuPos.x }}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              if (contextMenuItem) startRename(contextMenuItem)
            }}
            className="w-full px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)]"
          >
            Rename
          </button>
          {contextMenuItem?.type === 'page' && (
            <button
              type="button"
              onClick={() => {
                if (contextMenuItem) void togglePageFavorite(contextMenuItem)
              }}
              className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)]"
            >
              <StarIcon size={14} />
              {contextMenuItem.isPinned ? 'Unfavorite' : 'Favorite'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (contextMenuItem) startDelete(contextMenuItem)
            }}
            className="w-full px-4 py-2 text-left text-sm text-[var(--color-danger)] hover:bg-[var(--bg-surface-3)]"
          >
            Delete
          </button>
        </div>
      )}

      {deleteCandidate && (
        <ConfirmDialog
          title={`Delete "${deleteCandidate.name}"?`}
          body="This item will be moved out of the active workspace list."
          confirmLabel="Delete"
          isDanger
          isBusy={deletingItemId === deleteCandidate.id}
          onCancel={() => {
            setDeleteCandidate(null)
            setDeletingItemId(null)
          }}
          onConfirm={() => void confirmDelete(deleteCandidate)}
        />
      )}

      {pendingBatchDeleteItems && (
        <ConfirmDialog
          title={`Delete ${pendingBatchDeleteItems.length} selected item${pendingBatchDeleteItems.length === 1 ? '' : 's'}?`}
          body="This batch delete affects multiple workspace items. Type DELETE to confirm."
          confirmLabel="Delete selected"
          confirmationText="DELETE"
          confirmationLabel="Type DELETE to confirm this batch delete."
          isDanger
          isBusy={isBatchWorking}
          onCancel={() => setPendingBatchDeleteItems(null)}
          onConfirm={() => void handleBatchDelete()}
        />
      )}

      {isTemplateModalOpen && (
        <PageTemplateModal
          onSelect={(template) => {
            void selectTemplate(template)
          }}
          onClose={() => setIsTemplateModalOpen(false)}
        />
      )}
    </div>
  )
}
