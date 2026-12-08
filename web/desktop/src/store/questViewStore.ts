import { create } from 'zustand'
import { useAuthStore } from './authStore'
import { useWorkspaceStore } from './workspaceStore'

export type QuestScope = 'myday' | 'all' | 'active' | 'completed' | 'planned' | 'overdue' | 'collection' | 'manage_collections' | 'trash' | 'habits'
export type QuestSortMode = 'manual' | 'due' | 'priority' | 'created' | 'updated'
export type QuestEntryScope = 'myday' | 'trash' | 'all'
export type QuestViewState = {
  activeScope: QuestScope
  searchQuery: string
  selectedCategory: string | null
  sortMode: QuestSortMode
  selectedQuestIds: string[]
  selectedCollectionId: string | null
  bulkCollectionId: string
  scrollTop: number
}

export function initialQuestView(entry: QuestEntryScope): QuestViewState {
  return { activeScope: entry, searchQuery: '', selectedCategory: null, sortMode: 'manual',
    selectedQuestIds: [], selectedCollectionId: null, bulkCollectionId: '', scrollTop: 0 }
}

export function questViewKey(accountId: string | null, vaultId: string | null, entry: QuestEntryScope): string {
  return JSON.stringify([accountId, vaultId, entry])
}

type QuestViewStore = {
  views: Record<string, QuestViewState>
  remember: (accountId: string | null, vaultId: string | null, entry: QuestEntryScope, view: QuestViewState) => void
}

// Presentation only: never persist editor contents or pending mutations here.
export const useQuestViewStore = create<QuestViewStore>((set) => ({
  views: {},
  remember: (accountId, vaultId, entry, view) => {
    // Canonical links need a fresh active view without rewriting the regular entry's preferences.
    if (entry === 'all') return
    const auth = useAuthStore.getState()
    if (!accountId || !vaultId || !auth.isAuthenticated || auth.isLocked || auth.user?.id !== accountId
      || useWorkspaceStore.getState().activeVaultId !== vaultId) return
    const key = questViewKey(accountId, vaultId, entry)
    set(state => ({ views: { ...state.views, [key]: { ...view, selectedQuestIds: [...view.selectedQuestIds] } } }))
  },
}))

useAuthStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id || state.isAuthenticated !== previous.isAuthenticated || state.isLocked !== previous.isLocked) {
    useQuestViewStore.setState({ views: {} })
  }
})
