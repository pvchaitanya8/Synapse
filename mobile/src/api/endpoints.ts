import { api } from './client'
import type {
  Vault,
  Folder,
  Page,
  Canvas,
  CanvasNode,
  CanvasEdge,
  Block,
  Quest,
  QuestCollection,
  QuestSubtask,
  QuestReminder,
  CalendarEvent,
  CalendarEventReminder,
  TimeBlock,
  Tag,
  EntityTag,
  KnowledgeGraphEdge,
  CaptureItem,
  Habit,
  HabitCompletion,
} from '../types/workspace'

// ============================================================
// RESPONSE TYPES (matching backend Pydantic schemas)
// These extend the workspace types for API-specific response shapes
// ============================================================

export type PageWithBlocksResponse = {
  page: Page
  blocks: Block[]
}

export type CanvasWithContentResponse = {
  canvas: Canvas
  nodes: CanvasNode[]
  edges: CanvasEdge[]
}

export type QuestWithDetailsResponse = {
  quest: Quest
  subtasks: QuestSubtask[]
  reminders: QuestReminder[]
}

export type QuestAiProposalAction = {
  type: 'create_quest' | 'update_quest' | 'create_subtask' | 'create_reminder' | 'add_my_day' | 'suggest_category'
  label: string
  rationale: string
  confidence: number
  payload: Record<string, unknown>
}

export type QuestAiProposalResponse = {
  summary: string
  actions: QuestAiProposalAction[]
}

export type CalendarEventWithRemindersResponse = {
  event: CalendarEvent
  reminders: CalendarEventReminder[]
}

export type TriageResponse = {
  capture_id: string
  target_type: 'page' | 'quest'
  target_id: string
}

export type CaptureColor = CaptureItem['color']

export type StreakResponse = {
  habit_id: string
  current_streak: number
  longest_streak: number
  total_completions: number
  last_completed_date: string | null
  timezone: string
}

export type CreateHabitPayload = {
  name: string
  icon_emoji?: string | null
  vault_id?: string | null
  target_frequency?: Habit['target_frequency']
  target_count?: number
  recurrence_rule?: string | null
  timezone?: string
  color?: string
}

export type UpdateHabitPayload = {
  name?: string
  icon_emoji?: string | null
  target_frequency?: Habit['target_frequency']
  target_count?: number
  recurrence_rule?: string | null
  timezone?: string
  color?: string
}

export type CompleteHabitPayload = {
  completed_at?: string
  timezone?: string
}

export type SynixPageRef = {
  entity_type: string
  entity_id: string
  page_id: string
  page_title: string
  block_id?: string | null
  excerpt: string
  range?: { start: number; end: number } | null
  label?: string | null
}

