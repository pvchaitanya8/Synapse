import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Page, Vault } from '../types/workspace'
import { useWorkspaceStore } from './workspaceStore'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))

const vault: Vault = {
  id: 'vault-1',
  user_id: 'user-1',
  name: 'QA Vault',
  vault_type: 'cloud',
  icon_emoji: null,
  hlc_timestamp: '1784434698139:000000:test',
  is_deleted: false,
  created_at: '2026-07-19T10:00:00.000Z',
  updated_at: '2026-07-19T10:00:00.000Z',
}

const page: Page = {
  id: 'page-1',
  vault_id: vault.id,
  folder_id: null,
  title: 'Existing page',
  icon_emoji: null,
  emoji: null,
  cover_image_url: null,
  banner_url: null,
  is_pinned: false,
  exclude_from_ai: false,
  word_count: 0,
  hlc_timestamp: '1784434698139:000001:test',
  is_deleted: false,
  created_at: '2026-07-19T10:00:00.000Z',
  updated_at: '2026-07-19T10:00:00.000Z',
}

function mockWorkspaceLoad() {
  invokeMock.mockImplementation(async (command: string) => {
    if (command === 'get_vaults') return [vault]
    if (command === 'get_pages_for_vault') return [page]
    if (command === 'get_folders' || command === 'get_canvases' || command === 'get_blocks') return []
    throw new Error(`Unexpected command: ${command}`)
  })
}

describe('workspaceStore.loadVaults', () => {
  beforeEach(() => {
    invokeMock.mockReset()
    mockWorkspaceLoad()
    useWorkspaceStore.setState({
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
    })
  })

  it('does not auto-open the first page during initial workspace load', async () => {
    await useWorkspaceStore.getState().loadVaults()

    const state = useWorkspaceStore.getState()
    expect(state.activeVaultId).toBe(vault.id)
    expect(state.isVaultsLoaded).toBe(true)
    expect(state.activeView).toBe('hub')
    expect(state.activePageId).toBeNull()
    expect(state.pages).toEqual([page])
  })

  it('preserves an explicitly selected page during refresh', async () => {
    useWorkspaceStore.setState({
      vaults: [vault],
      pages: [page],
      activeVaultId: vault.id,
      activePageId: page.id,
      activeView: 'pages',
    })

    await useWorkspaceStore.getState().loadVaults()

    const state = useWorkspaceStore.getState()
    expect(state.activeView).toBe('pages')
    expect(state.activePageId).toBe(page.id)
  })
})
