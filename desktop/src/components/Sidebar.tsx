import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useNavigate } from 'react-router-dom'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useThemeStore } from '../store/themeStore'
import { useTagStore } from '../store/tagStore'
import { useCaptureStore } from '../store/captureStore'
import { useSynixStore } from '../store/synixStore'
import { useSettingsStore } from '../store/settingsStore'
import { useAuthStore } from '../store/authStore'
import { useFocusTrap } from '../hooks/useFocusTrap'
import type { Folder } from '../types/workspace'
import { folderBrowserDragType, getFolderDragPayload, type FolderDragPayload } from '../utils/folderDrag'
import {
  CalendarIcon,
  CanvasIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  CloudIcon,
  FolderIcon,
  GraphIcon,
  HelpIcon,
  HomeIcon,
  InboxIcon,
  LockIcon,
  PageIcon,
  PaletteIcon,
  PlusIcon,
  QuestsIcon,
  SearchIcon,
  SettingsIcon,
  StatusCircleIcon,
  SynapseMarkIcon,
  SynixIcon,
  TrashIcon,
  VaultIcon,
  WarningTriangleIcon,
} from './icons'

type InlineCreateType = 'folder' | 'page' | 'canvas' | null
type DropState = 'valid' | 'invalid'

interface VisibleFolderTreeItem {
  folder: Folder
  depth: number
}

interface NavItemProps {
  icon: ReactNode
  label: string
  isActive?: boolean
  onClick: () => void
  rightIcon?: ReactNode | null
  danger?: boolean
}

