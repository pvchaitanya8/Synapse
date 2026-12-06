import { invoke } from '../platform/invoke'
import { isDesktop } from '../platform/runtime'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useAuthStore } from './authStore'
import { generateInitialRank, generateRankAfter } from '../utils/lexorank'
import { generatePageBlockRank } from '../utils/pageBlockRank'
import { compareBlocksByPageAndRank } from '../utils/blockOrder'
import type { Block, Canvas, CanvasEdge, CanvasNode, Folder, Page, PageVersion, Vault } from '../types/workspace'
import { playUiTone } from '../utils/soundEngine'
import { reportError } from '../utils/telemetry'
import { WorkspaceMutation, noteWorkspaceNavigation, workspaceSessionGuard, workspaceNavigationGuard } from './workspaceMutation'
import { ScopedEntityReads } from './scopedEntityReads'

const pageReads = new ScopedEntityReads()
const blockReads = new ScopedEntityReads()

export type PageMetaPatch = {
  emoji?: string | null
  banner_url?: string | null
  exclude_from_ai?: boolean
}

export type PageTemplate = {
  id: string
  name: string
  emoji: string
  description: string
  content: Record<string, unknown>
}

export type PageBacklink = {
  sourcePageId: string
  sourcePageTitle: string
  blockId: string
  blockType: string
  snippet: string
  occurrenceCount: number
  updatedAt: string
}

export type SidebarMode = 'expanded' | 'rail'
export type WorkspaceView = 'hub' | 'pages' | 'quests' | 'calendar' | 'inbox' | 'settings' | 'vault-browser' | 'knowledge-graph' | 'trash' | 'help'
export type FolderBrowserSort = 'name-asc' | 'name-desc' | 'modified-desc' | 'modified-asc' | 'type'

export type CanvasOperationInput = {
  operationId?: string
  upsertNodes?: CanvasNode[]
  upsertEdges?: CanvasEdge[]
  deleteNodeIds?: string[]
  deleteEdgeIds?: string[]
}

export type WorkspaceState = {
  // Data
  vaults: Vault[]
  isVaultsLoaded: boolean
  folders: Folder[]
  pages: Page[]
  canvases: Canvas[]
  blocks: Block[]
  canvasNodes: CanvasNode[]
  canvasEdges: CanvasEdge[]

  // Navigation
  activeVaultId: string | null
  activeFolderId: string | null
  activePageId: string | null
  activeCanvasId: string | null
  activeView: WorkspaceView
  sidebarMode: SidebarMode
  folderBrowserSort: FolderBrowserSort

  // Actions - Data Loading
  loadVaults: () => Promise<void>
  loadFolders: (vaultId: string) => Promise<void>
  loadPages: (vaultId: string) => Promise<void>
  loadCanvases: (vaultId: string) => Promise<void>
  loadTrashItems: (vaultId: string) => Promise<void>
  loadBlocks: () => Promise<void>
  loadCanvasContent: (canvasId: string) => Promise<void>

  // Actions - Navigation
  setActiveVault: (vaultId: string) => void
  setActiveFolder: (folderId: string | null) => void
  setActivePage: (pageId: string) => void
  setActiveCanvas: (canvasId: string) => void
  setActiveView: (view: WorkspaceView) => void
  setSidebarMode: (mode: SidebarMode) => void
  setFolderBrowserSort: (sort: FolderBrowserSort) => void

  // Actions - Vault CRUD
  createVault: (name: string, vaultType: string) => Promise<void>
  renameVault: (vaultId: string, name: string) => Promise<void>
  deleteVault: (vaultId: string) => Promise<void>

  // Actions - Folder CRUD
  createFolder: (vaultId: string, name: string, parentId: string | null) => Promise<void>
  renameFolder: (folderId: string, name: string) => Promise<void>
  moveFolder: (folderId: string, parentId: string | null) => Promise<void>
  deleteFolder: (folderId: string) => Promise<void>
  restoreFolder: (folderId: string) => Promise<void>
  permanentlyDeleteFolder: (folderId: string) => Promise<void>

  // Actions - Page CRUD
  createPage: (vaultId: string, folderId: string | null, title: string) => Promise<Page>
  openOrCreateWikilinkPage: (vaultId: string, folderId: string | null, title: string) => Promise<Page>
  createPageFromTemplate: (vaultId: string, folderId: string | null, template: PageTemplate) => Promise<Page>
  renamePage: (pageId: string, title: string) => Promise<void>
  movePage: (pageId: string, folderId: string | null) => Promise<void>
  setPagePinned: (pageId: string, isPinned: boolean) => Promise<void>
  updatePageMeta: (pageId: string, meta: PageMetaPatch) => Promise<void>
  deletePage: (pageId: string) => Promise<void>
  restorePage: (pageId: string) => Promise<void>
  permanentlyDeletePage: (pageId: string) => Promise<void>
  getPageBacklinks: (pageId: string) => PageBacklink[]

  // Actions - Canvas CRUD
  createCanvas: (vaultId: string, folderId: string | null, title: string) => Promise<Canvas>
  renameCanvas: (canvasId: string, title: string) => Promise<void>
  moveCanvas: (canvasId: string, folderId: string | null) => Promise<void>
  deleteCanvas: (canvasId: string) => Promise<void>
  restoreCanvas: (canvasId: string) => Promise<void>
  permanentlyDeleteCanvas: (canvasId: string) => Promise<void>
  updateCanvasViewport: (canvasId: string, viewport: string) => Promise<void>

  // Actions - Block CRUD
  upsertBlock: (block: Block) => Promise<void>
  reorderBlock: (block: Block, orderingIndex: string) => Promise<void>
  deleteBlock: (blockId: string) => Promise<void>
  restorePageVersion: (version: PageVersion, pageTitle: string) => Promise<void>

  // Actions - Canvas Content CRUD
  upsertCanvasNode: (node: CanvasNode) => Promise<void>
  upsertCanvasEdge: (edge: CanvasEdge) => Promise<void>
  deleteCanvasNode: (nodeId: string) => Promise<void>
  deleteCanvasEdge: (edgeId: string) => Promise<void>
  applyCanvasOperation: (operation: CanvasOperationInput) => Promise<void>
}

let lastHlcMs = 0
let lastHlcCounter = 0
const WIKILINK_PATTERN = /\[\[([^\]\n]{1,120})\]\]/g
const MAX_BACKLINK_SNIPPET_LENGTH = 180

function nowIso(): string {
  return new Date().toISOString()
}

