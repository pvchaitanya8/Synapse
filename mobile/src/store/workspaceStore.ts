import { create } from 'zustand'
import { vaultApi, folderApi, pageApi, blockApi, canvasApi } from '../api/endpoints'
import { mmkvCache } from '../cache/mmkvCache'
import type { Vault, Folder, Page, Canvas, Block } from '../types/workspace'
import type { CanvasWithContentResponse, PageWithBlocksResponse } from '../api/endpoints'

const pageDetailCacheKey = (pageId: string) => `ws:page:${pageId}`
const canvasDetailCacheKey = (canvasId: string) => `ws:canvas:${canvasId}`

function sortPagesForMobile(pages: Page[]): Page[] {
  return [...pages]
    .filter((page) => !page.is_deleted)
    .sort((a, b) => {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    })
}

function sortBlocksByRank(blocks: Block[]): Block[] {
  return [...blocks]
    .filter((block) => !block.is_deleted)
    .sort((a, b) => a.ordering_index.localeCompare(b.ordering_index))
}

function sortCanvasesForMobile(canvases: Canvas[]): Canvas[] {
  return [...canvases]
    .filter((canvas) => !canvas.is_deleted)
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
}

function normalizeCanvasDetail(detail: CanvasWithContentResponse): CanvasWithContentResponse {
  return {
    canvas: detail.canvas,
    nodes: [...detail.nodes].filter((node) => !node.is_deleted),
    edges: [...detail.edges].filter((edge) => !edge.is_deleted),
  }
}

function normalizePageDetail(detail: PageWithBlocksResponse): PageWithBlocksResponse {
  return {
    page: detail.page,
    blocks: sortBlocksByRank(detail.blocks),
  }
}