const NavItem = ({ icon, label, isActive, onClick, rightIcon, danger }: NavItemProps) => {
  const sidebarMode = useWorkspaceStore((state) => state.sidebarMode)
  const isRail = sidebarMode === 'rail'

  return (
    <button
      onClick={onClick}
      aria-label={label}
      aria-current={isActive ? 'page' : undefined}
      title={isRail ? label : undefined}
      className={`flex h-12 w-full items-center transition-colors ${
        isRail ? 'justify-center px-2' : 'justify-between px-4'
      } ${
        isActive
          ? 'border-l-2 border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--accent)]'
          : 'border-l-2 border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]'
      } ${danger ? 'text-[var(--color-danger)]' : ''}`}
    >
      <div className={`flex min-w-0 items-center ${isRail ? '' : 'gap-3'}`}>
        <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center" aria-hidden="true">
          {icon}
        </span>
        {!isRail && <span className="truncate font-ui text-base">{label}</span>}
      </div>
      {!isRail && rightIcon && (
        <div className="ml-3 flex h-5 min-w-5 items-center justify-center" aria-hidden="true">
          {rightIcon}
        </div>
      )}
    </button>
  )
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export default function Sidebar() {
  const navigate = useNavigate()
  const setLocked = useAuthStore((state) => state.setLocked)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const folders = useWorkspaceStore((state) => state.folders)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeFolderId = useWorkspaceStore((state) => state.activeFolderId)
  const activePageId = useWorkspaceStore((state) => state.activePageId)
  const activeView = useWorkspaceStore((state) => state.activeView)
  const sidebarMode = useWorkspaceStore((state) => state.sidebarMode)
  const setSidebarMode = useWorkspaceStore((state) => state.setSidebarMode)
  const setActiveVault = useWorkspaceStore((state) => state.setActiveVault)
  const setActiveFolder = useWorkspaceStore((state) => state.setActiveFolder)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore((state) => state.setActiveCanvas)
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  const createVault = useWorkspaceStore((state) => state.createVault)
  const createFolder = useWorkspaceStore((state) => state.createFolder)
  const createPage = useWorkspaceStore((state) => state.createPage)
  const createCanvas = useWorkspaceStore((state) => state.createCanvas)
  const moveFolder = useWorkspaceStore((state) => state.moveFolder)
  const movePage = useWorkspaceStore((state) => state.movePage)
  const moveCanvas = useWorkspaceStore((state) => state.moveCanvas)
  const theme = useThemeStore((state) => state.theme)
  const setTheme = useThemeStore((state) => state.setTheme)
  const tags = useTagStore((state) => state.tags)
  const entityTags = useTagStore((state) => state.entityTags)
  const activeTagFilter = useTagStore((state) => state.activeTagFilter)
  const setActiveTagFilter = useTagStore((state) => state.setActiveTagFilter)
  const loadTags = useTagStore((state) => state.loadTags)
  const loadEntityTagsByTag = useTagStore((state) => state.loadEntityTagsByTag)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const isChatOpen = useSynixStore((state) => state.isChatOpen)
  const setChatOpen = useSynixStore((state) => state.setChatOpen)
  const inboxCount = useCaptureStore((state) => state.captures.filter((capture) => !capture.is_triaged).length)
  const isMinimalMode = useSettingsStore((s) => s.isMinimalMode)

  const [isCreatingVault, setIsCreatingVault] = useState(false)
  const [newVaultName, setNewVaultName] = useState('')
  const [newVaultType, setNewVaultType] = useState<'cloud' | 'local'>('cloud')
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [isVaultSwitcherOpen, setIsVaultSwitcherOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [isRecentOpen, setIsRecentOpen] = useState(false)
  const [isFabMenuOpen, setIsFabMenuOpen] = useState(false)
  const [inlineCreateType, setInlineCreateType] = useState<InlineCreateType>(null)
  const [inlineCreateValue, setInlineCreateValue] = useState('')
  const [inlineCreateError, setInlineCreateError] = useState<string | null>(null)
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set())
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [dropState, setDropState] = useState<DropState | null>(null)
  const [focusedFolderId, setFocusedFolderId] = useState<string | null>(null)
  const [tagFilterError, setTagFilterError] = useState<string | null>(null)
  const inlineInputRef = useRef<HTMLInputElement>(null)
  const vaultSwitcherRef = useRef<HTMLDivElement>(null)
  const createVaultDialogRef = useRef<HTMLDivElement>(null)
  const createVaultNameInputRef = useRef<HTMLInputElement>(null)
  const folderButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())

  const isRail = sidebarMode === 'rail'
  const sidebarWidth = isRail ? 64 : 280
  const activeVault = vaults.find((v) => v.id === activeVaultId)
  const vaultFolders = useMemo(
    () =>
      folders
        .filter((folder) => folder.vault_id === activeVaultId && !folder.is_deleted)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [folders, activeVaultId],
  )
  const rootFolders = useMemo(
    () => vaultFolders.filter((folder) => folder.parent_folder_id === null),
    [vaultFolders],
  )
  const visibleFolderTreeItems = useMemo<VisibleFolderTreeItem[]>(() => {
    const items: VisibleFolderTreeItem[] = []
    const appendFolder = (folder: Folder, depth: number) => {
      items.push({ folder, depth })
      if (!expandedFolderIds.has(folder.id)) return
      vaultFolders
        .filter((item) => item.parent_folder_id === folder.id)
        .forEach((childFolder) => appendFolder(childFolder, depth + 1))
    }

    rootFolders.forEach((folder) => appendFolder(folder, 0))
    return items
  }, [expandedFolderIds, rootFolders, vaultFolders])
  const vaultTags = useMemo(
    () => tags.filter((tag) => tag.vault_id === activeVaultId && !tag.is_deleted).slice().sort((a, b) => a.name.localeCompare(b.name)),
    [activeVaultId, tags],
  )
  const activeTag = useMemo(() => vaultTags.find((tag) => tag.id === activeTagFilter) ?? null, [activeTagFilter, vaultTags])
  const tagFilterPageCount = useMemo(
    () => entityTags.filter((entityTag) => entityTag.tag_id === activeTagFilter && entityTag.entity_type === 'page' && !entityTag.is_deleted).length,
    [activeTagFilter, entityTags],
  )
  const nextFocusedFolderId = useMemo(() => {
    if (visibleFolderTreeItems.length === 0) return null
    if (focusedFolderId && visibleFolderTreeItems.some((item) => item.folder.id === focusedFolderId)) return focusedFolderId

    const activeVisibleFolder = activeFolderId
      ? visibleFolderTreeItems.find((item) => item.folder.id === activeFolderId)
      : undefined
    return activeVisibleFolder?.folder.id ?? visibleFolderTreeItems[0].folder.id
  }, [activeFolderId, focusedFolderId, visibleFolderTreeItems])

  const closeCreateVaultDialog = useCallback(() => {
    setIsCreatingVault(false)
    setNewVaultName('')
    setNewVaultType('cloud')
  }, [])

  useFocusTrap(createVaultDialogRef, {
    active: isCreatingVault,
    onEscape: closeCreateVaultDialog,
    initialFocusRef: createVaultNameInputRef,
  })

  useEffect(() => {
    const handler = () => {
      setSidebarMode('expanded')
      setIsCreatingVault(true)
    }
    window.addEventListener('open-create-vault', handler)
    return () => window.removeEventListener('open-create-vault', handler)
  }, [setSidebarMode])

  useEffect(() => {
    if (!isVaultSwitcherOpen || isRail) return

    const handler = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return
      if (vaultSwitcherRef.current?.contains(event.target)) return
      setIsVaultSwitcherOpen(false)
    }

    window.addEventListener('pointerdown', handler)
    return () => window.removeEventListener('pointerdown', handler)
  }, [isRail, isVaultSwitcherOpen])

  useEffect(() => {
    void loadCaptures().catch(() => undefined)
  }, [loadCaptures])

  useEffect(() => {
    if (!activeVaultId) return
    void loadTags(activeVaultId).catch((error) => {
      setTagFilterError(getErrorMessage(error, 'Could not load page tag filters.'))
    })
  }, [activeVaultId, loadTags])

  useEffect(() => {
    if (!activeTagFilter) return
    void loadEntityTagsByTag(activeTagFilter).catch((error) => {
      setTagFilterError(getErrorMessage(error, 'Could not load pages for this tag.'))
    })
  }, [activeTagFilter, loadEntityTagsByTag])

  useEffect(() => {
    if (!inlineCreateType) return
    inlineInputRef.current?.focus()
  }, [inlineCreateType])

  useEffect(() => {
    if (focusedFolderId === nextFocusedFolderId) return

    const focusSyncId = window.setTimeout(() => {
      setFocusedFolderId(nextFocusedFolderId)
    }, 0)
    return () => window.clearTimeout(focusSyncId)
  }, [focusedFolderId, nextFocusedFolderId])

  const filteredPageIds = useMemo(() => {
    if (!activeTagFilter) return null
    return new Set(entityTags.filter((et) => et.tag_id === activeTagFilter && et.entity_type === 'page').map((et) => et.entity_id))
  }, [entityTags, activeTagFilter])

  const visiblePages = useMemo(() => {
    const vaultPages = pages.filter((page) => page.vault_id === activeVaultId).sort((a, b) => a.title.localeCompare(b.title))
    if (!filteredPageIds) return vaultPages
    return vaultPages.filter((page) => filteredPageIds.has(page.id))
  }, [pages, activeVaultId, filteredPageIds])
  const vaultPageCount = useMemo(
    () => pages.filter((page) => page.vault_id === activeVaultId && !page.is_deleted).length,
    [activeVaultId, pages],
  )

  const vaultCanvases = useMemo(
    () => canvases.filter((canvas) => canvas.vault_id === activeVaultId).slice().sort((a, b) => a.title.localeCompare(b.title)),
    [canvases, activeVaultId],
  )

  const searchResults = useMemo(() => {
    if (!searchQuery) return []
    const q = searchQuery.toLowerCase()
    const p = visiblePages.filter((page) => !page.is_deleted && page.title.toLowerCase().includes(q)).map((p) => ({ ...p, type: 'page' as const }))
    const c = vaultCanvases.filter((canvas) => !canvas.is_deleted && canvas.title.toLowerCase().includes(q)).map((c) => ({ ...c, type: 'canvas' as const }))
    return [...p, ...c]
  }, [searchQuery, visiblePages, vaultCanvases])

  const recentItems = useMemo(() => {
    const p = visiblePages.filter((page) => !page.is_deleted).map((p) => ({ ...p, type: 'page' as const }))
    const c = vaultCanvases.filter((canvas) => !canvas.is_deleted).map((c) => ({ ...c, type: 'canvas' as const }))
    return [...p, ...c]
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      .slice(0, 5)
  }, [visiblePages, vaultCanvases])

  const toggleFolder = (folderId: string) => {
    setExpandedFolderIds((previous) => {
      const next = new Set(previous)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }

  const openFolderInBrowser = (folderId: string) => {
    setActiveFolder(folderId)
    setActiveView('vault-browser')
    setFocusedFolderId(folderId)
  }

  const focusSidebarFolder = (folderId: string) => {
    setFocusedFolderId(folderId)
    requestAnimationFrame(() => {
      folderButtonRefs.current.get(folderId)?.focus()
    })
  }

  const focusSidebarFolderAt = (index: number) => {
    if (visibleFolderTreeItems.length === 0) return
    const boundedIndex = Math.max(0, Math.min(index, visibleFolderTreeItems.length - 1))
    focusSidebarFolder(visibleFolderTreeItems[boundedIndex].folder.id)
  }

  const setFolderExpanded = (folderId: string, expanded: boolean) => {
    setExpandedFolderIds((previous) => {
      const next = new Set(previous)
      if (expanded) next.add(folderId)
      else next.delete(folderId)
      return next
    })
  }

  const handleSidebarFolderKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, folder: Folder) => {
    const currentIndex = visibleFolderTreeItems.findIndex((item) => item.folder.id === folder.id)
    const childFolders = vaultFolders.filter((item) => item.parent_folder_id === folder.id)
    const isExpanded = expandedFolderIds.has(folder.id)

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusSidebarFolderAt(currentIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusSidebarFolderAt(currentIndex - 1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      if (childFolders.length > 0 && !isExpanded) setFolderExpanded(folder.id, true)
      else if (childFolders.length > 0) focusSidebarFolder(childFolders[0].id)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (isExpanded) {
        setFolderExpanded(folder.id, false)
      } else if (folder.parent_folder_id) {
        focusSidebarFolder(folder.parent_folder_id)
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (childFolders.length > 0) toggleFolder(folder.id)
      else openFolderInBrowser(folder.id)
    } else if (event.key === ' ') {
      event.preventDefault()
      openFolderInBrowser(folder.id)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusSidebarFolderAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusSidebarFolderAt(visibleFolderTreeItems.length - 1)
    }
  }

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
    if (!rawPayload) return getFolderDragPayload()

    try {
      const payload = JSON.parse(rawPayload) as FolderDragPayload
      if (payload.type !== 'folder' && payload.type !== 'page' && payload.type !== 'canvas') return null
      if (!payload.id) return null
      return payload
    } catch {
      return getFolderDragPayload()
    }
  }

  const canDropOnFolder = (payload: FolderDragPayload | null, targetFolderId: string | null): boolean => {
    if (!payload) return false
    if (payload.type !== 'folder') return true
    if (payload.id === targetFolderId) return false
    return targetFolderId ? !isDescendantFolder(payload.id, targetFolderId) : true
  }

  const clearDropState = () => {
    setDropTargetId(null)
    setDropState(null)
  }

  const moveDroppedItem = async (payload: FolderDragPayload, targetFolderId: string | null) => {
    if (payload.type === 'folder') await moveFolder(payload.id, targetFolderId)
    else if (payload.type === 'page') await movePage(payload.id, targetFolderId)
    else await moveCanvas(payload.id, targetFolderId)
  }

  const handleFolderDragOver = (event: ReactDragEvent, targetFolderId: string | null) => {
    event.stopPropagation()
    const payload = readDragPayload(event)
    const isValid = canDropOnFolder(payload, targetFolderId)
    setDropTargetId(targetFolderId)
    setDropState(isValid ? 'valid' : 'invalid')
    event.dataTransfer.dropEffect = isValid ? 'move' : 'none'
    event.preventDefault()
  }

  const handleFolderDrop = async (event: ReactDragEvent, targetFolderId: string | null) => {
    event.stopPropagation()
    event.preventDefault()
    const payload = readDragPayload(event)
    const isValid = canDropOnFolder(payload, targetFolderId)
    clearDropState()
    if (!payload || !isValid) return
    await moveDroppedItem(payload, targetFolderId)
  }

  const renderFolderTree = (folder: Folder, depth = 0): ReactNode => {
    const isExpanded = expandedFolderIds.has(folder.id)
    const childFolders = vaultFolders.filter((item) => item.parent_folder_id === folder.id)
    const folderDropState = dropTargetId === folder.id ? dropState : null
    const isFocusedFolder = focusedFolderId === folder.id
    const folderPages = visiblePages
      .filter((page) => !page.is_deleted && page.folder_id === folder.id)
      .slice()
      .sort((a, b) => a.title.localeCompare(b.title))

    return (
      <div key={folder.id} className="flex flex-col">
        <div className="flex items-center">
          <button
            type="button"
            onClick={() => toggleFolder(folder.id)}
            tabIndex={-1}
            aria-label={isExpanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
            aria-expanded={isExpanded}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            style={{ marginLeft: depth * 12 }}
          >
            <ChevronRightIcon size={12} className={`transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
          </button>
          <button
            ref={(node) => {
              if (node) folderButtonRefs.current.set(folder.id, node)
              else folderButtonRefs.current.delete(folder.id)
            }}
            type="button"
            role="treeitem"
            tabIndex={isFocusedFolder ? 0 : -1}
            aria-level={depth + 1}
            aria-expanded={childFolders.length > 0 ? isExpanded : undefined}
            onDragOver={(event) => handleFolderDragOver(event, folder.id)}
            onDragLeave={clearDropState}
            onDrop={(event) => void handleFolderDrop(event, folder.id)}
            onClick={() => openFolderInBrowser(folder.id)}
            onFocus={() => setFocusedFolderId(folder.id)}
            onKeyDown={(event) => handleSidebarFolderKeyDown(event, folder)}
            className={`flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-sm)] py-1.5 pl-1 pr-3 text-left transition-colors ${
              folderDropState === 'valid'
                ? 'border border-[var(--accent-blue-bright)] bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                : folderDropState === 'invalid'
                  ? 'border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--surface-1))] text-[var(--color-danger)]'
                  : activeFolderId === folder.id && activeView === 'vault-browser'
                ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]'
            } ${isFocusedFolder ? 'outline-none ring-2 ring-[var(--accent-blue-bright)] ring-offset-1 ring-offset-[var(--bg-void)]' : 'outline-none'}`}
          >
            <FolderIcon size={14} className="shrink-0" />
            <span className="truncate text-sm">{folder.name}</span>
          </button>
        </div>

        {isExpanded && (
          <div className="flex flex-col gap-0.5">
            {childFolders.map((childFolder) => renderFolderTree(childFolder, depth + 1))}
            {folderPages.map((page) => (
              <button
                key={page.id}
                type="button"
                onClick={() => setActivePage(page.id)}
                className={`flex min-w-0 items-center gap-2 rounded-[var(--radius-sm)] py-1 pl-8 pr-3 text-left text-sm transition-colors ${
                  activePageId === page.id
                    ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-secondary)]'
                }`}
                style={{ marginLeft: depth * 12 + 16 }}
              >
                <PageIcon size={12} className="shrink-0" />
                <span className="truncate">{page.title || 'Untitled'}</span>
              </button>
            ))}
            {childFolders.length === 0 && folderPages.length === 0 && (
              <span className="py-1 pl-10 pr-3 text-xs text-[var(--text-muted)]" style={{ marginLeft: depth * 12 }}>
                Empty folder
              </span>
            )}
          </div>
        )}
      </div>
    )
  }

  const resetInlineCreate = () => {
    setInlineCreateValue('')
    setInlineCreateType(null)
    setInlineCreateError(null)
  }

  const startInlineCreate = (type: Exclude<InlineCreateType, null>) => {
    setIsFabMenuOpen(false)
    setSidebarMode('expanded')
    setInlineCreateValue('')
    setInlineCreateError(null)
    setInlineCreateType(type)
  }

  const submitInlineCreate = async () => {
    const value = inlineCreateValue.trim()
    if (!value || !activeVaultId || !inlineCreateType) {
      resetInlineCreate()
      return
    }

    try {
      if (inlineCreateType === 'folder') {
        await createFolder(activeVaultId, value, activeFolderId)
      } else if (inlineCreateType === 'page') {
        await createPage(activeVaultId, activeFolderId, value)
      } else {
        await createCanvas(activeVaultId, activeFolderId, value)
      }
      resetInlineCreate()
    } catch {
      setInlineCreateError('Could not create item')
    }
  }

  const handleInlineCreateKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submitInlineCreate()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      resetInlineCreate()
    }
  }

  const getInlineCreateIcon = () => {
    if (inlineCreateType === 'folder') return <FolderIcon size={14} />
    if (inlineCreateType === 'page') return <PageIcon size={14} />
    return <CanvasIcon size={14} />
  }

  const getInlineCreatePlaceholder = () => {
    if (inlineCreateType === 'folder') return 'Folder name...'
    if (inlineCreateType === 'page') return 'Page title...'
    return 'Canvas title...'
  }

  const handleCreateVaultSubmit = async () => {
    if (!newVaultName.trim()) return
    await createVault(newVaultName.trim(), newVaultType)
    closeCreateVaultDialog()
  }

  const handleSwitchVault = (vaultId: string) => {
    if (vaultId === activeVaultId) {
      setIsVaultSwitcherOpen(false)
      return
    }

    setActiveVault(vaultId)
    setActiveView('vault-browser')
    setIsVaultSwitcherOpen(false)
  }

  const handleSetTagFilter = (tagId: string | null) => {
    setTagFilterError(null)
    setActiveTagFilter(tagId)
    if (tagId) {
      void loadEntityTagsByTag(tagId).catch((error) => {
        setTagFilterError(getErrorMessage(error, 'Could not load pages for this tag.'))
      })
    }
  }

  const lockApp = async () => {
    try {
      await invoke('lock_app')
      setLocked()
      navigate('/lock', { replace: true })
    } catch {
      // Lock failure is non-fatal; user remains authenticated.
    }
  }

  return (
    <>
      <aside
        role="navigation"
        aria-label="Main navigation"
        className="fixed left-0 top-0 z-30 flex h-full flex-col overflow-visible border-r border-[var(--border-panel)] bg-[var(--bg-void)] shadow-xl"
        style={{
          width: sidebarWidth,
          borderTopRightRadius: 'var(--radius-lg)',
          borderBottomRightRadius: 'var(--radius-lg)',
          transition: 'width 220ms var(--ease-out)',
          animation: `${isRail ? 'sidebar-collapse' : 'sidebar-expand'} 220ms var(--ease-out) both`,
        }}
      >
        <div className={`flex h-16 shrink-0 items-center ${isRail ? 'justify-center px-2' : 'justify-between px-4'}`}>
          <button
            onClick={() => setActiveView('hub')}
            aria-label="Go to Synapse home"
            title={isRail ? 'Synapse home' : undefined}
            className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] text-[var(--accent-blue-bright)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--accent)]"
          >
            <SynapseMarkIcon size={25} />
          </button>
          {!isRail && (
            <button
              onClick={() => {
                setIsSearchOpen(false)
                setIsRecentOpen(false)
                setIsFabMenuOpen(false)
                setSidebarMode('rail')
              }}
              aria-label="Collapse to icon rail"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
            >
              <ChevronLeftIcon size={18} />
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto overflow-x-hidden">
          <div className="flex flex-col">
            <NavItem
              icon={<SearchIcon size={18} />}
              label="Search"
              onClick={() => {
                if (isRail) setSidebarMode('expanded')
                setIsSearchOpen((open) => !open || isRail)
              }}
            />
            {isSearchOpen && !isRail && (
              <div className="px-4 py-2">
                <input
                  type="text"
                  placeholder="Search pages and canvases..."
                  aria-label="Search pages and canvases"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue-bright)]"
                />
                {searchQuery && (
                  <div className="mt-2 flex flex-col gap-1 rounded-[var(--radius-md)] bg-[var(--surface-2)] p-2">
                    {searchResults.map((item) => (
                      <button
                        key={item.id}
                        onClick={() => {
                          if (item.type === 'page') setActivePage(item.id)
                          else setActiveCanvas(item.id)
                        }}
                        className="flex min-w-0 items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left font-mono text-xs text-[var(--text-primary)] transition-colors hover:text-[var(--accent-blue-bright)]"
                      >
                        <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                          {item.type === 'page' ? <PageIcon size={14} /> : <CanvasIcon size={14} />}
                        </span>
                        <span className="truncate">{item.title}</span>
                      </button>
                    ))}
                    {searchResults.length === 0 && <span className="text-xs text-[var(--text-muted)]">No results</span>}
                  </div>
                )}
              </div>
            )}

            <NavItem
              icon={<HomeIcon size={18} />}
              label="Dashboard"
              isActive={activeView === 'hub'}
              onClick={() => setActiveView('hub')}
            />
            <NavItem
              icon={<VaultIcon size={18} />}
              label="Data Explorer"
              isActive={activeView === 'vault-browser'}
              onClick={() => setActiveView('vault-browser')}
            />
            <NavItem
              icon={<GraphIcon size={18} />}
              label="Neural Map"
              isActive={activeView === 'knowledge-graph'}
              onClick={() => setActiveView('knowledge-graph')}
            />

            {!isRail && activeVaultId && vaultTags.length > 0 && (
              <div className="px-3 py-2">
                <div className="mb-1 flex items-center justify-between px-1">
                  <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">Page Tags</span>
                  {activeTagFilter && (
                    <button
                      type="button"
                      onClick={() => handleSetTagFilter(null)}
                      className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex flex-col gap-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-1">
                  <button
                    type="button"
                    aria-pressed={!activeTagFilter}
                    onClick={() => handleSetTagFilter(null)}
                    className={`flex w-full min-w-0 items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs transition-colors ${
                      !activeTagFilter
                        ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">All pages</span>
                    <span className="text-[10px] text-[var(--text-muted)]">{vaultPageCount}</span>
                  </button>
                  {vaultTags.map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      aria-pressed={activeTagFilter === tag.id}
                      onClick={() => handleSetTagFilter(tag.id)}
                      className={`flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] px-2 py-1 text-left text-xs transition-colors ${
                        activeTagFilter === tag.id
                          ? 'bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--accent-blue-bright)]"
                        style={tag.color ? { backgroundColor: tag.color } : undefined}
                      />
                      <span className="min-w-0 flex-1 truncate">{tag.icon_emoji ? `${tag.icon_emoji} ` : ''}{tag.name}</span>
                      {activeTagFilter === tag.id && (
                        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">{tagFilterPageCount}</span>
                      )}
                    </button>
                  ))}
                  {activeTagFilter && activeTag && (
                    <div className="px-2 pb-1 pt-0.5 text-[10px] text-[var(--text-muted)]">
                      Filtering pages tagged {activeTag.name}.
                    </div>
                  )}
                  {tagFilterError && (
                    <div role="alert" className="flex items-start gap-1 rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-2 py-1 text-[10px] text-[var(--color-danger)]">
                      <WarningTriangleIcon size={12} className="mt-0.5 shrink-0" />
                      <span>{tagFilterError}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {!isRail && (
              <div className="px-3 py-2">
                <div className="mb-1 flex items-center justify-between px-1">
                  <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">Folders</span>
                  <button
                    type="button"
                    onClick={() => startInlineCreate('folder')}
                    aria-label="Create folder"
                    className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
                  >
                    <PlusIcon size={12} />
                  </button>
                </div>
                <div
                  role="tree"
                  aria-label="Folders"
                  onDragOver={(event) => handleFolderDragOver(event, null)}
                  onDragLeave={clearDropState}
                  onDrop={(event) => void handleFolderDrop(event, null)}
                  className={`flex flex-col gap-0.5 rounded-[var(--radius-sm)] ${
                    dropTargetId === null && dropState === 'valid'
                      ? 'border border-[var(--accent-blue-bright)] bg-[var(--accent-surface)]'
                      : dropTargetId === null && dropState === 'invalid'
                        ? 'border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--surface-1))]'
                        : ''
                  }`}
                >
                  {rootFolders.map((folder) => renderFolderTree(folder))}
                  {rootFolders.length === 0 && (
                    <span className="px-2 py-1 text-xs text-[var(--text-muted)]">No folders yet</span>
                  )}
                </div>
              </div>
            )}

            <NavItem
              icon={<ClockIcon size={18} />}
              label="Recent"
              rightIcon={isRecentOpen ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
              onClick={() => {
                if (isRail) setSidebarMode('expanded')
                setIsRecentOpen((open) => !open || isRail)
              }}
            />
            {isRecentOpen && !isRail && (
              <div className="flex flex-col gap-1 px-4 py-2">
                {recentItems.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => {
                      if (item.type === 'page') setActivePage(item.id)
                      else setActiveCanvas(item.id)
                    }}
                    className="flex min-w-0 items-center gap-2 rounded-[var(--radius-sm)] py-1 pl-8 pr-2 text-left font-mono text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--accent-blue-bright)]"
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                      {item.type === 'page' ? <PageIcon size={14} /> : <CanvasIcon size={14} />}
                    </span>
                    <span className="truncate">{item.title}</span>
                  </button>
                ))}
                {recentItems.length === 0 && <span className="pl-8 text-xs text-[var(--text-muted)]">No recent items</span>}
              </div>
            )}

            <div className="my-2 border-t border-[var(--border-subtle)]" />

            <NavItem
              icon={<InboxIcon size={18} />}
              label="Inbox"
              isActive={activeView === 'inbox'}
              onClick={() => setActiveView('inbox')}
              rightIcon={inboxCount > 0 ? <span className="flex h-5 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] px-2 text-[10px] font-bold text-[var(--text-primary)]">{inboxCount}</span> : null}
            />
            <NavItem
              icon={<QuestsIcon size={18} />}
              label="Quests"
              isActive={activeView === 'quests'}
              onClick={() => setActiveView('quests')}
            />
            <NavItem
              icon={<CalendarIcon size={18} />}
              label="Calendar"
              isActive={activeView === 'calendar'}
              onClick={() => setActiveView('calendar')}
            />
            <NavItem
              icon={<SynixIcon size={18} />}
              label="Synix"
              isActive={isChatOpen}
              onClick={() => setChatOpen(!isChatOpen)}
              rightIcon={<StatusCircleIcon className={isMinimalMode ? 'text-[var(--text-muted)]' : 'text-[var(--accent-blue-bright)]'} />}
            />

            <div className="my-2 border-t border-[var(--border-subtle)]" />

            <NavItem
              icon={<TrashIcon size={18} />}
              label="Trash"
              isActive={activeView === 'trash'}
              onClick={() => setActiveView('trash')}
              danger
            />

            {inlineCreateType && !isRail && (
              <div className="mx-3 mb-2 mt-2">
                <div className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--accent-blue-bright)] bg-[var(--surface-2)] px-3 py-2">
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)]" aria-hidden="true">
                    {getInlineCreateIcon()}
                  </span>
                  <input
                    ref={inlineInputRef}
                    type="text"
                    value={inlineCreateValue}
                    onChange={(e) => {
                      setInlineCreateValue(e.target.value)
                      setInlineCreateError(null)
                    }}
                    placeholder={getInlineCreatePlaceholder()}
                    className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                    onKeyDown={handleInlineCreateKeyDown}
                    onBlur={resetInlineCreate}
                  />
                  <button
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={resetInlineCreate}
                    className="flex h-6 w-6 items-center justify-center text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                    aria-label="Cancel creation"
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
                {inlineCreateError && <p className="mt-1 px-1 text-xs text-[var(--color-danger)]">{inlineCreateError}</p>}
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--bg-void)]">
          <div ref={vaultSwitcherRef} className="relative">
            <button
              type="button"
              onClick={() => {
                if (isRail) {
                  setActiveView('vault-browser')
                  return
                }
                setIsVaultSwitcherOpen((open) => !open)
              }}
              aria-haspopup={!isRail ? 'menu' : undefined}
              aria-expanded={!isRail ? isVaultSwitcherOpen : undefined}
              title={isRail ? activeVault?.name || 'Create Vault' : undefined}
              className={`flex h-12 w-full min-w-0 items-center transition-colors hover:bg-[var(--surface-2)] ${
                isRail ? 'justify-center px-2' : 'gap-3 px-4'
              }`}
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]" aria-hidden="true">
                {activeVault?.vault_type === 'local' ? <LockIcon size={18} /> : <CloudIcon size={18} />}
              </span>
              {!isRail && (
                <>
                  <span className="min-w-0 flex-1 truncate text-left font-ui text-sm font-semibold text-[var(--text-primary)]">
                    {activeVault?.name || 'Create Vault'}
                  </span>
                  <ChevronDownIcon
                    size={14}
                    className={`shrink-0 text-[var(--text-muted)] transition-transform ${isVaultSwitcherOpen ? 'rotate-180' : ''}`}
                  />
                </>
              )}
            </button>

            {isVaultSwitcherOpen && !isRail && (
              <div
                role="menu"
                aria-label="Switch vault"
                className="absolute bottom-full left-0 right-0 z-50 mb-1 overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] py-1 shadow-xl"
              >
                {vaults.map((vault) => (
                  <button
                    key={vault.id}
                    type="button"
                    role="menuitem"
                    onClick={() => handleSwitchVault(vault.id)}
                    className={`flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-[var(--bg-surface-3)] ${
                      vault.id === activeVaultId ? 'text-[var(--accent-blue-bright)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                      {vault.vault_type === 'local' ? <LockIcon size={14} /> : <CloudIcon size={14} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{vault.name}</span>
                    {vault.id === activeVaultId && (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-blue-bright)] shadow-[0_0_8px_var(--accent-blue-bright)]" />
                    )}
                  </button>
                ))}
                {vaults.length === 0 && (
                  <div className="px-4 py-2 text-xs text-[var(--text-muted)]">No vaults yet</div>
                )}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setIsVaultSwitcherOpen(false)
                    setSidebarMode('expanded')
                    setIsCreatingVault(true)
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
                >
                  <PlusIcon size={14} />
                  <span>New Vault</span>
                </button>
              </div>
            )}
          </div>

          <div className={`flex items-center ${isRail ? 'flex-col gap-2 px-2 py-3' : 'justify-between px-4 py-3'}`}>
            {!isRail && (
              <button onClick={lockApp} aria-label="Lock application" className="font-ui text-xs text-[var(--color-danger)] transition-colors hover:underline">
                Lock App
              </button>
            )}
            <div className={`flex items-center text-[var(--text-secondary)] ${isRail ? 'flex-col gap-3' : 'gap-4'}`}>
              {isRail && (
                <button
                  onClick={() => setSidebarMode('expanded')}
                  aria-label="Expand sidebar"
                  title="Expand sidebar"
                  className="flex h-8 w-8 items-center justify-center transition-colors hover:text-[var(--text-primary)]"
                >
                  <ChevronRightIcon size={18} />
                </button>
              )}
              <button
                onClick={() => {
                  const themes = ['blue', 'purple', 'pink', 'teal'] as const
                  const idx = themes.indexOf(theme as typeof themes[number])
                  setTheme(themes[(idx + 1) % themes.length])
                }}
                aria-label="Cycle color theme"
                title={isRail ? 'Cycle color theme' : undefined}
                className="transition-colors hover:text-[var(--text-primary)]"
              >
                <PaletteIcon size={18} />
              </button>
              <button onClick={() => setActiveView('help')} aria-label="Help & Documentation" title={isRail ? 'Help & Documentation' : undefined} className="transition-colors hover:text-[var(--text-primary)]">
                <HelpIcon size={18} />
              </button>
              <button onClick={() => setActiveView('settings')} aria-label="Open settings" title={isRail ? 'Open settings' : undefined} className="transition-colors hover:text-[var(--text-primary)]">
                <SettingsIcon size={18} />
              </button>
              {isRail && (
                <button onClick={lockApp} aria-label="Lock application" title="Lock application" className="text-[var(--color-danger)] transition-colors hover:text-[var(--text-primary)]">
                  <LockIcon size={18} />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className={`absolute ${isRail ? 'bottom-5 left-1/2 -translate-x-1/2' : 'bottom-6 right-6 translate-x-1/2 translate-y-1/2'}`}>
          {isFabMenuOpen && (
            <div className={`absolute bottom-14 z-50 w-48 rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] py-1 shadow-lg ${isRail ? 'left-12' : 'right-0'}`}>
              <button
                onClick={() => startInlineCreate('page')}
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--accent-blue-bright)]"
              >
                <PageIcon size={16} /> New Page
              </button>
              <button
                onClick={() => startInlineCreate('canvas')}
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--accent-blue-bright)]"
              >
                <CanvasIcon size={16} /> New Canvas
              </button>
              <button
                onClick={() => startInlineCreate('folder')}
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--accent-blue-bright)]"
              >
                <FolderIcon size={16} /> New Folder
              </button>
            </div>
          )}
          <button
            onClick={() => setIsFabMenuOpen(!isFabMenuOpen)}
            aria-label="Create new item"
            aria-expanded={isFabMenuOpen}
            title={isRail ? 'Create new item' : undefined}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-[var(--text-primary)] shadow-[var(--glow-blue)] transition-transform hover:scale-105"
          >
            <PlusIcon size={24} />
          </button>
        </div>
      </aside>

      <div
        className="shrink-0"
        style={{
          width: sidebarWidth,
          transition: 'width 220ms var(--ease-out)',
        }}
      />

      {isCreatingVault && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[color-mix(in_oklab,var(--surface-0)_65%,transparent)] p-4">
          <div
            ref={createVaultDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-vault-title"
            tabIndex={-1}
            className="w-full max-w-md rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--surface-1)] p-6 shadow-xl outline-none"
          >
            <h3 id="create-vault-title" className="mb-4 text-lg font-semibold text-[var(--text-primary)]">Create New Vault</h3>
            <input
              ref={createVaultNameInputRef}
              type="text"
              placeholder="Vault Name"
              aria-label="Vault name"
              className="mb-4 w-full rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
              value={newVaultName}
              onChange={(e) => setNewVaultName(e.target.value)}
            />

            <div className="mt-3 flex gap-3">
              <label
                className={`flex flex-1 cursor-pointer items-center gap-2 rounded-[var(--radius-md)] border p-3 text-sm transition-colors ${
                  newVaultType === 'cloud'
                    ? 'border-[var(--border-focus)] bg-[var(--accent-surface)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-2)]'
                }`}
              >
                <input
                  type="radio"
                  name="vaultType"
                  value="cloud"
                  checked={newVaultType === 'cloud'}
                  onChange={() => setNewVaultType('cloud')}
                  className="sr-only"
                />
                <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]" aria-hidden="true">
                  <CloudIcon size={18} />
                </span>
                <div>
                  <div className="font-medium text-[var(--text-primary)]">Cloud Vault</div>
                  <div className="text-xs text-[var(--text-muted)]">Synced across devices</div>
                </div>
              </label>
              <label
                className={`flex flex-1 cursor-pointer items-center gap-2 rounded-[var(--radius-md)] border p-3 text-sm transition-colors ${
                  newVaultType === 'local'
                    ? 'border-[var(--border-focus)] bg-[var(--accent-surface)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-2)]'
                }`}
              >
                <input
                  type="radio"
                  name="vaultType"
                  value="local"
                  checked={newVaultType === 'local'}
                  onChange={() => setNewVaultType('local')}
                  className="sr-only"
                />
                <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--text-secondary)]" aria-hidden="true">
                  <LockIcon size={18} />
                </span>
                <div>
                  <div className="font-medium text-[var(--text-primary)]">Local Vault</div>
                  <div className="text-xs text-[var(--text-muted)]">Encrypted, never synced</div>
                </div>
              </label>
            </div>

            {newVaultType === 'local' && (
              <p className="mt-2 flex items-start gap-2 rounded-[var(--radius-md)] bg-[color-mix(in_oklab,var(--color-warning)_12%,var(--bg-surface-1))] px-3 py-2 text-xs font-medium text-[var(--color-warning)]">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                  <WarningTriangleIcon size={14} />
                </span>
                <span>Local Vaults are encrypted and never synced. Quests, Calendar, and AI features are disabled.</span>
              </p>
            )}

            <div className="mt-6 flex justify-end gap-3">
              <button
                className="rounded-[var(--radius-md)] px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
                onClick={closeCreateVaultDialog}
              >
                Cancel
              </button>
              <button
                className="rounded-[var(--radius-md)] bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-hover)]"
                onClick={() => void handleCreateVaultSubmit()}
                disabled={!newVaultName.trim()}
              >
                Create Vault
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
