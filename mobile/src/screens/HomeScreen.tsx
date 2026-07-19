import React, { useCallback, useEffect, useState } from 'react'
import { View, Text, FlatList, RefreshControl, StyleSheet, TouchableOpacity } from 'react-native'
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import MobileCommandPalette from '../components/MobileCommandPalette'
import type { SearchResult } from '../api/search'
import type { HomeStackParams, RootTabParams } from '../navigation/AppNavigator'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useCalendarStore } from '../store/calendarStore'
import { useQuestStore } from '../store/questStore'
import { format } from 'date-fns'

type HomeScreenProps = NativeStackScreenProps<HomeStackParams, 'Home'>

export default function HomeScreen({ navigation }: HomeScreenProps) {
  const vaults = useWorkspaceStore((s) => s.vaults)
  const activeVaultId = useWorkspaceStore((s) => s.activeVaultId)
  const pages = useWorkspaceStore((s) => s.pages)
  const loadVaults = useWorkspaceStore((s) => s.loadVaults)
  const loadPages = useWorkspaceStore((s) => s.loadPages)

  const events = useCalendarStore((s) => s.events)
  const loadEvents = useCalendarStore((s) => s.loadEvents)

  const quests = useQuestStore((s) => s.quests)
  const loadQuests = useQuestStore((s) => s.loadQuests)

  const [refreshing, setRefreshing] = useState(false)
  const [isSearchOpen, setIsSearchOpen] = useState(false)

  const loadAll = useCallback(async () => {
    await loadVaults()
    const vaultId = activeVaultId ?? vaults[0]?.id
    if (!vaultId) return
    const today = new Date().toISOString().slice(0, 10)
    await Promise.all([
      loadPages(vaultId),
      loadEvents(vaultId, `${today}T00:00:00Z`, `${today}T23:59:59Z`),
      loadQuests(vaultId, { status: 'in_progress' }),
    ])
  }, [activeVaultId, vaults, loadVaults, loadPages, loadEvents, loadQuests])

  useEffect(() => { void loadAll() }, [loadAll])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    await loadAll()
    setRefreshing(false)
  }, [loadAll])

  const todayStr = format(new Date(), 'EEEE, MMMM d')

  const openSearchResult = useCallback((result: SearchResult) => {
    const rootNavigation = navigation.getParent<BottomTabNavigationProp<RootTabParams>>()
    if (!rootNavigation) return

    if (result.entity_type === 'page') {
      rootNavigation.navigate('PagesTab', {
        screen: 'PageView',
        params: { pageId: result.entity_id, title: result.title },
      })
      setIsSearchOpen(false)
      return
    }

    if (result.entity_type === 'block' && result.parent?.entity_type === 'page') {
      rootNavigation.navigate('PagesTab', {
        screen: 'PageView',
        params: { pageId: result.parent.entity_id, title: result.parent.title },
      })
      setIsSearchOpen(false)
      return
    }

    if (result.entity_type === 'quest') {
      rootNavigation.navigate('QuestsTab', {
        screen: 'QuestDetail',
        params: { questId: result.entity_id, title: result.title },
      })
      setIsSearchOpen(false)
      return
    }

    if (result.entity_type === 'calendar_event') {
      rootNavigation.navigate('CalendarTab', {
        screen: 'EventDetail',
        params: { eventId: result.entity_id, title: result.title },
      })
      setIsSearchOpen(false)
      return
    }

    if (result.entity_type === 'q_card') {
      rootNavigation.navigate('CaptureTab', { screen: 'CaptureInbox' })
      setIsSearchOpen(false)
    }
  }, [navigation])

  if (isSearchOpen) {
    return (
      <MobileCommandPalette
        vaultId={activeVaultId ?? vaults[0]?.id ?? null}
        onOpenResult={openSearchResult}
        onClose={() => setIsSearchOpen(false)}
      />
    )
  }

  // Build a combined list of sections for a simple FlatList
  type SectionItem =
    | { type: 'header'; title: string }
    | { type: 'event'; id: string; title: string; start_time: string }
    | { type: 'quest'; id: string; title: string; status: string }
    | { type: 'page'; id: string; title: string; updated_at: string; icon_emoji?: string | null }
    | { type: 'empty'; message: string }

  const items: SectionItem[] = []

  // Today's events
  items.push({ type: 'header', title: `📅 ${todayStr}` })
  if (events.length === 0) {
    items.push({ type: 'empty', message: 'No events today' })
  } else {
    for (const e of events.slice(0, 5)) {
      items.push({ type: 'event', id: e.id, title: e.title, start_time: e.start_time })
    }
  }

  // Active quests
  items.push({ type: 'header', title: '📋 In Progress' })
  if (quests.length === 0) {
    items.push({ type: 'empty', message: 'No active quests' })
  } else {
    for (const q of quests.slice(0, 5)) {
      items.push({ type: 'quest', id: q.id, title: q.title, status: q.status })
    }
  }

  // Recent pages
  items.push({ type: 'header', title: '📄 Recent Pages' })
  const recentPages = [...pages]
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 5)
  if (recentPages.length === 0) {
    items.push({ type: 'empty', message: 'No pages yet' })
  } else {
    for (const p of recentPages) {
      items.push({ type: 'page', id: p.id, title: p.title, updated_at: p.updated_at, icon_emoji: p.icon_emoji })
    }
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={items}
        keyExtractor={(item, i) => ('id' in item ? item.id : `${item.type}-${i}`)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#6f7cf7" />}
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        ListHeaderComponent={
          <TouchableOpacity style={styles.searchButton} onPress={() => setIsSearchOpen(true)}>
            <Text style={styles.searchButtonLabel}>Search vault</Text>
            <Text style={styles.searchButtonHint}>Pages, blocks, quests, Q Cards, calendar</Text>
          </TouchableOpacity>
        }
        renderItem={({ item }) => {
          if (item.type === 'header') {
            return <Text style={styles.sectionHeader}>{item.title}</Text>
          }
          if (item.type === 'empty') {
            return <Text style={styles.emptyText}>{item.message}</Text>
          }
          if (item.type === 'event') {
            const time = new Date(item.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            return (
              <View style={styles.card}>
                <Text style={styles.cardTime}>{time}</Text>
                <Text style={styles.cardTitle}>{item.title}</Text>
              </View>
            )
          }
          if (item.type === 'quest') {
            return (
              <View style={styles.card}>
                <Text style={styles.cardBadge}>●</Text>
                <Text style={styles.cardTitle}>{item.title}</Text>
              </View>
            )
          }
          if (item.type === 'page') {
            return (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>{item.icon_emoji ?? '📝'} {item.title}</Text>
              </View>
            )
          }
          return null
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  searchButton: {
    backgroundColor: '#1a1c23',
    borderColor: '#2b2f3a',
    borderWidth: 1,
    borderRadius: 8,
    padding: 14,
    marginBottom: 8,
  },
  searchButtonLabel: { color: '#e8eaed', fontSize: 16, fontWeight: '700' },
  searchButtonHint: { color: '#8b8f96', fontSize: 13, marginTop: 4 },
  sectionHeader: { fontSize: 16, fontWeight: '700', color: '#e8eaed', marginTop: 20, marginBottom: 8 },
  emptyText: { color: '#8b8f96', fontSize: 14, paddingVertical: 8 },
  card: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#1a1c23', borderRadius: 8, padding: 12, marginBottom: 6, gap: 10 },
  cardTitle: { color: '#e8eaed', fontSize: 15, flex: 1 },
  cardTime: { color: '#6f7cf7', fontSize: 13, fontWeight: '600', width: 55 },
  cardBadge: { color: '#6f7cf7', fontSize: 10 },
})