export function generateHlc(after?: string): string {
  const now = Date.now()
  const [remoteTime, remoteCount] = after?.split(':') ?? []
  const remoteMs = remoteTime && /^\d{13}$/.test(remoteTime) ? Number(remoteTime) : 0
  const remoteCounter = remoteCount && /^\d{6}$/.test(remoteCount) ? Number(remoteCount) : 0
  if (remoteMs > now + 300_000) throw new Error('The saved revision is too far ahead of this device clock. Check the clock before editing.')
  const currentMs = Math.max(now, lastHlcMs, remoteMs)
  lastHlcCounter = Math.max(currentMs === lastHlcMs ? lastHlcCounter + 1 : 0, currentMs === remoteMs ? remoteCounter + 1 : 0)
  lastHlcMs = currentMs
  if (lastHlcCounter > 999_999) { lastHlcMs += 1; lastHlcCounter = 0 }
  // INV-4: <13-digit-ms>:<6-digit-counter>:<node_id> — zero-padded
  return `${String(lastHlcMs).padStart(13, '0')}:${String(lastHlcCounter).padStart(6, '0')}:desktop`
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value)
  const hashBuffer = await crypto.subtle.digest('SHA-256', bytes)
  const hashBytes = Array.from(new Uint8Array(hashBuffer))
  return hashBytes.map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function resolveUserId(existingVaults: Vault[]): string {
  const authUserId = useAuthStore.getState().user?.id
  if (authUserId) {
    return authUserId
  }

  const fallbackVaultUserId = existingVaults[0]?.user_id
  if (fallbackVaultUserId) {
    return fallbackVaultUserId
  }

  throw new Error('Cannot create vault without an authenticated user id')
}

function asError(error: unknown, fallbackMessage: string): Error {
  return error instanceof Error ? error : new Error(fallbackMessage)
}

function isLocalVault(vaults: Vault[], vaultId: string | null): boolean {
  if (!vaultId) return false
  const vault = vaults.find((v) => v.id === vaultId)
  return vault?.vault_type === 'local'
}

export function checkIsLocalVault(vaultId: string | null): boolean {
  const state = useWorkspaceStore.getState()
  return isLocalVault(state.vaults, vaultId)
}

function getInitialPageBlockRank(existingPageBlocks: Block[]): string {
  if (existingPageBlocks.length === 0) {
    return generateInitialRank()
  }

  const sortedBlocks = [...existingPageBlocks].sort((a, b) => a.ordering_index.localeCompare(b.ordering_index))
  const lastBlock = sortedBlocks[sortedBlocks.length - 1]
  return isDesktop() ? (lastBlock ? generateRankAfter(lastBlock.ordering_index) : generateInitialRank())
    : generatePageBlockRank(lastBlock?.ordering_index ?? null, null)
}

function extractText(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap((item) => extractText(item))
  if (isRecord(value)) return Object.values(value).flatMap((item) => extractText(item))
  return []
}

function sortBlocksByPageAndRank(blocks: Block[]): Block[] {
  return [...blocks].sort(compareBlocksByPageAndRank)
}

