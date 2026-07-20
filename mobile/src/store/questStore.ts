import { create } from 'zustand'
import { questApi, subtaskApi, questReminderApi, questCollectionApi } from '../api/endpoints'
import { mmkvCache } from '../cache/mmkvCache'
import type { Quest, QuestCollection, QuestSubtask, QuestReminder } from '../types/workspace'
import type { QuestAiProposalAction, QuestAiProposalResponse, QuestWithDetailsResponse } from '../api/endpoints'
import { useNotificationStore } from './notificationStore'

const QUESTS_CACHE_KEY = 'q:quests'
const COLLECTIONS_CACHE_KEY = 'q:collections'
const MY_DAY_CACHE_KEY = 'q:my_day_ids'

type QuestFilters = { status?: string; priority?: string; collection_id?: string }
type CreateQuestPayload = {
  title: string
  description?: string
  status?: string
  priority?: string
  start_date?: string | null
  due_date?: string | null
  category?: string | null
  icon_emoji?: string | null
  my_day_date?: string | null
  estimate_minutes?: number | null
  energy_level?: Quest['energy_level']
  collection_id?: string
  is_starred?: boolean
  rrule?: string | null
}
type UpdateQuestPayload = {
  title?: string
  description?: string | null
  status?: string
  priority?: string
  start_date?: string | null
  due_date?: string | null
  category?: string | null
  icon_emoji?: string | null
  my_day_date?: string | null
  estimate_minutes?: number | null
  energy_level?: Quest['energy_level']
  collection_id?: string | null
  is_pinned?: boolean
  is_starred?: boolean
  rrule?: string | null
}

function localDateInput(value: Date = new Date()): string {
  const month = `${value.getMonth() + 1}`.padStart(2, '0')
  const day = `${value.getDate()}`.padStart(2, '0')
  return `${value.getFullYear()}-${month}-${day}`
}

function myDayIdsForQuests(quests: Quest[], fallbackIds: string[] = []): string[] {
  const today = localDateInput()
  const fallback = new Set(fallbackIds)
  return quests
    .filter((quest) => quest.status !== 'done' && (quest.my_day_date === today || fallback.has(quest.id)))
    .map((quest) => quest.id)
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key]
  return typeof value === 'string' ? value : null
}

