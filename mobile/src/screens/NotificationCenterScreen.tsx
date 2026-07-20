import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigation, type NavigationProp } from '@react-navigation/native'
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type GestureResponderEvent,
} from 'react-native'
import type { RootTabParams } from '../navigation/AppNavigator'
import {
  ACCENT_PRIMARY,
  BG_VOID,
  BORDER_SUBTLE,
  DANGER,
  SURFACE_1,
  SURFACE_ACTIVE,
  SURFACE_LOW,
  TEXT_MUTED,
  TEXT_PRIMARY,
  WHITE,
} from '../constants/colors'
import { useNotificationStore } from '../store/notificationStore'
import type { AppNotification, NotificationPriority } from '../store/notificationStore'

const SOURCE_LABELS: Record<string, string> = {
  quests: 'Quests',
  habits: 'Habits',
  calendar: 'Calendar',
  q_cards: 'Q Card',
  system: 'System',
  synix: 'Synix',
}

const PRIORITY_RANK: Record<NotificationPriority, number> = {
  critical: 1,
  high: 2,
  normal: 3,
  low: 4,
}

const PRIORITY_STYLES: Record<NotificationPriority, { borderColor: string; label: string }> = {
  critical: { borderColor: DANGER, label: 'Critical' },
  high: { borderColor: ACCENT_PRIMARY, label: 'High' },
  normal: { borderColor: TEXT_MUTED, label: 'Normal' },
  low: { borderColor: SURFACE_LOW, label: 'Low' },
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffMin = Math.floor(diffMs / 60000)

  if (diffMin < 1) return 'just now'
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDays = Math.floor(diffHr / 24)
  if (diffDays < 7) return `${diffDays}d ago`
  return date.toLocaleDateString()
}