function upsertBlockInSortedOrder(blocks: Block[], block: Block): Block[] {
  const nextBlocks = blocks.filter((item) => item.id !== block.id)
  const insertAt = nextBlocks.findIndex((item) => compareBlocksByPageAndRank(block, item) < 0)
  if (insertAt === -1) {
    nextBlocks.push(block)
  } else {
    nextBlocks.splice(insertAt, 0, block)
  }
  return nextBlocks
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDescendantFolder(folders: Folder[], folderId: string, candidateParentId: string): boolean {
  let current: string | null = candidateParentId
  const visited = new Set<string>()

  while (current) {
    if (current === folderId) return true
    if (visited.has(current)) return true
    visited.add(current)
    current = folders.find((folder) => folder.id === current)?.parent_folder_id ?? null
  }

  return false
}

function getTemplateNodes(template: PageTemplate): unknown[] {
  const nodes = template.content.content
  return Array.isArray(nodes) ? nodes : []
}

function getTemplateBlockType(node: unknown): string {
  if (!isRecord(node) || typeof node.type !== 'string') return 'text'

  if (node.type === 'heading') {
    const attrs = node.attrs
    const level = isRecord(attrs) && typeof attrs.level === 'number' ? attrs.level : 1
    if (level === 1) return 'heading_1'
    if (level === 2) return 'heading_2'
    return 'heading_3'
  }

  if (node.type === 'bulletList') return 'bulleted_list'
  if (node.type === 'orderedList') return 'numbered_list'
  if (node.type === 'blockquote') return 'quote'
  if (node.type === 'codeBlock') return 'code'
  if (node.type === 'horizontalRule') return 'divider'
  if (node.type === 'table') return 'table'
  if (node.type === 'image') return 'image'

  return 'text'
}

function normalizePageTitle(title: string): string {
  return title.trim().replace(/\s+/g, ' ')
}

function findPageByTitle(pages: Page[], vaultId: string, title: string): Page | null {
  const comparableTitle = normalizePageTitle(title).toLocaleLowerCase()
  return pages.find(
    (page) =>
      page.vault_id === vaultId &&
      !page.is_deleted &&
      normalizePageTitle(page.title).toLocaleLowerCase() === comparableTitle,
  ) ?? null
}

function extractBlockText(content: string): string {
  try {
    return extractText(JSON.parse(content) as unknown).join(' ')
  } catch {
    return content
  }
}

function extractWikilinkTitles(text: string): string[] {
  WIKILINK_PATTERN.lastIndex = 0
  const titles: string[] = []
  let match = WIKILINK_PATTERN.exec(text)
  while (match) {
    titles.push(normalizePageTitle(match[1]))
    match = WIKILINK_PATTERN.exec(text)
  }
  return titles
}

function createBacklinkSnippet(text: string, targetTitle: string): string {
  const collapsedText = text.replace(/\s+/g, ' ').trim()
  if (collapsedText.length <= MAX_BACKLINK_SNIPPET_LENGTH) return collapsedText

  const comparableText = collapsedText.toLocaleLowerCase()
  const comparableTarget = targetTitle.toLocaleLowerCase()
  const bracketedMatch = comparableText.indexOf(`[[${comparableTarget}]]`)
  const matchStart = bracketedMatch >= 0 ? bracketedMatch : comparableText.indexOf(comparableTarget)
  if (matchStart < 0) return `${collapsedText.slice(0, MAX_BACKLINK_SNIPPET_LENGTH - 1).trim()}...`

  const halfWindow = Math.floor(MAX_BACKLINK_SNIPPET_LENGTH / 2)
  let start = Math.max(0, matchStart - halfWindow)
  const end = Math.min(collapsedText.length, start + MAX_BACKLINK_SNIPPET_LENGTH)
  start = Math.max(0, end - MAX_BACKLINK_SNIPPET_LENGTH)
  const prefix = start > 0 ? '...' : ''
  const suffix = end < collapsedText.length ? '...' : ''
  return `${prefix}${collapsedText.slice(start, end).trim()}${suffix}`
}

export function derivePageBacklinks(pages: Page[], blocks: Block[], pageId: string): PageBacklink[] {
  const targetPage = pages.find((page) => page.id === pageId && !page.is_deleted)
  if (!targetPage) return []

  const targetTitle = normalizePageTitle(targetPage.title)
  if (!targetTitle) return []

  const comparableTitle = targetTitle.toLocaleLowerCase()
  const pagesById = new Map(pages.map((page) => [page.id, page]))
  const backlinks: PageBacklink[] = []
  const seenBlockIds = new Set<string>()

  for (const block of blocks) {
    if (block.is_deleted || block.page_id === pageId || seenBlockIds.has(block.id)) continue
    const sourcePage = pagesById.get(block.page_id)
    if (!sourcePage || sourcePage.vault_id !== targetPage.vault_id || sourcePage.is_deleted) continue

    const blockText = extractBlockText(block.content)
    const matchedTitles = extractWikilinkTitles(blockText).filter(
      (title) => title.toLocaleLowerCase() === comparableTitle,
    )
    if (matchedTitles.length === 0) continue

    seenBlockIds.add(block.id)
    backlinks.push({
      sourcePageId: sourcePage.id,
      sourcePageTitle: sourcePage.title,
      blockId: block.id,
      blockType: block.block_type,
      snippet: createBacklinkSnippet(blockText, targetTitle),
      occurrenceCount: matchedTitles.length,
      updatedAt: block.updated_at,
    })
  }

  return backlinks.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
}

function createTemplateBlockContent(node: unknown): string {
  return JSON.stringify({ type: 'doc', content: [node] })
}

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
  vaults: [],
  isVaultsLoaded: false,
  folders: [],
  pages: [],
  canvases: [],
  blocks: [],
  canvasNodes: [],
  canvasEdges: [],
  activeVaultId: null,
  activeFolderId: null,
  activePageId: null,
  activeCanvasId: null,
  activeView: 'hub',
  sidebarMode: 'expanded',
  folderBrowserSort: 'type',

  loadVaults: async () => {
    const guard = workspaceSessionGuard()
    const ownsSelection = workspaceNavigationGuard()
    const vaults = (await invoke('get_vaults')) as Vault[]
    guard()
    const state = get()
    const activeVaultId = vaults.some((vault) => vault.id === state.activeVaultId)
      ? state.activeVaultId
      : (vaults[0]?.id ?? null)
    const activeVaultChanged = activeVaultId !== state.activeVaultId

    set({
      vaults,
      isVaultsLoaded: state.isVaultsLoaded,
      activeVaultId,
      activeFolderId: activeVaultChanged ? null : state.activeFolderId,
      activePageId: activeVaultChanged ? null : state.activePageId,
      activeCanvasId: activeVaultChanged ? null : state.activeCanvasId,
      folders: activeVaultId ? state.folders : [],
      pages: activeVaultId ? state.pages : [],
      canvases: activeVaultId ? state.canvases : [],
      blocks: activeVaultId ? state.blocks : [],
      canvasNodes: activeVaultId ? state.canvasNodes : [],
      canvasEdges: activeVaultId ? state.canvasEdges : [],
    })

    if (!activeVaultId) {
      set({
        folders: [],
        pages: [],
        canvases: [],
        blocks: [],
        canvasNodes: [],
        canvasEdges: [],
        activeCanvasId: null,
        isVaultsLoaded: true,
      })
      return
    }

    await Promise.all([get().loadFolders(activeVaultId), get().loadPages(activeVaultId), get().loadCanvases(activeVaultId), get().loadBlocks()])
    guard()
    if (!ownsSelection()) { set({ isVaultsLoaded: true }); return }

    const nextPages = get().pages.filter((page) => page.vault_id === activeVaultId)
    const nextCanvases = get().canvases.filter((canvas) => canvas.vault_id === activeVaultId)
    const currentActivePage = get().activePageId
    const currentActiveCanvas = get().activeCanvasId
    const hasCurrentActivePage = nextPages.some((page) => page.id === currentActivePage)
    const hasCurrentActiveCanvas = nextCanvases.some((canvas) => canvas.id === currentActiveCanvas)

    if (hasCurrentActivePage) {
      set({ activePageId: currentActivePage, activeCanvasId: null, isVaultsLoaded: true })
      return
    }

    if (hasCurrentActiveCanvas) {
      set({ activePageId: null, activeCanvasId: currentActiveCanvas, isVaultsLoaded: true })
      return
    }

    set({ activePageId: null, activeCanvasId: null, isVaultsLoaded: true })
  },

  loadFolders: async (vaultId: string) => {
    const guard = workspaceSessionGuard()
    const folders = (await invoke('get_folders', {
      vaultId: vaultId,
    })) as Folder[]
    guard()

    set((state) => {
      const foldersFromOtherVaults = state.folders.filter((folder) => folder.vault_id !== vaultId)
      const activeFolderStillExists = folders.some((folder) => folder.id === state.activeFolderId)
      return {
        folders: [...foldersFromOtherVaults, ...folders],
        activeFolderId: state.activeVaultId !== vaultId || activeFolderStillExists ? state.activeFolderId : null,
      }
    })
  },

  loadPages: async (vaultId: string) => {
    const guard = workspaceSessionGuard()
    const current = pageReads.begin(vaultId,() => get().pages.filter(page => page.vault_id === vaultId))
    const pages = (await invoke('get_pages_for_vault', {
      vaultId: vaultId,
    })) as Page[]
    guard()
    if (!current()) return
    set((state) => {
      const pagesFromOtherVaults = state.pages.filter((page) => page.vault_id !== vaultId)
      const activePageStillExists = pages.some((page) => page.id === state.activePageId)
      return {
        pages: [...pagesFromOtherVaults, ...pages],
        activePageId: state.activeVaultId !== vaultId || activePageStillExists ? state.activePageId : null,
      }
    })
  },

  loadCanvases: async (vaultId: string) => {
    const guard = workspaceSessionGuard()
    const canvases = (await invoke('get_canvases', {
      vaultId: vaultId,
    })) as Canvas[]
    guard()

    set((state) => {
      const canvasesFromOtherVaults = state.canvases.filter((canvas) => canvas.vault_id !== vaultId)
      const activeCanvasStillExists = canvases.some((canvas) => canvas.id === state.activeCanvasId)
      return {
        canvases: [...canvasesFromOtherVaults, ...canvases],
        activeCanvasId: state.activeVaultId !== vaultId || activeCanvasStillExists ? state.activeCanvasId : null,
      }
    })
  },

  loadTrashItems: async (vaultId: string) => {
    const guard = workspaceSessionGuard()
    const [folders, pages, canvases] = (await Promise.all([
      invoke('get_deleted_folders', { vaultId: vaultId }),
      invoke('get_deleted_pages_for_vault', { vaultId: vaultId }),
      invoke('get_deleted_canvases', { vaultId: vaultId }),
    ])) as [Folder[], Page[], Canvas[]]
    guard()

    set((state) => {
      const visibleFolders = state.folders.filter((folder) => folder.vault_id !== vaultId || !folder.is_deleted)
      const visiblePages = state.pages.filter((page) => page.vault_id !== vaultId || !page.is_deleted)
      const visibleCanvases = state.canvases.filter((canvas) => canvas.vault_id !== vaultId || !canvas.is_deleted)
      return {
        folders: [...visibleFolders, ...folders],
        pages: [...visiblePages, ...pages],
        canvases: [...visibleCanvases, ...canvases],
      }
    })
  },

  loadBlocks: async () => {
    const guard = workspaceSessionGuard()
    const current = blockReads.begin('blocks',() => get().blocks)
    const blocks = (await invoke('get_blocks')) as Block[]
    guard()
    if (!current()) return
    set({
      blocks: sortBlocksByPageAndRank(blocks.filter((block) => !block.is_deleted)),
    })
  },

  loadCanvasContent: async (canvasId: string) => {
    const guard = workspaceSessionGuard()
    const [canvasNodes, canvasEdges] = (await Promise.all([
      invoke('get_canvas_nodes_for_canvas', { canvasId: canvasId }),
      invoke('get_canvas_edges_for_canvas', { canvasId: canvasId }),
    ])) as [CanvasNode[], CanvasEdge[]]
    guard()

    set((state) => {
      const nodesForOtherCanvases = state.canvasNodes.filter((node) => node.canvas_id !== canvasId)
      const edgesForOtherCanvases = state.canvasEdges.filter((edge) => edge.canvas_id !== canvasId)
      return {
        canvasNodes: [...nodesForOtherCanvases, ...canvasNodes],
        canvasEdges: [...edgesForOtherCanvases, ...canvasEdges],
      }
    })
  },

  setActiveVault: (vaultId: string) => {
    noteWorkspaceNavigation()
    const guard = workspaceSessionGuard()
    const ownsSelection = workspaceNavigationGuard()
    const previousState = get()
    const previousVaultId = previousState.activeVaultId
    const wasLocal = isLocalVault(previousState.vaults, previousVaultId)
    const isNowLocal = isLocalVault(previousState.vaults, vaultId)

    set({
      activeVaultId: vaultId,
      activeFolderId: null,
      activePageId: null,
      activeCanvasId: null,
      activeView: 'hub',
    })

    void (async () => {
      try {
        guard()
        // Close previous local vault if switching away
        if (wasLocal && previousVaultId && previousVaultId !== vaultId) {
          try {
            await invoke('close_local_vault', { vaultId: previousVaultId })
          } catch (error) {
            await reportError(
              asError(error, `Failed to close local vault ${previousVaultId}`),
              undefined,
              crypto.randomUUID(),
            )
          }
        }

        // Open new local vault if switching to one
        guard()
        if (!ownsSelection()) return
        if (isNowLocal) {
          await invoke('open_local_vault', { vaultId: vaultId })
        }

        guard()
        if (!ownsSelection()) return
        await Promise.all([get().loadFolders(vaultId), get().loadPages(vaultId), get().loadCanvases(vaultId), get().loadBlocks()])
        guard()
        if (!ownsSelection()) return
        const state = get()
        const firstPageInVault = state.pages
          .filter((page) => page.vault_id === vaultId)
          .sort((a, b) => a.created_at.localeCompare(b.created_at))[0]
        set({ activePageId: firstPageInVault?.id ?? null, activeCanvasId: null })
      } catch (error) {
        try { guard() } catch { return }
        if (!ownsSelection()) return
        await reportError(
          asError(error, `Failed to load workspace for vault ${vaultId}`),
          undefined,
          crypto.randomUUID(),
        )
        try { guard() } catch { return }
        if (!ownsSelection()) return
        set({
          activeVaultId: previousState.activeVaultId,
          activeFolderId: previousState.activeFolderId,
          activePageId: previousState.activePageId,
          activeCanvasId: previousState.activeCanvasId,
          activeView: previousState.activeView,
        })
      }
    })()
  },

  setActiveFolder: (folderId: string | null) => {
    noteWorkspaceNavigation()
    set({ activeFolderId: folderId })
  },

  setActivePage: (pageId: string) => {
    noteWorkspaceNavigation()
    set({ activePageId: pageId, activeCanvasId: null, activeView: 'pages' })
  },

  setActiveCanvas: (canvasId: string) => {
    noteWorkspaceNavigation()
    set({ activeCanvasId: canvasId, activePageId: null, activeView: 'pages' })
  },

  setActiveView: (view: WorkspaceView) => {
    noteWorkspaceNavigation()
    set({ activeView: view, activePageId: null, activeCanvasId: null })
  },

  setSidebarMode: (mode: SidebarMode) => {
    set({ sidebarMode: mode })
  },

  setFolderBrowserSort: (sort: FolderBrowserSort) => {
    set({ folderBrowserSort: sort })
  },

  createVault: async (name: string, vaultType: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const timestamp = nowIso()
    const hlc = generateHlc()
    const vaultTypeValue = vaultType === 'local' ? 'local' : 'cloud'
    const vault: Vault = {
      id: crypto.randomUUID(),
      user_id: resolveUserId(previousState.vaults),
      name,
      vault_type: vaultTypeValue,
      icon_emoji: null,
      hlc_timestamp: hlc,
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    mutation.apply({
      ...previousState,
      vaults: [...previousState.vaults, vault],
      isVaultsLoaded: true,
      activeVaultId: previousState.activeVaultId ?? vault.id,
    })

    try {
      await mutation.invoke('create_vault', { vault })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  renameVault: async (vaultId: string, name: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentVault = previousState.vaults.find((vault) => vault.id === vaultId)
    if (!currentVault) {
      throw new Error(`Vault ${vaultId} not found`)
    }

    const updatedVault: Vault = {
      ...currentVault,
      name,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      vaults: previousState.vaults.map((vault) => (vault.id === vaultId ? updatedVault : vault)),
    })

    try {
      await mutation.invoke('create_vault', { vault: updatedVault })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  deleteVault: async (vaultId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const nextVaults = previousState.vaults.filter((vault) => vault.id !== vaultId)
    const nextFolders = previousState.folders.filter((folder) => folder.vault_id !== vaultId)
    const nextPages = previousState.pages.filter((page) => page.vault_id !== vaultId)
    const nextCanvases = previousState.canvases.filter((canvas) => canvas.vault_id !== vaultId)
    const removedPageIds = new Set(previousState.pages.filter((page) => page.vault_id === vaultId).map((page) => page.id))
    const removedCanvasIds = new Set(previousState.canvases.filter((canvas) => canvas.vault_id === vaultId).map((canvas) => canvas.id))
    const removedFolderIds = new Set(previousState.folders.filter((folder) => folder.vault_id === vaultId).map((folder) => folder.id))
    const nextBlocks = previousState.blocks.filter((block) => !removedPageIds.has(block.page_id))
    const nextCanvasNodes = previousState.canvasNodes.filter((node) => !removedCanvasIds.has(node.canvas_id))
    const nextCanvasEdges = previousState.canvasEdges.filter((edge) => !removedCanvasIds.has(edge.canvas_id))
    const nextActiveVaultId =
      previousState.activeVaultId === vaultId ? (nextVaults[0]?.id ?? null) : previousState.activeVaultId
    const nextActiveFolderId =
      previousState.activeFolderId && !removedFolderIds.has(previousState.activeFolderId) ? previousState.activeFolderId : null
    const nextActivePageId =
      previousState.activePageId && !removedPageIds.has(previousState.activePageId) ? previousState.activePageId : null
    const nextActiveCanvasId =
      previousState.activeCanvasId && !removedCanvasIds.has(previousState.activeCanvasId) ? previousState.activeCanvasId : null
    const hlc = generateHlc()

    mutation.apply({
      ...previousState,
      vaults: nextVaults,
      folders: nextFolders,
      pages: nextPages,
      canvases: nextCanvases,
      blocks: nextBlocks,
      canvasNodes: nextCanvasNodes,
      canvasEdges: nextCanvasEdges,
      activeVaultId: nextActiveVaultId,
      activeFolderId: nextActiveVaultId ? nextActiveFolderId : null,
      activePageId: nextActiveVaultId ? nextActivePageId : null,
      activeCanvasId: nextActiveVaultId ? nextActiveCanvasId : null,
    })

    try {
      await mutation.invoke('delete_vault', { vaultId: vaultId, hlc })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  createFolder: async (vaultId: string, name: string, parentId: string | null) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const timestamp = nowIso()
    const folder: Folder = {
      id: crypto.randomUUID(),
      vault_id: vaultId,
      parent_folder_id: parentId,
      name,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    mutation.apply({
      ...previousState,
      folders: [...previousState.folders, folder],
      activeVaultId: previousState.activeVaultId ?? vaultId,
    })

    try {
      await mutation.invoke('create_folder', { folder })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  renameFolder: async (folderId: string, name: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentFolder = previousState.folders.find((folder) => folder.id === folderId)
    if (!currentFolder) {
      throw new Error(`Folder ${folderId} not found`)
    }

    const updatedFolder: Folder = {
      ...currentFolder,
      name,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      folders: previousState.folders.map((folder) => (folder.id === folderId ? updatedFolder : folder)),
    })

    try {
      await mutation.invoke('create_folder', { folder: updatedFolder })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  moveFolder: async (folderId: string, parentId: string | null) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentFolder = previousState.folders.find((folder) => folder.id === folderId && !folder.is_deleted)
    if (!currentFolder) {
      throw new Error(`Folder ${folderId} not found`)
    }
    if (parentId === folderId) {
      throw new Error('Cannot move a folder into itself')
    }

    const parentFolder = parentId
      ? previousState.folders.find((folder) => folder.id === parentId && !folder.is_deleted)
      : null
    if (parentId && !parentFolder) {
      throw new Error(`Parent folder ${parentId} not found`)
    }
    if (parentFolder && parentFolder.vault_id !== currentFolder.vault_id) {
      throw new Error('Cannot move a folder to a different vault')
    }
    if (parentId && isDescendantFolder(previousState.folders, folderId, parentId)) {
      throw new Error('Cannot move a folder into its own descendant')
    }

    const updatedFolder: Folder = {
      ...currentFolder,
      parent_folder_id: parentId,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      folders: previousState.folders.map((folder) => (folder.id === folderId ? updatedFolder : folder)),
    })

    try {
      await mutation.invoke('move_folder', { folder: updatedFolder })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  deleteFolder: async (folderId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const folderToDelete = previousState.folders.find((folder) => folder.id === folderId)
    if (!folderToDelete) {
      throw new Error(`Folder ${folderId} not found`)
    }

    const timestamp = nowIso()
    const parentId = folderToDelete.parent_folder_id
    const childFoldersToReparent = new Set(
      previousState.folders.filter((folder) => folder.parent_folder_id === folderId && !folder.is_deleted).map((folder) => folder.id),
    )
    const pagesToReparent = new Set(
      previousState.pages.filter((page) => page.folder_id === folderId && !page.is_deleted).map((page) => page.id),
    )
    const canvasesToReparent = new Set(
      previousState.canvases.filter((canvas) => canvas.folder_id === folderId && !canvas.is_deleted).map((canvas) => canvas.id),
    )
    const hlc = generateHlc()
    const nextFolders = previousState.folders.map((folder) =>
      folder.id === folderId
        ? {
            ...folder,
            is_deleted: true,
            hlc_timestamp: hlc,
            updated_at: timestamp,
          }
        : childFoldersToReparent.has(folder.id)
          ? {
              ...folder,
              parent_folder_id: parentId,
              hlc_timestamp: generateHlc(),
              updated_at: timestamp,
            }
          : folder,
    )
    const nextPages = previousState.pages.map((page) =>
      pagesToReparent.has(page.id)
        ? {
            ...page,
            folder_id: parentId,
            hlc_timestamp: generateHlc(),
            updated_at: timestamp,
          }
        : page,
    )
    const nextCanvases = previousState.canvases.map((canvas) =>
      canvasesToReparent.has(canvas.id)
        ? {
            ...canvas,
            folder_id: parentId,
            hlc_timestamp: generateHlc(),
            updated_at: timestamp,
          }
        : canvas,
    )

    mutation.apply({
      ...previousState,
      folders: nextFolders,
      pages: nextPages,
      canvases: nextCanvases,
      activeFolderId: previousState.activeFolderId === folderId ? parentId : previousState.activeFolderId,
    })

    try {
      await mutation.invoke('delete_folder', { folderId: folderId, hlc })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  restoreFolder: async (folderId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentFolder = previousState.folders.find((folder) => folder.id === folderId)
    if (!currentFolder) {
      throw new Error(`Folder ${folderId} not found`)
    }

    const parentFolder = currentFolder.parent_folder_id
      ? previousState.folders.find(
          (folder) =>
            folder.id === currentFolder.parent_folder_id &&
            folder.vault_id === currentFolder.vault_id &&
            !folder.is_deleted,
        )
      : null
    const restoredFolder: Folder = {
      ...currentFolder,
      parent_folder_id: parentFolder ? parentFolder.id : null,
      is_deleted: false,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      folders: previousState.folders.map((folder) => (folder.id === folderId ? restoredFolder : folder)),
    })

    try {
      await mutation.invoke('create_folder', { folder: restoredFolder })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  permanentlyDeleteFolder: async (folderId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const folderToDelete = previousState.folders.find((folder) => folder.id === folderId)
    if (!folderToDelete) {
      throw new Error(`Folder ${folderId} not found`)
    }

    mutation.apply({
      ...previousState,
      folders: previousState.folders.filter((folder) => folder.id !== folderId),
    })

    try {
      await mutation.invoke('permanently_delete_folder', { folderId: folderId })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  createPage: async (vaultId: string, folderId: string | null, title: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const timestamp = nowIso()
    const pageId = crypto.randomUUID()
    const page: Page = {
      id: pageId,
      vault_id: vaultId,
      folder_id: folderId,
      title,
      icon_emoji: null,
      cover_image_url: null,
      emoji: null,
      banner_url: null,
      exclude_from_ai: false,
      is_pinned: false,
      word_count: 0,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    const seedContent = ''
    const existingPageBlocks = previousState.blocks.filter((block) => block.page_id === pageId)
    const seedBlock: Block = {
      id: crypto.randomUUID(),
      page_id: pageId,
      block_type: 'text',
      content: seedContent,
      content_hash: await sha256Hex(seedContent),
      ordering_index: getInitialPageBlockRank(existingPageBlocks),
      properties: null,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    mutation.apply({
      ...previousState,
      pages: [...previousState.pages, page],
      blocks: [...previousState.blocks, seedBlock],
      ...(isDesktop() ? { activeVaultId: vaultId, activeFolderId: folderId, activePageId: pageId, activeCanvasId: null, activeView: 'pages' as const } : {}),
    })

    try {
      await mutation.invoke('create_page', { page, ...(isDesktop() ? {} : { authoredBlank: true }) })
      await mutation.invoke('upsert_block', { payload: seedBlock })
      mutation.finish()
      return page
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  openOrCreateWikilinkPage: async (vaultId: string, folderId: string | null, title: string) => {
    const normalizedTitle = normalizePageTitle(title)
    if (!normalizedTitle) {
      throw new Error('Wikilink title is required')
    }

    const existingPage = findPageByTitle(get().pages, vaultId, normalizedTitle)
    if (existingPage) {
      if (isDesktop()) get().setActivePage(existingPage.id)
      return existingPage
    }

    return get().createPage(vaultId, folderId, normalizedTitle)
  },

  getPageBacklinks: (pageId: string) => {
    const state = get()
    return derivePageBacklinks(state.pages, state.blocks, pageId)
  },

  createPageFromTemplate: async (vaultId: string, folderId: string | null, template: PageTemplate) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const timestamp = nowIso()
    const pageId = crypto.randomUUID()
    const templateNodes = getTemplateNodes(template)
    const isBlankTemplate = template.id === 'blank' || templateNodes.length === 0
    const pageEmoji = isBlankTemplate ? null : template.emoji
    const page: Page = {
      id: pageId,
      vault_id: vaultId,
      folder_id: folderId,
      title: template.name,
      icon_emoji: pageEmoji,
      cover_image_url: null,
      emoji: pageEmoji,
      banner_url: null,
      exclude_from_ai: false,
      is_pinned: false,
      word_count: 0,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    const blockInputs = isBlankTemplate
      ? [{ content: '', blockType: 'text' }]
      : templateNodes.map((node) => ({
          content: createTemplateBlockContent(node),
          blockType: getTemplateBlockType(node),
        }))
    const templateBlocks: Block[] = []
    let previousRank: string | null = null
    for (const blockInput of blockInputs) {
      const orderingIndex: string = previousRank ? generateRankAfter(previousRank) : generateInitialRank()
      previousRank = orderingIndex
      templateBlocks.push({
        id: crypto.randomUUID(),
        page_id: pageId,
        block_type: blockInput.blockType,
        content: blockInput.content,
        content_hash: await sha256Hex(blockInput.content),
        ordering_index: orderingIndex,
        properties: null,
        hlc_timestamp: generateHlc(),
        is_deleted: false,
        created_at: timestamp,
        updated_at: timestamp,
      })
    }

    mutation.apply({
      ...previousState,
      pages: [...previousState.pages, page],
      blocks: [...previousState.blocks, ...templateBlocks],
      ...(isDesktop() ? { activeVaultId: vaultId, activeFolderId: folderId, activePageId: pageId, activeCanvasId: null, activeView: 'pages' as const } : {}),
    })

    try {
      await mutation.invoke('create_page', { page })
      for (const block of templateBlocks) {
        await mutation.invoke('upsert_block', { payload: block })
      }
      playUiTone('page_saved')
      mutation.finish()
      return page
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  renamePage: async (pageId: string, title: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentPage = previousState.pages.find((page) => page.id === pageId)
    if (!currentPage) {
      throw new Error(`Page ${pageId} not found`)
    }

    const updatedPage: Page = {
      ...currentPage,
      title,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      pages: previousState.pages.map((page) => (page.id === pageId ? updatedPage : page)),
    })

    try {
      await mutation.invoke('update_page', { page: updatedPage })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  movePage: async (pageId: string, folderId: string | null) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentPage = previousState.pages.find((page) => page.id === pageId && !page.is_deleted)
    if (!currentPage) {
      throw new Error(`Page ${pageId} not found`)
    }

    const targetFolder = folderId
      ? previousState.folders.find((folder) => folder.id === folderId && !folder.is_deleted)
      : null
    if (folderId && !targetFolder) {
      throw new Error(`Folder ${folderId} not found`)
    }
    if (targetFolder && targetFolder.vault_id !== currentPage.vault_id) {
      throw new Error('Cannot move a page to a different vault')
    }

    const updatedPage: Page = {
      ...currentPage,
      folder_id: folderId,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      pages: previousState.pages.map((page) => (page.id === pageId ? updatedPage : page)),
      activeFolderId: previousState.activePageId === pageId ? folderId : previousState.activeFolderId,
    })

    try {
      await mutation.invoke('move_page', { page: updatedPage })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  setPagePinned: async (pageId: string, isPinned: boolean) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentPage = previousState.pages.find((page) => page.id === pageId)
    if (!currentPage) {
      throw new Error(`Page ${pageId} not found`)
    }

    const updatedPage: Page = {
      ...currentPage,
      is_pinned: isPinned,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      pages: previousState.pages.map((page) => (page.id === pageId ? updatedPage : page)),
    })

    try {
      await mutation.invoke('update_page', { page: updatedPage })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  updatePageMeta: async (pageId: string, meta: PageMetaPatch) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentPage = previousState.pages.find((page) => page.id === pageId)
    if (!currentPage) {
      throw new Error(`Page ${pageId} not found`)
    }

    const nextIconEmoji = Object.prototype.hasOwnProperty.call(meta, 'emoji')
      ? (meta.emoji ?? null)
      : currentPage.icon_emoji
    const nextCoverImageUrl = Object.prototype.hasOwnProperty.call(meta, 'banner_url')
      ? (meta.banner_url ?? null)
      : currentPage.cover_image_url
    const nextExcludeFromAi = Object.prototype.hasOwnProperty.call(meta, 'exclude_from_ai')
      ? Boolean(meta.exclude_from_ai)
      : currentPage.exclude_from_ai
    const updatedPage: Page = {
      ...currentPage,
      icon_emoji: nextIconEmoji,
      cover_image_url: nextCoverImageUrl,
      emoji: nextIconEmoji,
      banner_url: nextCoverImageUrl,
      exclude_from_ai: nextExcludeFromAi,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply((state) => ({
      pages: state.pages.map((page) => (page.id === pageId ? updatedPage : page)),
    }))

    try {
      await mutation.invoke('update_page', { page: updatedPage })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  deletePage: async (pageId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const pageToDelete = previousState.pages.find((page) => page.id === pageId)
    if (!pageToDelete) {
      throw new Error(`Page ${pageId} not found`)
    }
    const hlc = generateHlc()
    const deletedPage: Page = {
      ...pageToDelete,
      is_deleted: true,
      hlc_timestamp: hlc,
      updated_at: nowIso(),
    }
    const nextPages = previousState.pages.map((page) => (page.id === pageId ? deletedPage : page))
    const nextActivePageId =
      previousState.activePageId === pageId
        ? (nextPages.find((page) => page.vault_id === pageToDelete.vault_id && !page.is_deleted)?.id ?? null)
        : previousState.activePageId

    mutation.apply({
      ...previousState,
      pages: nextPages,
      activePageId: nextActivePageId,
    })

    try {
      await mutation.invoke('delete_page', { pageId: pageId, hlc })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  restorePage: async (pageId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentPage = previousState.pages.find((page) => page.id === pageId)
    if (!currentPage) {
      throw new Error(`Page ${pageId} not found`)
    }

    const targetFolder = currentPage.folder_id
      ? previousState.folders.find(
          (folder) =>
            folder.id === currentPage.folder_id &&
            folder.vault_id === currentPage.vault_id &&
            !folder.is_deleted,
        )
      : null
    const restoredPage: Page = {
      ...currentPage,
      folder_id: targetFolder ? targetFolder.id : null,
      is_deleted: false,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      pages: previousState.pages.map((page) => (page.id === pageId ? restoredPage : page)),
    })

    try {
      await mutation.invoke('update_page', { page: restoredPage })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  permanentlyDeletePage: async (pageId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const pageToDelete = previousState.pages.find((page) => page.id === pageId)
    if (!pageToDelete) {
      throw new Error(`Page ${pageId} not found`)
    }

    mutation.apply({
      ...previousState,
      pages: previousState.pages.filter((page) => page.id !== pageId),
      blocks: previousState.blocks.filter((block) => block.page_id !== pageId),
    })

    try {
      await mutation.invoke('permanently_delete_page', { pageId: pageId })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  createCanvas: async (vaultId: string, folderId: string | null, title: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const timestamp = nowIso()
    const canvasId = crypto.randomUUID()
    const canvas: Canvas = {
      id: canvasId,
      vault_id: vaultId,
      folder_id: folderId,
      title,
      icon_emoji: null,
      exclude_from_ai: false,
      viewport_state: null,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    mutation.apply({
      ...previousState,
      canvases: [...previousState.canvases, canvas],
      ...(isDesktop() ? { activeVaultId: vaultId, activeFolderId: folderId, activePageId: null, activeCanvasId: canvasId, activeView: 'pages' as const } : {}),
    })

    try {
      await mutation.invoke('create_canvas', { canvas })
      mutation.finish()
      return canvas
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  renameCanvas: async (canvasId: string, title: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentCanvas = previousState.canvases.find((canvas) => canvas.id === canvasId)
    if (!currentCanvas) {
      throw new Error(`Canvas ${canvasId} not found`)
    }

    const updatedCanvas: Canvas = {
      ...currentCanvas,
      title,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      canvases: previousState.canvases.map((canvas) => (canvas.id === canvasId ? updatedCanvas : canvas)),
    })

    try {
      await mutation.invoke('update_canvas', { canvas: updatedCanvas })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  moveCanvas: async (canvasId: string, folderId: string | null) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentCanvas = previousState.canvases.find((canvas) => canvas.id === canvasId && !canvas.is_deleted)
    if (!currentCanvas) {
      throw new Error(`Canvas ${canvasId} not found`)
    }

    const targetFolder = folderId
      ? previousState.folders.find((folder) => folder.id === folderId && !folder.is_deleted)
      : null
    if (folderId && !targetFolder) {
      throw new Error(`Folder ${folderId} not found`)
    }
    if (targetFolder && targetFolder.vault_id !== currentCanvas.vault_id) {
      throw new Error('Cannot move a canvas to a different vault')
    }

    const updatedCanvas: Canvas = {
      ...currentCanvas,
      folder_id: folderId,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      canvases: previousState.canvases.map((canvas) => (canvas.id === canvasId ? updatedCanvas : canvas)),
      activeFolderId: previousState.activeCanvasId === canvasId ? folderId : previousState.activeFolderId,
    })

    try {
      await mutation.invoke('move_canvas', { canvas: updatedCanvas })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  deleteCanvas: async (canvasId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const canvasToDelete = previousState.canvases.find((canvas) => canvas.id === canvasId)
    if (!canvasToDelete) {
      throw new Error(`Canvas ${canvasId} not found`)
    }
    const hlc = generateHlc()
    const deletedCanvas: Canvas = {
      ...canvasToDelete,
      is_deleted: true,
      hlc_timestamp: hlc,
      updated_at: nowIso(),
    }
    const nextCanvases = previousState.canvases.map((canvas) => (canvas.id === canvasId ? deletedCanvas : canvas))
    const nextActiveCanvasId =
      previousState.activeCanvasId === canvasId
        ? (nextCanvases.find((canvas) => canvas.vault_id === canvasToDelete.vault_id && !canvas.is_deleted)?.id ?? null)
        : previousState.activeCanvasId

    mutation.apply({
      ...previousState,
      canvases: nextCanvases,
      activeCanvasId: nextActiveCanvasId,
      activePageId: nextActiveCanvasId ? null : previousState.activePageId,
    })

    try {
      await mutation.invoke('delete_canvas', { canvasId: canvasId, hlc })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  restoreCanvas: async (canvasId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentCanvas = previousState.canvases.find((canvas) => canvas.id === canvasId)
    if (!currentCanvas) {
      throw new Error(`Canvas ${canvasId} not found`)
    }

    const targetFolder = currentCanvas.folder_id
      ? previousState.folders.find(
          (folder) =>
            folder.id === currentCanvas.folder_id &&
            folder.vault_id === currentCanvas.vault_id &&
            !folder.is_deleted,
        )
      : null
    const restoredCanvas: Canvas = {
      ...currentCanvas,
      folder_id: targetFolder ? targetFolder.id : null,
      is_deleted: false,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      canvases: previousState.canvases.map((canvas) => (canvas.id === canvasId ? restoredCanvas : canvas)),
    })

    try {
      await mutation.invoke('update_canvas', { canvas: restoredCanvas })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  permanentlyDeleteCanvas: async (canvasId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const canvasToDelete = previousState.canvases.find((canvas) => canvas.id === canvasId)
    if (!canvasToDelete) {
      throw new Error(`Canvas ${canvasId} not found`)
    }

    mutation.apply({
      ...previousState,
      canvases: previousState.canvases.filter((canvas) => canvas.id !== canvasId),
      canvasNodes: previousState.canvasNodes.filter((node) => node.canvas_id !== canvasId),
      canvasEdges: previousState.canvasEdges.filter((edge) => edge.canvas_id !== canvasId),
    })

    try {
      await mutation.invoke('permanently_delete_canvas', { canvasId: canvasId })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  updateCanvasViewport: async (canvasId: string, viewport: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const currentCanvas = previousState.canvases.find((canvas) => canvas.id === canvasId)
    if (!currentCanvas) {
      throw new Error(`Canvas ${canvasId} not found`)
    }

    const updatedCanvas: Canvas = {
      ...currentCanvas,
      viewport_state: viewport,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      canvases: previousState.canvases.map((canvas) => (canvas.id === canvasId ? updatedCanvas : canvas)),
    })

    try {
      await mutation.invoke('update_canvas', { canvas: updatedCanvas })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  upsertBlock: async (block: Block) => {
    const mutation = new WorkspaceMutation(get, set)
    const timestamp = nowIso()
    const normalizedBlock: Block = {
      ...block,
      content_hash: await sha256Hex(block.content),
      hlc_timestamp: generateHlc(),
      updated_at: timestamp,
      created_at: block.created_at || timestamp,
      properties: block.properties ?? null,
      block_type: block.block_type || 'text',
    }
    const currentBlocks = mutation.before.blocks
    const nextBlocks = upsertBlockInSortedOrder(currentBlocks, normalizedBlock)

    mutation.apply({
      blocks: nextBlocks,
    })

    try {
      await mutation.invoke('upsert_block', { payload: normalizedBlock })
      playUiTone('page_saved')
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  reorderBlock: async (block: Block, orderingIndex: string) => {
    if (block.ordering_index === orderingIndex) return
    await get().upsertBlock({
      ...block,
      ordering_index: orderingIndex,
    })
  },

  deleteBlock: async (blockId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const blockToDelete = previousState.blocks.find((block) => block.id === blockId)
    if (!blockToDelete) {
      return
    }

    const timestamp = nowIso()
    const deletedBlock: Block = {
      ...blockToDelete,
      is_deleted: true,
      updated_at: timestamp,
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      blocks: previousState.blocks.filter((block) => block.id !== blockId),
    })

    try {
      await mutation.invoke('upsert_block', { payload: deletedBlock })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  // Unreviewed callers must never fall back to sequential backup/block writes.
  restorePageVersion: async () => {
    if (isDesktop()) throw new Error('Page history restore is not available on this device yet. Export the saved version to preserve its content.')
    throw new Error('Open Page history and review the complete restore before saving.')
  },

  upsertCanvasNode: async (node: CanvasNode) => {
    const mutation = new WorkspaceMutation(get, set)
    const timestamp = nowIso()
    const normalizedNode: CanvasNode = {
      ...node,
      content_hash: await sha256Hex(node.content),
      hlc_timestamp: generateHlc(),
      updated_at: timestamp,
      created_at: node.created_at || timestamp,
      color: node.color ?? null,
      properties: node.properties ?? null,
    }
    let previousNode: CanvasNode | undefined
    mutation.apply((state) => {
      previousNode = state.canvasNodes.find((item) => item.id === normalizedNode.id)
      return {
        canvasNodes: previousNode
          ? state.canvasNodes.map((item) => (item.id === normalizedNode.id ? normalizedNode : item))
          : [...state.canvasNodes, normalizedNode],
      }
    })

    try {
      await mutation.invoke('upsert_canvas_node', { payload: normalizedNode })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  upsertCanvasEdge: async (edge: CanvasEdge) => {
    const mutation = new WorkspaceMutation(get, set)
    const timestamp = nowIso()
    const normalizedEdge: CanvasEdge = {
      ...edge,
      hlc_timestamp: generateHlc(),
      updated_at: timestamp,
      created_at: edge.created_at || timestamp,
      label: edge.label ?? null,
      color: edge.color ?? null,
      properties: edge.properties ?? null,
    }
    let previousEdge: CanvasEdge | undefined
    mutation.apply((state) => {
      previousEdge = state.canvasEdges.find((item) => item.id === normalizedEdge.id)
      return {
        canvasEdges: previousEdge
          ? state.canvasEdges.map((item) => (item.id === normalizedEdge.id ? normalizedEdge : item))
          : [...state.canvasEdges, normalizedEdge],
      }
    })

    try {
      await mutation.invoke('upsert_canvas_edge', { payload: normalizedEdge })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  deleteCanvasNode: async (nodeId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const nodeToDelete = previousState.canvasNodes.find((node) => node.id === nodeId)
    if (!nodeToDelete) {
      return
    }

    const timestamp = nowIso()
    const deletedNode: CanvasNode = {
      ...nodeToDelete,
      is_deleted: true,
      updated_at: timestamp,
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      canvasNodes: previousState.canvasNodes.filter((node) => node.id !== nodeId),
    })

    try {
      await mutation.invoke('upsert_canvas_node', { payload: deletedNode })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  deleteCanvasEdge: async (edgeId: string) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const edgeToDelete = previousState.canvasEdges.find((edge) => edge.id === edgeId)
    if (!edgeToDelete) {
      return
    }

    const timestamp = nowIso()
    const deletedEdge: CanvasEdge = {
      ...edgeToDelete,
      is_deleted: true,
      updated_at: timestamp,
      hlc_timestamp: generateHlc(),
    }

    mutation.apply({
      ...previousState,
      canvasEdges: previousState.canvasEdges.filter((edge) => edge.id !== edgeId),
    })

    try {
      await mutation.invoke('upsert_canvas_edge', { payload: deletedEdge })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },

  applyCanvasOperation: async (operation: CanvasOperationInput) => {
    const mutation = new WorkspaceMutation(get, set)
    const previousState = mutation.before
    const timestamp = nowIso()
    const nodeChanges = await Promise.all((operation.upsertNodes ?? []).map(async (node) => ({
      ...node,
      content_hash: await sha256Hex(node.content),
      color: node.color ?? null,
      properties: node.properties ?? null,
      hlc_timestamp: generateHlc(),
      created_at: node.created_at || timestamp,
      updated_at: timestamp,
      is_deleted: false,
    } satisfies CanvasNode)))
    const edgeChanges = (operation.upsertEdges ?? []).map((edge) => ({
      ...edge,
      label: edge.label ?? null,
      color: edge.color ?? null,
      properties: edge.properties ?? null,
      hlc_timestamp: generateHlc(),
      created_at: edge.created_at || timestamp,
      updated_at: timestamp,
      is_deleted: false,
    } satisfies CanvasEdge))
    const deletedNodes = (operation.deleteNodeIds ?? []).flatMap((nodeId) => {
      const node = previousState.canvasNodes.find((candidate) => candidate.id === nodeId)
      return node ? [{ ...node, is_deleted: true, hlc_timestamp: generateHlc(), updated_at: timestamp }] : []
    })
    const deletedEdges = (operation.deleteEdgeIds ?? []).flatMap((edgeId) => {
      const edge = previousState.canvasEdges.find((candidate) => candidate.id === edgeId)
      return edge ? [{ ...edge, is_deleted: true, hlc_timestamp: generateHlc(), updated_at: timestamp }] : []
    })
    const nodeIds = new Set([...nodeChanges, ...deletedNodes].map((node) => node.id))
    const edgeIds = new Set([...edgeChanges, ...deletedEdges].map((edge) => edge.id))
    const nextCanvasNodes = [
      ...previousState.canvasNodes.filter((node) => !nodeIds.has(node.id)),
      ...nodeChanges,
    ]
    const nextCanvasEdges = [
      ...previousState.canvasEdges.filter((edge) => !edgeIds.has(edge.id)),
      ...edgeChanges,
    ]
    mutation.apply({ ...previousState, canvasNodes: nextCanvasNodes, canvasEdges: nextCanvasEdges })
    try {
      await mutation.invoke('apply_canvas_operation', {
        payload: {
          operation_id: operation.operationId ?? crypto.randomUUID(),
          nodes: [...nodeChanges, ...deletedNodes],
          edges: [...edgeChanges, ...deletedEdges],
        },
      })
      mutation.finish()
    } catch (error) {
      mutation.rollback()
      throw error
    }
  },
    }),
    {
      name: 'synapse-workspace-ui',
      partialize: (state) => ({ sidebarMode: state.sidebarMode, folderBrowserSort: state.folderBrowserSort }),
    },
  ),
)
