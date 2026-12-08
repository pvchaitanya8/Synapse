export interface Vault {
  id: string
  user_id: string
  name: string
  vault_type: 'cloud' | 'local'
  icon_emoji: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Folder {
  id: string
  vault_id: string
  parent_folder_id: string | null
  name: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Page {
  id: string
  vault_id: string
  folder_id: string | null
  title: string
  icon_emoji: string | null
  cover_image_url: string | null
  emoji?: string | null
  banner_url?: string | null
  exclude_from_ai: boolean
  is_pinned: boolean
  word_count: number
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Canvas {
  id: string
  vault_id: string
  folder_id: string | null
  title: string
  icon_emoji: string | null
  exclude_from_ai: boolean
  viewport_state: string | null  // JSON: {x, y, zoom}
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Block {
  id: string
  page_id: string
  block_type: string
  content: string
  content_hash: string
  ordering_index: string
  properties: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface CanvasNode {
  id: string
  canvas_id: string
  node_type: string
  content: string
  content_hash: string
  position_x: number
  position_y: number
  width: number
  height: number
  color: string | null
  properties: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface CanvasEdge {
  id: string
  canvas_id: string
  source_node_id: string
  target_node_id: string
  label: string | null
  edge_style: string
  color: string | null
  properties: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface QuestCollection {
  id: string
  vault_id: string
  name: string
  icon_emoji: string | null
  color: string | null
  ordering_index: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Quest {
  id: string
  vault_id: string
  collection_id: string | null
  title: string
  description: string | null
  status: 'backlog' | 'todo' | 'in_progress' | 'done'
  priority: 'none' | 'low' | 'medium' | 'high' | 'urgent'
  start_date: string | null
  due_date: string | null
  category: string | null
  icon_emoji: string | null
  my_day_date: string | null
  estimate_minutes: number | null
  energy_level: 'low' | 'medium' | 'high' | null
  completed_at: string | null
  ordering_index: string
  is_pinned: boolean
  is_starred: boolean
  rrule: string | null
  exclude_from_ai: boolean
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface QuestCollectionDeletion {
  collection: QuestCollection
  quests: Quest[]
}

export interface QuestSubtask {
  id: string
  quest_id: string
  title: string
  is_completed: boolean
  ordering_index: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface QuestReminder {
  id: string
  quest_id: string
  remind_at: string
  reminder_type: 'notification' | 'email'
  is_triggered: boolean
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Habit {
  history_version?: 1 | 2
  id: string
  user_id: string
  vault_id: string | null
  name: string
  icon_emoji: string | null
  target_frequency: 'daily' | 'weekly' | 'monthly' | 'custom'
  target_count: number
  recurrence_rule: string | null
  timezone: string
  current_streak: number
  longest_streak: number
  total_completions: number
  color: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface HabitCompletion {
  id: string
  habit_id: string
  user_id: string
  completed_date: string
  completed_at: string
  timezone: string
  period_key: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface CalendarEvent {
  id: string
  vault_id: string
  title: string
  description: string | null
  start_time: string     // ISO 8601
  end_time: string       // ISO 8601
  is_all_day: boolean
  timezone: string
  location: string | null
  color: string | null
  recurrence_rule: string | null
  source: 'manual' | 'google' | 'import'
  external_id: string | null
  exclude_from_ai: boolean
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface CalendarEventReminder {
  id: string
  event_id: string
  remind_at: string
  offset_minutes: number
  reminder_type: 'notification' | 'email'
  is_triggered: boolean
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface TimeBlock {
  id: string
  vault_id: string
  title: string
  start_time: string
  end_time: string
  color: string | null
  quest_id: string | null
  page_id: string | null
  is_completed: boolean
  notes: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface Tag {
  id: string
  vault_id: string
  name: string
  color: string | null
  icon_emoji: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface EntityTag {
  id: string
  tag_id: string
  entity_type: 'page' | 'canvas' | 'quest' | 'calendar_event' | 'q_card'
  entity_id: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface KnowledgeGraphEdge {
  id: string
  vault_id: string
  source_entity_type: 'page' | 'canvas' | 'quest' | 'calendar_event' | 'q_card'
  source_entity_id: string
  target_entity_type: 'page' | 'canvas' | 'quest' | 'calendar_event' | 'q_card'
  target_entity_id: string
  edge_type: 'related_to' | 'references' | 'blocks' | 'continuation_of' | 'semantic_similarity'
  notes: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface PageVersion {
  id: string
  page_id: string
  version_number: number
  title: string
  content_snapshot: string
  word_count: number
  created_by: 'user' | 'auto'
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}

export interface CaptureItem {
  category_id?: string | null
  archived_at?: string | null
  id: string
  user_id: string
  vault_id: string | null
  title: string
  body: string
  source: 'manual' | 'hotkey' | 'notification'
  is_triaged: boolean
  triaged_to_type: 'page' | 'quest' | null
  triaged_to_id: string | null
  kind?: 'text' | 'checklist' | 'image' | 'drawing' | 'voice'
  color?: string           // color key: 'default' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink'
  is_pinned?: boolean
  reminder_at?: string | null
  image_url?: string | null
  drawing_svg?: string | null
  audio_url?: string | null
  audio_transcription?: string | null
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
}