export type SynixConversation = {
  id: string
  user_id: string
  title: string
  model_id: string
  system_prompt?: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export type SynixMessage = {
  id: string
  conversation_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  token_count?: number | null
  latency_ms?: number | null
  sources: SynixPageRef[]
  agent_steps?: SynixAgentStep[]
  created_at: string
}

export type SynixSendResponse = {
  conversation: SynixConversation
  messages: SynixMessage[]
}

export type SynixProviderStatus = {
  status: 'ready' | 'unavailable'
  provider: string
  model: string
  mode: string
  reason: string | null
}

export type SynixAgentStep = {
  id: string
  label: string
  status: string
  detail: string
}

export type SynixReviewAction = {
  id: string
  type: string
  label: string
  rationale: string
  confidence: number
  payload: Record<string, unknown>
  status: string
  created_at: string
}

export type SynixAgentResponse = {
  conversation: SynixConversation
  messages: SynixMessage[]
  answer: string
  sources: SynixPageRef[]
  steps: SynixAgentStep[]
  review_actions: SynixReviewAction[]
  unavailable_capabilities: string[]
  latency_ms: number
  provider: string
  model: string
}

export type HabitReminderPayload = {
  remind_at: string
  reminder_type?: 'notification' | 'email'
}

export type HabitReminderResponse = {
  id: string
  habit_id: string
  remind_at: string
  reminder_type: 'notification' | 'email'
  is_triggered: boolean
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export type CreateCapturePayload = {
  title?: string
  body?: string
  source?: CaptureItem['source']
  vault_id?: string | null
  color?: CaptureColor
  is_pinned?: boolean
  reminder_at?: string | null
  audio_url?: string | null
  audio_transcription?: string | null
}

export type UpdateCapturePayload = {
  title?: string
  body?: string
  vault_id?: string | null
  is_triaged?: boolean
  triaged_to_type?: 'page' | 'quest' | null
  triaged_to_id?: string | null
  color?: CaptureColor
  is_pinned?: boolean
  reminder_at?: string | null
  audio_url?: string | null
  audio_transcription?: string | null
}

// ============================================================
// VAULTS
// ============================================================
export const vaultApi = {
  list: () =>
    api.get<Vault[]>('/vaults/').then((r) => r.data),

  create: (data: { name: string; vault_type: 'cloud'; icon_emoji?: string }) =>
    api.post<Vault>('/vaults/', data).then((r) => r.data),

  update: (vaultId: string, data: { name?: string; icon_emoji?: string }) =>
    api.patch<Vault>(`/vaults/${vaultId}`, data).then((r) => r.data),

  delete: (vaultId: string) =>
    api.delete(`/vaults/${vaultId}`),
}

// ============================================================
// FOLDERS
// ============================================================
export const folderApi = {
  list: (vaultId: string) =>
    api.get<Folder[]>(`/vaults/${vaultId}/folders`).then((r) => r.data),

  create: (vaultId: string, data: { name: string; parent_folder_id?: string }) =>
    api.post<Folder>(`/vaults/${vaultId}/folders`, data).then((r) => r.data),

  update: (folderId: string, data: { name?: string; parent_folder_id?: string }) =>
    api.patch<Folder>(`/folders/${folderId}`, data).then((r) => r.data),

  delete: (folderId: string) =>
    api.delete(`/folders/${folderId}`),
}

// ============================================================
// PAGES
// ============================================================
export const pageApi = {
  list: (vaultId: string, folderId?: string) =>
    api.get<Page[]>(`/vaults/${vaultId}/pages`, {
      params: folderId ? { folder_id: folderId } : undefined,
    }).then((r) => r.data),

  get: (pageId: string) =>
    api.get<PageWithBlocksResponse>(`/pages/${pageId}`).then((r) => r.data),

  create: (vaultId: string, data: { title: string; folder_id?: string; icon_emoji?: string }) =>
    api.post<Page>(`/vaults/${vaultId}/pages`, data).then((r) => r.data),

  update: (pageId: string, data: { title?: string; folder_id?: string | null; icon_emoji?: string; is_pinned?: boolean; exclude_from_ai?: boolean }) =>
    api.patch<Page>(`/pages/${pageId}`, data).then((r) => r.data),

  delete: (pageId: string) =>
    api.delete(`/pages/${pageId}`),
}

// ============================================================
// CANVASES
// ============================================================
export const canvasApi = {
  list: (vaultId: string) =>
    api.get<Canvas[]>(`/vaults/${vaultId}/canvases`).then((r) => r.data),

  get: (canvasId: string) =>
    api.get<CanvasWithContentResponse>(`/canvases/${canvasId}`).then((r) => r.data),
}

export const blockApi = {
  create: (pageId: string, data: {
    block_type?: string
    content: string
    ordering_index: string
    properties?: string | null
  }) =>
    api.post<Block>(`/pages/${pageId}/blocks`, data).then((r) => r.data),

  update: (blockId: string, data: {
    content?: string
    block_type?: string
    ordering_index?: string
    properties?: string | null
  }) =>
    api.patch<Block>(`/blocks/${blockId}`, data).then((r) => r.data),

  delete: (blockId: string) =>
    api.delete(`/blocks/${blockId}`),
}

// ============================================================
// QUESTS
// ============================================================
export const questApi = {
  list: (vaultId: string, params?: { status?: string; priority?: string; collection_id?: string; my_day_date?: string }) =>
    api.get<Quest[]>(`/vaults/${vaultId}/quests`, { params }).then((r) => r.data),

  get: (questId: string) =>
    api.get<QuestWithDetailsResponse>(`/quests/${questId}`).then((r) => r.data),

  create: (vaultId: string, data: {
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
  }) =>
    api.post<Quest>(`/vaults/${vaultId}/quests`, {
      status: 'todo',
      priority: 'none',
      ...data,
    }).then((r) => r.data),

  update: (questId: string, data: {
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
    ordering_index?: string
    is_pinned?: boolean
    is_starred?: boolean
    rrule?: string | null
    exclude_from_ai?: boolean
  }) =>
    api.patch<Quest>(`/quests/${questId}`, data).then((r) => r.data),

  delete: (questId: string) =>
    api.delete(`/quests/${questId}`),

  proposals: (data: { intent: string; vault_id?: string | null; quest_id?: string | null; text?: string | null }) =>
    api.post<QuestAiProposalResponse>('/quests/ai/proposals', data).then((r) => r.data),
}

// ============================================================
// QUEST SUBTASKS
// ============================================================
export const subtaskApi = {
  create: (questId: string, data: { title: string }) =>
    api.post<QuestSubtask>(`/quests/${questId}/subtasks`, data).then((r) => r.data),

  update: (subtaskId: string, data: { title?: string; is_completed?: boolean; ordering_index?: string }) =>
    api.patch<QuestSubtask>(`/quest-subtasks/${subtaskId}`, data).then((r) => r.data),

  delete: (subtaskId: string) =>
    api.delete(`/quest-subtasks/${subtaskId}`),
}

// ============================================================
// QUEST REMINDERS
// ============================================================
export const questReminderApi = {
  create: (questId: string, data: { remind_at: string; reminder_type: string }) =>
    api.post<QuestReminder>(`/quests/${questId}/reminders`, data).then((r) => r.data),

  update: (reminderId: string, data: { remind_at?: string; reminder_type?: string }) =>
    api.patch<QuestReminder>(`/quest-reminders/${reminderId}`, data).then((r) => r.data),

  delete: (reminderId: string) =>
    api.delete(`/quest-reminders/${reminderId}`),
}

// ============================================================
// QUEST COLLECTIONS
// ============================================================
export const questCollectionApi = {
  list: (vaultId: string) =>
    api.get<QuestCollection[]>(`/vaults/${vaultId}/quest-collections`).then((r) => r.data),

  create: (vaultId: string, data: { name: string; icon_emoji?: string; color?: string }) =>
    api.post<QuestCollection>(`/vaults/${vaultId}/quest-collections`, data).then((r) => r.data),

  update: (collectionId: string, data: { name?: string; icon_emoji?: string; color?: string; ordering_index?: string }) =>
    api.patch<QuestCollection>(`/quest-collections/${collectionId}`, data).then((r) => r.data),

  delete: (collectionId: string) =>
    api.delete(`/quest-collections/${collectionId}`),
}

// ============================================================
// CALENDAR EVENTS
// ============================================================
export const calendarEventApi = {
  list: (vaultId: string, params?: { start?: string; end?: string }) =>
    api.get<CalendarEvent[]>(`/vaults/${vaultId}/calendar-events`, { params }).then((r) => r.data),

  get: (eventId: string) =>
    api.get<CalendarEventWithRemindersResponse>(`/calendar-events/${eventId}`).then((r) => r.data),

  create: (vaultId: string, data: {
    title: string
    start_time: string
    end_time: string
    description?: string | null
    is_all_day?: boolean
    timezone?: string
    location?: string | null
    color?: string | null
    recurrence_rule?: string | null
  }) =>
    api.post<CalendarEvent>(`/vaults/${vaultId}/calendar-events`, data).then((r) => r.data),

  update: (eventId: string, data: {
    title?: string
    description?: string | null
    start_time?: string
    end_time?: string
    is_all_day?: boolean
    timezone?: string
    location?: string | null
    color?: string | null
    recurrence_rule?: string | null
    exclude_from_ai?: boolean
  }) =>
    api.patch<CalendarEvent>(`/calendar-events/${eventId}`, data).then((r) => r.data),

  delete: (eventId: string) =>
    api.delete(`/calendar-events/${eventId}`),
}

// ============================================================
// CALENDAR EVENT REMINDERS
// ============================================================
export const calendarReminderApi = {
  create: (eventId: string, data: { offset_minutes: number; reminder_type: string }) =>
    api.post<CalendarEventReminder>(`/calendar-events/${eventId}/reminders`, data).then((r) => r.data),

  update: (reminderId: string, data: { offset_minutes?: number; reminder_type?: string }) =>
    api.patch<CalendarEventReminder>(`/calendar-event-reminders/${reminderId}`, data).then((r) => r.data),

  delete: (reminderId: string) =>
    api.delete(`/calendar-event-reminders/${reminderId}`),
}

// ============================================================
// TIME BLOCKS
// ============================================================
export const timeBlockApi = {
  list: (vaultId: string, params?: { start?: string; end?: string; date?: string }) => {
    const rangeParams = params?.date
      ? {
          start: `${params.date}T00:00:00.000Z`,
          end: `${params.date}T23:59:59.999Z`,
        }
      : { start: params?.start, end: params?.end }
    return api.get<TimeBlock[]>(`/vaults/${vaultId}/time-blocks`, { params: rangeParams }).then((r) => r.data)
  },

  create: (vaultId: string, data: {
    title: string
    start_time: string
    end_time: string
    color?: string
    quest_id?: string
    page_id?: string
    notes?: string
  }) =>
    api.post<TimeBlock>(`/vaults/${vaultId}/time-blocks`, data).then((r) => r.data),

  update: (blockId: string, data: {
    title?: string
    start_time?: string
    end_time?: string
    color?: string | null
    quest_id?: string | null
    page_id?: string | null
    is_completed?: boolean
    notes?: string | null
  }) =>
    api.patch<TimeBlock>(`/time-blocks/${blockId}`, data).then((r) => r.data),

  delete: (blockId: string) =>
    api.delete(`/time-blocks/${blockId}`),
}

// ============================================================
// TAGS
// ============================================================
export const tagApi = {
  list: (vaultId: string) =>
    api.get<Tag[]>(`/vaults/${vaultId}/tags`).then((r) => r.data),

  create: (vaultId: string, data: { name: string; color?: string; icon_emoji?: string }) =>
    api.post<Tag>(`/vaults/${vaultId}/tags`, data).then((r) => r.data),

  update: (tagId: string, data: { name?: string; color?: string; icon_emoji?: string }) =>
    api.patch<Tag>(`/tags/${tagId}`, data).then((r) => r.data),

  delete: (tagId: string) =>
    api.delete(`/tags/${tagId}`),

  getEntities: (tagId: string) =>
    api.get<EntityTag[]>(`/tags/${tagId}/entities`).then((r) => r.data),

  addEntityTag: (data: { tag_id: string; entity_type: string; entity_id: string }) =>
    api.post<EntityTag>(`/tags/${data.tag_id}/entities`, {
      entity_type: data.entity_type,
      entity_id: data.entity_id,
    }).then((r) => r.data),

  removeEntityTag: (entityTagId: string) =>
    api.delete(`/entity-tags/${entityTagId}`),

  getEntityTags: (entityType: string, entityId: string) =>
    api.get<Tag[]>(`/entities/${entityType}/${entityId}/tags`).then((r) => r.data),
}

// ============================================================
// CAPTURES
// ============================================================
export const captureApi = {
  list: () =>
    api.get<CaptureItem[]>('/captures').then((r) => r.data),

  listInbox: () =>
    api.get<CaptureItem[]>('/captures/inbox').then((r) => r.data),

  create: (data: CreateCapturePayload) =>
    api.post<CaptureItem>('/captures', data).then((r) => r.data),

  update: (captureId: string, data: UpdateCapturePayload) =>
    api.patch<CaptureItem>(`/captures/${captureId}`, data).then((r) => r.data),

  delete: (captureId: string) =>
    api.delete(`/captures/${captureId}`),

  triage: (captureId: string, data: {
    vault_id: string
    target_type: 'page' | 'quest'
    folder_id?: string
    collection_id?: string
  }) =>
    api.post<TriageResponse>(`/captures/${captureId}/triage`, data).then((r) => r.data),
}

// ============================================================
// HABITS
// ============================================================
export const habitApi = {
  list: () =>
    api.get<Habit[]>('/habits').then((r) => r.data),

  get: (habitId: string) =>
    api.get<Habit>(`/habits/${habitId}`).then((r) => r.data),

  create: (data: CreateHabitPayload) =>
    api.post<Habit>('/habits', data).then((r) => r.data),

  update: (habitId: string, data: UpdateHabitPayload) =>
    api.patch<Habit>(`/habits/${habitId}`, data).then((r) => r.data),

  delete: (habitId: string) =>
    api.delete(`/habits/${habitId}`),

  complete: (habitId: string, data?: CompleteHabitPayload) =>
    api.post<Habit>(`/habits/${habitId}/complete`, data ?? {}).then((r) => r.data),

  setReminder: (habitId: string, data: HabitReminderPayload) =>
    api.post<HabitReminderResponse>(`/habits/${habitId}/reminder`, data).then((r) => r.data),

  deleteReminder: (habitId: string) =>
    api.delete(`/habits/${habitId}/reminder`),

  streaks: (habitId: string) =>
    api.get<StreakResponse>(`/habits/${habitId}/streaks`).then((r) => r.data),

  completions: (habitId: string) =>
    api.get<HabitCompletion[]>(`/habits/${habitId}/completions`).then((r) => r.data),
}

// ============================================================
// SYNIX
// ============================================================
export const synixApi = {
  providerStatus: () =>
    api.get<SynixProviderStatus>('/synix/provider-status').then((r) => r.data),

  listConversations: () =>
    api.get<SynixConversation[]>('/conversations').then((r) => r.data),

  createConversation: (title?: string) =>
    api.post<SynixConversation>('/conversations', { title }).then((r) => r.data),

  getMessages: (conversationId: string) =>
    api.get<SynixMessage[]>(`/conversations/${conversationId}/messages`).then((r) => r.data),

  sendMessage: (conversationId: string, data: { vault_id: string; content: string }) =>
    api.post<SynixSendResponse>(`/conversations/${conversationId}/messages`, data).then((r) => r.data),

  runAgent: (conversationId: string, data: { vault_id: string; content: string }) =>
    api.post<SynixAgentResponse>(`/conversations/${conversationId}/agent`, data).then((r) => r.data),
}
