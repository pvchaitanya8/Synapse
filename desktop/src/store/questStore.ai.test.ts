import { afterEach, describe, expect, it, vi } from 'vitest'
import { useQuestStore } from './questStore'
import { useWorkspaceStore } from './workspaceStore'
import type { Quest, Vault } from '../types/workspace'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => undefined),
}))

vi.mock('../api/client', () => ({
  apiRequest: vi.fn(async () => {
    throw new Error('cloud unavailable')
  }),
}))

const now = '2026-06-10T10:00:00.000Z'

function quest(overrides: Partial<Quest> = {}): Quest {
  return {
    id: 'quest-1',
    vault_id: 'vault-1',
    collection_id: null,
    title: 'Prepare urgent release checklist',
    description: null,
    status: 'todo',
    priority: 'none',
    start_date: null,
    due_date: null,
    category: null,
    icon_emoji: null,
    my_day_date: null,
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

function vault(overrides: Partial<Vault> = {}): Vault {
  return {
    id: 'vault-1',
    user_id: 'user-1',
    name: 'QA Cloud',
    vault_type: 'cloud',
    icon_emoji: null,
    hlc_timestamp: '1781072269510:000000:test',
    is_deleted: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

describe('quest AI local proposals', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    useQuestStore.setState({
      quests: [],
      subtasks: [],
      reminders: [],
      attachments: [],
      activeQuestId: null,
      myDayIds: [],
    })
    useWorkspaceStore.setState({
      vaults: [],
      activeVaultId: null,
    })
  })

  it('generates reviewable schedule, category, and reminder actions without mutating state', async () => {
    useQuestStore.setState({
      quests: [quest()],
      subtasks: [],
      reminders: [],
      attachments: [],
    })

    const response = await useQuestStore
      .getState()
      .requestQuestAiProposals({ intent: 'suggest_schedule', questId: 'quest-1' })

    expect(response.actions.map((action) => action.type)).toEqual([
      'update_quest',
      'suggest_category',
      'create_reminder',
    ])
    expect(response.actions[0]?.payload).toMatchObject({
      quest_id: 'quest-1',
      fields: {
        priority: 'urgent',
        energy_level: 'medium',
        estimate_minutes: 30,
      },
    })
    expect(response.actions[1]?.payload).toMatchObject({
      quest_id: 'quest-1',
      fields: { category: 'Main Quest' },
    })
    expect(useQuestStore.getState().quests[0]?.priority).toBe('none')
    expect(useQuestStore.getState().reminders).toEqual([])
  })

  it('does not generate quest AI proposals for local vaults', async () => {
    useWorkspaceStore.setState({ vaults: [vault({ vault_type: 'local' })] })
    useQuestStore.setState({
      quests: [quest()],
      subtasks: [],
      reminders: [],
      attachments: [],
    })

    const response = await useQuestStore
      .getState()
      .requestQuestAiProposals({ intent: 'suggest_schedule', questId: 'quest-1' })

    expect(response.summary).toContain('disabled for local vaults')
    expect(response.actions).toEqual([])
  })

  it('does not generate quest AI proposals for AI-excluded quests', async () => {
    useWorkspaceStore.setState({ vaults: [vault()] })
    useQuestStore.setState({
      quests: [quest({ exclude_from_ai: true })],
      subtasks: [],
      reminders: [],
      attachments: [],
    })

    const response = await useQuestStore
      .getState()
      .requestQuestAiProposals({ intent: 'break_into_subtasks', questId: 'quest-1' })

    expect(response.summary).toContain('excluded from AI')
    expect(response.actions).toEqual([])
  })
})