export default function NotificationCenterScreen() {
  const navigation = useNavigation<NavigationProp<RootTabParams>>()
  const notifications = useNotificationStore((s) => s.notifications)
  const unreadCount = useNotificationStore((s) => s.unreadCount)
  const isLoading = useNotificationStore((s) => s.isLoading)
  const error = useNotificationStore((s) => s.error)
  const fetchNotifications = useNotificationStore((s) => s.fetchNotifications)
  const markAsRead = useNotificationStore((s) => s.markAsRead)
  const markAllAsRead = useNotificationStore((s) => s.markAllAsRead)
  const dismiss = useNotificationStore((s) => s.dismiss)
  const clearDismissible = useNotificationStore((s) => s.clearDismissible)

  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    void fetchNotifications()
  }, [fetchNotifications])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await fetchNotifications()
    } finally {
      setRefreshing(false)
    }
  }, [fetchNotifications])

  const navigateToSource = useCallback(
    (notification: AppNotification) => {
      const entityId = notification.source_entity_id
      const title = notification.payload.title || 'Detail'

      if (notification.payload.entity_type === 'quest') {
        navigation.navigate('QuestsTab', {
          screen: 'QuestDetail',
          params: { questId: entityId, title },
        })
      } else if (notification.payload.entity_type === 'habit') {
        navigation.navigate('QuestsTab', { screen: 'HabitsList' })
      } else if (notification.payload.entity_type === 'calendar_event') {
        navigation.navigate('CalendarTab', {
          screen: 'EventDetail',
          params: { eventId: entityId, title },
        })
      } else if (notification.payload.entity_type === 'q_card') {
        navigation.navigate('CaptureTab', { screen: 'CaptureInbox' })
      } else if (notification.payload.entity_type === 'page') {
        navigation.navigate('PagesTab', {
          screen: 'PageView',
          params: { pageId: entityId, title },
        })
      } else if (notification.payload.entity_type === 'canvas') {
        navigation.navigate('CanvasTab', {
          screen: 'CanvasView',
          params: { canvasId: entityId, title },
        })
      }
    },
    [navigation]
  )

  const handleTap = useCallback(
    async (notification: AppNotification) => {
      if (!notification.is_read) {
        await markAsRead(notification.id)
      }
      if (notification.payload.action === 'open_entity') {
        navigateToSource(notification)
      }
    },
    [markAsRead, navigateToSource]
  )

  const sortedNotifications = useMemo(
    () =>
      notifications
        .filter((notification) => !notification.is_dismissed)
        .sort((a, b) => {
          if (a.priority !== b.priority) {
            return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
          }
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        }),
    [notifications]
  )

  const showAllReadState = unreadCount === 0 && sortedNotifications.length > 0
  const badgeLabel = unreadCount > 99 ? '99+' : String(unreadCount)

  const renderNotification = useCallback(
    ({ item }: { item: AppNotification }) => {
      const priorityStyle = PRIORITY_STYLES[item.priority]
      const handleDismiss = (event: GestureResponderEvent) => {
        event.stopPropagation()
        void dismiss(item.id)
      }

      return (
        <TouchableOpacity
          style={[
            styles.card,
            { borderLeftColor: priorityStyle.borderColor },
            !item.is_read && styles.unreadCard,
          ]}
          onPress={() => void handleTap(item)}
          activeOpacity={0.7}
        >
          <View style={styles.sourceBadge}>
            <Text style={styles.sourceBadgeText}>
              {SOURCE_LABELS[item.source_module] ?? item.source_module}
            </Text>
          </View>
          <View style={styles.cardContent}>
            <View style={styles.cardHeader}>
              <Text
                style={[styles.cardTitle, !item.is_read && styles.unreadTitle]}
                numberOfLines={1}
              >
                {item.payload.title}
              </Text>
              <Text style={styles.timestamp}>{formatTimestamp(item.created_at)}</Text>
            </View>
            <Text style={styles.cardSubtitle} numberOfLines={2}>
              {item.payload.body}
            </Text>
            <View style={styles.cardFooter}>
              <View style={[styles.priorityBadge, { backgroundColor: priorityStyle.borderColor }]}>
                <Text style={styles.priorityText}>{priorityStyle.label}</Text>
              </View>
              <TouchableOpacity
                style={styles.dismissButton}
                onPress={handleDismiss}
              >
                <Text style={styles.dismissButtonText}>Dismiss</Text>
              </TouchableOpacity>
              {!item.is_read && <View style={styles.unreadDot} />}
            </View>
          </View>
        </TouchableOpacity>
      )
    },
    [dismiss, handleTap]
  )

  const keyExtractor = useCallback((item: AppNotification) => item.id, [])

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <Text style={styles.headerTitle}>Notifications</Text>
          {unreadCount > 0 && (
            <View style={styles.unreadBadgeHeader}>
              <Text style={styles.unreadBadgeText}>{badgeLabel}</Text>
            </View>
          )}
        </View>
        {showAllReadState ? <Text style={styles.allReadText}>All caught up</Text> : null}
        {error ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity
              style={styles.retryButton}
              onPress={() => void fetchNotifications()}
            >
              <Text style={styles.retryButtonText}>Retry</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        <View style={styles.headerActions}>
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => void markAllAsRead()}
            disabled={unreadCount === 0}
          >
            <Text style={styles.headerBtnText}>Mark all read</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.headerBtn}
            onPress={() => void clearDismissible()}
            disabled={sortedNotifications.length === 0}
          >
            <Text style={styles.headerBtnText}>Clear all</Text>
          </TouchableOpacity>
        </View>
      </View>

      {isLoading && notifications.length === 0 ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={ACCENT_PRIMARY} />
          <Text style={styles.loadingText}>Loading notifications...</Text>
        </View>
      ) : (
        <FlatList
          data={sortedNotifications}
          keyExtractor={keyExtractor}
          renderItem={renderNotification}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={ACCENT_PRIMARY}
            />
          }
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyTitle}>No notifications</Text>
              <Text style={styles.emptySubtitle}>{"You're all caught up!"}</Text>
            </View>
          }
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG_VOID },
  header: {
    padding: 16,
    paddingTop: 56,
    borderBottomWidth: 1,
    borderBottomColor: BORDER_SUBTLE,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerTitle: { fontSize: 20, fontWeight: '700', color: TEXT_PRIMARY },
  unreadBadgeHeader: {
    backgroundColor: DANGER,
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 6,
  },
  unreadBadgeText: { color: WHITE, fontSize: 11, fontWeight: '700' },
  allReadText: {
    color: ACCENT_PRIMARY,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  errorBanner: {
    borderColor: DANGER,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginTop: 4,
    gap: 8,
  },
  errorText: {
    color: DANGER,
    fontSize: 12,
  },
  retryButton: {
    alignSelf: 'flex-start',
    borderColor: BORDER_SUBTLE,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  retryButtonText: {
    color: TEXT_PRIMARY,
    fontSize: 12,
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 16,
    marginTop: 8,
  },
  headerBtn: { paddingVertical: 4 },
  headerBtnText: {
    color: ACCENT_PRIMARY,
    fontSize: 13,
    fontWeight: '600',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  loadingText: { color: TEXT_MUTED, fontSize: 14 },
  listContent: { padding: 16, paddingBottom: 40 },
  card: {
    flexDirection: 'row',
    backgroundColor: SURFACE_1,
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
    gap: 10,
    borderLeftWidth: 4,
  },
  unreadCard: { backgroundColor: SURFACE_ACTIVE },
  sourceBadge: {
    minWidth: 68,
    alignSelf: 'flex-start',
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
    backgroundColor: BORDER_SUBTLE,
  },
  sourceBadgeText: {
    color: TEXT_MUTED,
    fontSize: 10,
    fontWeight: '700',
    textAlign: 'center',
  },
  cardContent: { flex: 1 },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  cardTitle: { color: TEXT_PRIMARY, fontSize: 14, fontWeight: '500', flex: 1 },
  unreadTitle: { fontWeight: '700' },
  timestamp: { color: TEXT_MUTED, fontSize: 11, fontFamily: 'monospace' },
  cardSubtitle: { color: TEXT_MUTED, fontSize: 13, marginTop: 2 },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  priorityBadge: {
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  priorityText: { color: WHITE, fontSize: 10, fontWeight: '700' },
  dismissButton: {
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  dismissButtonText: {
    color: TEXT_MUTED,
    fontSize: 11,
    fontWeight: '600',
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: ACCENT_PRIMARY,
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 80,
    gap: 8,
  },
  emptyTitle: { color: TEXT_PRIMARY, fontSize: 18, fontWeight: '600' },
  emptySubtitle: { color: TEXT_MUTED, fontSize: 14, textAlign: 'center' },
})