function payloadNumber(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isQuestStatus(value: string): value is Quest['status'] {
  return value === 'backlog' || value === 'todo' || value === 'in_progress' || value === 'done'
}

function isQuestPriority(value: string): value is Quest['priority'] {
  return value === 'none' || value === 'low' || value === 'medium' || value === 'high' || value === 'urgent'
}

function isQuestEnergy(value: string): value is NonNullable<Quest['energy_level']> {
  return value === 'low' || value === 'medium' || value === 'high'
}

function payloadQuestUpdate(payload: Record<string, unknown>): UpdateQuestPayload {
  const rawFields = payload.fields
  if (!isRecord(rawFields)) return {}

  const fields: UpdateQuestPayload = {}
  const title = payloadString(rawFields, 'title')
  if (title !== null) fields.title = title
  const description = payloadString(rawFields, 'description')
  if (description !== null || rawFields.description === null) fields.description = description
  const status = payloadString(rawFields, 'status')
  if (status !== null && isQuestStatus(status)) fields.status = status
  const priority = payloadString(rawFields, 'priority')
  if (priority !== null && isQuestPriority(priority)) fields.priority = priority
  const startDate = payloadString(rawFields, 'start_date')
  if (startDate !== null || rawFields.start_date === null) fields.start_date = startDate
  const dueDate = payloadString(rawFields, 'due_date')
  if (dueDate !== null || rawFields.due_date === null) fields.due_date = dueDate
  const category = payloadString(rawFields, 'category')
  if (category !== null || rawFields.category === null) fields.category = category
  const iconEmoji = payloadString(rawFields, 'icon_emoji')
  if (iconEmoji !== null || rawFields.icon_emoji === null) fields.icon_emoji = iconEmoji
  const myDayDate = payloadString(rawFields, 'my_day_date')
  if (myDayDate !== null || rawFields.my_day_date === null) fields.my_day_date = myDayDate
  const estimateMinutes = payloadNumber(rawFields, 'estimate_minutes')
  if (estimateMinutes !== null || rawFields.estimate_minutes === null) fields.estimate_minutes = estimateMinutes
  const energy = payloadString(rawFields, 'energy_level')
  if (energy !== null && isQuestEnergy(energy)) fields.energy_level = energy
  if (rawFields.energy_level === null) fields.energy_level = null
  const collectionId = payloadString(rawFields, 'collection_id')
  if (collectionId !== null || rawFields.collection_id === null) fields.collection_id = collectionId
  return fields
}

function persistQuests(quests: Quest[]) {
  mmkvCache.set(QUESTS_CACHE_KEY, quests)
}

function persistCollections(collections: QuestCollection[]) {
  mmkvCache.set(COLLECTIONS_CACHE_KEY, collections)
}

function persistMyDayIds(myDayIds: string[]) {
  mmkvCache.set(MY_DAY_CACHE_KEY, myDayIds)
}

type QuestState = {
  quests: Quest[]
  collections: QuestCollection[]
  currentQuest: QuestWithDetailsResponse | null
  myDayIds: string[]
  isLoading: boolean

  loadQuests: (vaultId: string, filters?: QuestFilters) => Promise<void>
  loadCollections: (vaultId: string) => Promise<void>
  loadQuestDetail: (questId: string) => Promise<void>

  createQuest: (vaultId: string, data: CreateQuestPayload) => Promise<Quest>
  updateQuest: (questId: string, data: UpdateQuestPayload) => Promise<void>
  deleteQuest: (questId: string) => Promise<void>
  completeQuest: (questId: string, isCompleted: boolean) => Promise<void>
  toggleQuestStar: (questId: string) => Promise<void>
  setQuestMyDay: (questId: string, isAssigned: boolean) => Promise<void>

  createSubtask: (questId: string, title: string) => Promise<void>
  toggleSubtask: (subtaskId: string, isCompleted: boolean) => Promise<void>
  deleteSubtask: (subtaskId: string) => Promise<void>

  createReminder: (questId: string, remindAt: string, reminderType: string) => Promise<void>
  deleteReminder: (reminderId: string) => Promise<void>

  createCollection: (vaultId: string, name: string) => Promise<void>
  deleteCollection: (collectionId: string) => Promise<void>
  requestQuestAiProposals: (request: { intent: string; vaultId?: string; questId?: string; text?: string }) => Promise<QuestAiProposalResponse>
  acceptQuestAiProposal: (action: QuestAiProposalAction) => Promise<void>
}

export const useQuestStore = create<QuestState>((set, get) => ({
  quests: mmkvCache.get<Quest[]>(QUESTS_CACHE_KEY) ?? [],
  collections: mmkvCache.get<QuestCollection[]>(COLLECTIONS_CACHE_KEY) ?? [],
  currentQuest: null,
  myDayIds: mmkvCache.get<string[]>(MY_DAY_CACHE_KEY) ?? [],
  isLoading: false,

  loadQuests: async (vaultId, filters) => {
    set({ isLoading: true })
    try {
      const quests = await questApi.list(vaultId, filters)
      const myDayIds = myDayIdsForQuests(quests, get().myDayIds)
      set({ quests, myDayIds })
      persistQuests(quests)
      persistMyDayIds(myDayIds)
    } finally {
      set({ isLoading: false })
    }
  },

  loadCollections: async (vaultId) => {
    const collections = await questCollectionApi.list(vaultId)
    set({ collections })
    persistCollections(collections)
  },

  loadQuestDetail: async (questId) => {
    const detail = await questApi.get(questId)
    set((s) => {
      const quests = s.quests.some((q) => q.id === questId)
        ? s.quests.map((q) => (q.id === questId ? detail.quest : q))
        : s.quests
      const myDayIds = myDayIdsForQuests(quests, s.myDayIds)
      persistQuests(quests)
      persistMyDayIds(myDayIds)
      return { currentQuest: detail, quests, myDayIds }
    })
  },

  createQuest: async (vaultId, data) => {
    const quest = await questApi.create(vaultId, {
      ...data,
      is_starred: data.is_starred ?? false,
      rrule: data.rrule ?? null,
    })
    set((s) => {
      const quests = [...s.quests, quest]
      const myDayIds = myDayIdsForQuests(quests, s.myDayIds)
      persistQuests(quests)
      persistMyDayIds(myDayIds)
      return { quests, myDayIds }
    })
    return quest
  },

  updateQuest: async (questId, data) => {
    const updated = await questApi.update(questId, data)
    set((s) => {
      const quests = s.quests.map((q) => (q.id === questId ? updated : q))
      const myDayIds = myDayIdsForQuests(quests, s.myDayIds)
      persistQuests(quests)
      persistMyDayIds(myDayIds)
      return {
        quests,
        myDayIds,
        currentQuest: s.currentQuest?.quest.id === questId
          ? { ...s.currentQuest, quest: updated }
          : s.currentQuest,
      }
    })
  },

  deleteQuest: async (questId) => {
    await questApi.delete(questId)
    set((s) => {
      const quests = s.quests.filter((q) => q.id !== questId)
      const myDayIds = s.myDayIds.filter((id) => id !== questId)
      persistQuests(quests)
      persistMyDayIds(myDayIds)
      return {
        quests,
        myDayIds,
        currentQuest: s.currentQuest?.quest.id === questId ? null : s.currentQuest,
      }
    })
  },

  completeQuest: async (questId, isCompleted) => {
    await get().updateQuest(questId, { status: isCompleted ? 'done' : 'todo' })
  },

  toggleQuestStar: async (questId) => {
    const quest = get().quests.find((q) => q.id === questId) ?? get().currentQuest?.quest
    if (!quest || quest.id !== questId) return
    await get().updateQuest(questId, { is_starred: !quest.is_starred })
  },

  setQuestMyDay: async (questId, isAssigned) => {
    await get().updateQuest(questId, { my_day_date: isAssigned ? localDateInput() : null })
  },

  createSubtask: async (questId, title) => {
    const subtask = await subtaskApi.create(questId, { title })
    set((s) => ({
      currentQuest: s.currentQuest?.quest.id === questId
        ? { ...s.currentQuest, subtasks: [...s.currentQuest.subtasks, subtask] }
        : s.currentQuest,
    }))
  },

  toggleSubtask: async (subtaskId, isCompleted) => {
    const updated = await subtaskApi.update(subtaskId, { is_completed: isCompleted })
    set((s) => ({
      currentQuest: s.currentQuest
        ? { ...s.currentQuest, subtasks: s.currentQuest.subtasks.map((st) => (st.id === subtaskId ? updated : st)) }
        : null,
    }))
  },

  deleteSubtask: async (subtaskId) => {
    await subtaskApi.delete(subtaskId)
    set((s) => ({
      currentQuest: s.currentQuest
        ? { ...s.currentQuest, subtasks: s.currentQuest.subtasks.filter((st) => st.id !== subtaskId) }
        : null,
    }))
  },

  createReminder: async (questId, remindAt, reminderType) => {
    const reminder = await questReminderApi.create(questId, { remind_at: remindAt, reminder_type: reminderType })
    await useNotificationStore.getState().fetchNotifications()
    set((s) => ({
      currentQuest: s.currentQuest?.quest.id === questId
        ? { ...s.currentQuest, reminders: [...s.currentQuest.reminders, reminder] }
        : s.currentQuest,
    }))
  },

  deleteReminder: async (reminderId) => {
    await questReminderApi.delete(reminderId)
    await useNotificationStore.getState().fetchNotifications()
    set((s) => ({
      currentQuest: s.currentQuest
        ? { ...s.currentQuest, reminders: s.currentQuest.reminders.filter((r) => r.id !== reminderId) }
        : null,
    }))
  },

  createCollection: async (vaultId, name) => {
    const collection = await questCollectionApi.create(vaultId, { name })
    set((s) => {
      const collections = [...s.collections, collection]
      persistCollections(collections)
      return { collections }
    })
  },

  deleteCollection: async (collectionId) => {
    await questCollectionApi.delete(collectionId)
    set((s) => {
      const collections = s.collections.filter((c) => c.id !== collectionId)
      persistCollections(collections)
      return { collections }
    })
  },

  requestQuestAiProposals: async (request) =>
    questApi.proposals({
      intent: request.intent,
      vault_id: request.vaultId ?? null,
      quest_id: request.questId ?? null,
      text: request.text ?? null,
    }),

  acceptQuestAiProposal: async (action) => {
    const questId = payloadString(action.payload, 'quest_id')
    if (action.type === 'add_my_day') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      await get().setQuestMyDay(questId, true)
      return
    }
    if (action.type === 'create_subtask') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      const title = payloadString(action.payload, 'title')
      if (!title) throw new Error('AI proposal is missing subtask title')
      await get().createSubtask(questId, title)
      return
    }
    if (action.type === 'create_reminder') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      const remindAt = payloadString(action.payload, 'remind_at')
      if (!remindAt) throw new Error('AI proposal is missing reminder time')
      await get().createReminder(questId, remindAt, 'notification')
      return
    }
    if (action.type === 'update_quest' || action.type === 'suggest_category') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      await get().updateQuest(questId, payloadQuestUpdate(action.payload))
    }
  },
}))