type WorkspaceState = {
  vaults: Vault[]
  activeVaultId: string | null
  folders: Folder[]
  pages: Page[]
  canvases: Canvas[]
  currentPage: PageWithBlocksResponse | null
  currentCanvas: CanvasWithContentResponse | null
  isLoading: boolean

  loadVaults: () => Promise<void>
  setActiveVault: (vaultId: string) => void
  loadFolders: (vaultId: string) => Promise<void>
  loadPages: (vaultId: string) => Promise<void>
  loadCanvases: (vaultId: string) => Promise<void>
  loadPageDetail: (pageId: string) => Promise<void>
  loadCanvasDetail: (canvasId: string) => Promise<void>

  createVault: (name: string) => Promise<void>
  updateVault: (vaultId: string, name: string) => Promise<void>
  deleteVault: (vaultId: string) => Promise<void>

  createFolder: (vaultId: string, name: string, parentFolderId?: string) => Promise<void>
  updateFolder: (folderId: string, name: string) => Promise<void>
  deleteFolder: (folderId: string) => Promise<void>

  createPage: (vaultId: string, title: string, folderId?: string) => Promise<Page>
  updatePage: (pageId: string, data: { title?: string; folder_id?: string | null; is_pinned?: boolean; exclude_from_ai?: boolean }) => Promise<Page>
  updatePageTextBlock: (blockId: string, content: string) => Promise<Block>
  deletePage: (pageId: string) => Promise<void>
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  vaults: mmkvCache.get<Vault[]>('ws:vaults') ?? [],
  activeVaultId: mmkvCache.get<string>('ws:activeVaultId') ?? null,
  folders: mmkvCache.get<Folder[]>('ws:folders') ?? [],
  pages: sortPagesForMobile(mmkvCache.get<Page[]>('ws:pages') ?? []),
  canvases: sortCanvasesForMobile(mmkvCache.get<Canvas[]>('ws:canvases') ?? []),
  currentPage: null,
  currentCanvas: null,
  isLoading: false,

  loadVaults: async () => {
    set({ isLoading: true })
    try {
      const vaults = await vaultApi.list()
      set({ vaults })
      mmkvCache.set('ws:vaults', vaults)
      // Auto-select first vault if none selected
      if (!get().activeVaultId && vaults.length > 0) {
        const firstId = vaults[0].id
        set({ activeVaultId: firstId })
        mmkvCache.set('ws:activeVaultId', firstId)
      }
    } finally {
      set({ isLoading: false })
    }
  },

  setActiveVault: (vaultId) => {
    set({ activeVaultId: vaultId, folders: [], pages: [], canvases: [], currentPage: null, currentCanvas: null })
    mmkvCache.set('ws:activeVaultId', vaultId)
  },

  loadFolders: async (vaultId) => {
    const folders = await folderApi.list(vaultId)
    set({ folders })
    mmkvCache.set('ws:folders', folders)
  },

  loadPages: async (vaultId) => {
    const pages = sortPagesForMobile(await pageApi.list(vaultId))
    set({ pages })
    mmkvCache.set('ws:pages', pages)
  },

  loadCanvases: async (vaultId) => {
    const canvases = sortCanvasesForMobile(await canvasApi.list(vaultId))
    set({ canvases })
    mmkvCache.set('ws:canvases', canvases)
  },

  loadPageDetail: async (pageId) => {
    const cached = mmkvCache.get<PageWithBlocksResponse>(pageDetailCacheKey(pageId))
    if (cached) {
      set({ currentPage: normalizePageDetail(cached) })
    }

    const detail = normalizePageDetail(await pageApi.get(pageId))
    set((s) => {
      const shouldMergePage =
        s.activeVaultId === detail.page.vault_id || s.pages.some((page) => page.id === detail.page.id)
      const pages = shouldMergePage
        ? sortPagesForMobile([...s.pages.filter((page) => page.id !== detail.page.id), detail.page])
        : s.pages

      if (shouldMergePage) {
        mmkvCache.set('ws:pages', pages)
      }

      return { currentPage: detail, pages }
    })
    mmkvCache.set(pageDetailCacheKey(pageId), detail)
  },

  loadCanvasDetail: async (canvasId) => {
    const cached = mmkvCache.get<CanvasWithContentResponse>(canvasDetailCacheKey(canvasId))
    if (cached) {
      set({ currentCanvas: normalizeCanvasDetail(cached) })
    }

    const detail = normalizeCanvasDetail(await canvasApi.get(canvasId))
    set((s) => {
      const shouldMergeCanvas =
        s.activeVaultId === detail.canvas.vault_id || s.canvases.some((canvas) => canvas.id === detail.canvas.id)
      const canvases = shouldMergeCanvas
        ? sortCanvasesForMobile([...s.canvases.filter((canvas) => canvas.id !== detail.canvas.id), detail.canvas])
        : s.canvases

      if (shouldMergeCanvas) {
        mmkvCache.set('ws:canvases', canvases)
      }

      return { currentCanvas: detail, canvases }
    })
    mmkvCache.set(canvasDetailCacheKey(canvasId), detail)
  },

  createVault: async (name) => {
    const vault = await vaultApi.create({ name, vault_type: 'cloud' })
    set((s) => ({ vaults: [...s.vaults, vault] }))
  },

  updateVault: async (vaultId, name) => {
    const updated = await vaultApi.update(vaultId, { name })
    set((s) => ({ vaults: s.vaults.map((v) => (v.id === vaultId ? updated : v)) }))
  },

  deleteVault: async (vaultId) => {
    await vaultApi.delete(vaultId)
    set((s) => ({
      vaults: s.vaults.filter((v) => v.id !== vaultId),
      activeVaultId: s.activeVaultId === vaultId ? null : s.activeVaultId,
    }))
  },

  createFolder: async (vaultId, name, parentFolderId) => {
    const folder = await folderApi.create(vaultId, { name, parent_folder_id: parentFolderId })
    set((s) => ({ folders: [...s.folders, folder] }))
  },

  updateFolder: async (folderId, name) => {
    const updated = await folderApi.update(folderId, { name })
    set((s) => ({ folders: s.folders.map((f) => (f.id === folderId ? updated : f)) }))
  },

  deleteFolder: async (folderId) => {
    await folderApi.delete(folderId)
    set((s) => ({ folders: s.folders.filter((f) => f.id !== folderId) }))
  },

  createPage: async (vaultId, title, folderId) => {
    const page = await pageApi.create(vaultId, { title, folder_id: folderId })
    set((s) => {
      const pages = sortPagesForMobile([...s.pages, page])
      mmkvCache.set('ws:pages', pages)
      return { pages }
    })
    return page
  },

  updatePage: async (pageId, data) => {
    const updated = await pageApi.update(pageId, data)
    set((s) => {
      const pages = sortPagesForMobile(s.pages.map((p) => (p.id === pageId ? updated : p)))
      const currentPage =
        s.currentPage?.page.id === pageId
          ? { ...s.currentPage, page: updated }
          : s.currentPage

      mmkvCache.set('ws:pages', pages)
      if (currentPage?.page.id === pageId) {
        mmkvCache.set(pageDetailCacheKey(pageId), currentPage)
      }

      return { pages, currentPage }
    })
    return updated
  },

  updatePageTextBlock: async (blockId, content) => {
    const updated = await blockApi.update(blockId, { content, block_type: 'text' })
    set((s) => {
      if (!s.currentPage || s.currentPage.page.id !== updated.page_id) {
        return {}
      }

      const currentPage = normalizePageDetail({
        ...s.currentPage,
        blocks: s.currentPage.blocks.map((block) => (block.id === blockId ? updated : block)),
      })
      mmkvCache.set(pageDetailCacheKey(currentPage.page.id), currentPage)
      return { currentPage }
    })
    return updated
  },

  deletePage: async (pageId) => {
    await pageApi.delete(pageId)
    set((s) => {
      const pages = s.pages.filter((p) => p.id !== pageId)
      mmkvCache.set('ws:pages', pages)
      mmkvCache.delete(pageDetailCacheKey(pageId))
      return {
        pages,
        currentPage: s.currentPage?.page.id === pageId ? null : s.currentPage,
      }
    })
  },
}))
