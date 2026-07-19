import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QuestsView from './QuestsView'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Quest, Vault } from '../types/workspace'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (command: string) => {
    if (command.startsWith('get_')) return []
    return undefined
  }),
}))

vi.mock('../components/ui/toastContext', () => ({
  useToast: () => ({ toast: vi.fn() }),
}))

const now = '2026-06-10T10:00:00.000Z'

function vault(overrides: Partial<Vault> = {}): Vault {
  return {
    id: 'vault-1',
    user_id: 'user-1',
    name: 'QA Vault',
    vault_type: 'cloud',
    icon_emoji: null,
    hlc_timestamp: '1781072269510:000000:test',
    is_deleted: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function quest(overrides: Partial<Quest> = {}): Quest {
  return {
    id: 'quest-1',
    vault_id: 'vault-1',
    collection_id: null,
    title: 'Delete me through UI',
    description: null,
    status: 'todo',
    priority: 'none',
    start_date: null,
    due_date: null,
    category: null,
    icon_emoji: null,
    my_day_date: '2026-06-10',
    estimate_minutes: null,
    energy_level: null,
    completed_at: null,
    ordering_index: 'a0',
    is_pinned: false,
    is_starred: false,
    rrule: null,
    exclude_from_ai: false,
    hlc_timestamp: '1781072269510:000000:test',
    is_deleted: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

function seedQuestScreen() {
  useQuestStore.setState({
    collections: [],
    deletedCollections: [],
    quests: [quest()],
    deletedQuests: [],
    subtasks: [],
    reminders: [],
    attachments: [],
    activeCollectionId: null,
    activeQuestId: null,
    statusFilter: null,
    myDayIds: ['quest-1'],
    lastXpEvent: 0,
    loadCollections: vi.fn(async () => undefined),
    loadQuestTrash: vi.fn(async () => undefined),
    loadQuests: vi.fn(async () => undefined),
    deleteQuest: vi.fn(async (questId: string) => {
      useQuestStore.setState((state) => {
        const deletedQuest = state.quests.find((item) => item.id === questId)
        return {
          quests: state.quests.filter((item) => item.id !== questId),
          deletedQuests: deletedQuest
            ? [...state.deletedQuests, { ...deletedQuest, is_deleted: true }]
            : state.deletedQuests,
          myDayIds: state.myDayIds.filter((id) => id !== questId),
          activeQuestId: state.activeQuestId === questId ? null : state.activeQuestId,
        }
      })
    }),
  })

  useWorkspaceStore.setState({
    activeVaultId: 'vault-1',
    vaults: [vault()],
  })
}

describe('QuestsView delete flow', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('deletes a quest through the right-click menu after confirmation', async () => {
    seedQuestScreen()
    render(<QuestsView />)

    const questTitle = screen.getByText('Delete me through UI')
    fireEvent.contextMenu(questTitle)
    fireEvent.click(screen.getByRole('button', { name: 'Delete task' }))

    const dialog = screen.getByRole('dialog', { name: 'Delete "Delete me through UI"?' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() => {
      expect(screen.queryByText('Delete me through UI')).not.toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: /Collections/i }))
    fireEvent.click(screen.getByRole('button', { name: /Trash/i }))
    expect(await screen.findByText('Delete me through UI')).toBeInTheDocument()
  })
})
