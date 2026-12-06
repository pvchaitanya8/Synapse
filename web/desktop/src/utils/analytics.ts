import { useAnalyticsStore } from '../store/analyticsStore'

export type EventType =
  | 'page_created'
  | 'canvas_node_added'
  | 'quest_completed'
  | 'habit_checked_in'
  | 'synix_query_sent'
  | 'voice_mode_started'
  | 'capture_created'
  | 'export_completed'
  | 'help_viewed'
  | 'mcp_server_started'
  | 'theme_changed'

export function track(event: EventType, properties?: Record<string, unknown>): void {
  const store = useAnalyticsStore.getState()
  if (!store.isOptedIn) return
  store.enqueue(event, properties)
}
