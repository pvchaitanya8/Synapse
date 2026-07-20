import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useQuestStore } from '../store/questStore'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { QuestsStackParams } from '../navigation/AppNavigator'
import type { Quest } from '../types/workspace'

type Props = NativeStackScreenProps<QuestsStackParams, 'QuestsList'>
type QuestFilter = 'all' | 'my_day' | 'active' | 'completed' | 'planned' | 'important'
type QuestRow = { type: 'header'; id: string; status: Quest['status']; label: string } | ({ type: 'quest' } & Quest)

const STATUS_ORDER: Quest['status'][] = ['in_progress', 'todo', 'backlog', 'done']

const STATUS_LABELS: Record<Quest['status'], string> = {
  backlog: 'Backlog',
  todo: 'To Do',
  in_progress: 'In Progress',
  done: 'Done',
}

const PRIORITY_COLORS: Record<Quest['priority'], string> = {
  urgent: '#ff4444',
  high: '#ff8800',
  medium: '#ffcc00',
  low: '#44aa44',
  none: '#8b8f96',
}

const FILTER_LABELS: Record<QuestFilter, string> = {
  all: 'All',
  my_day: 'My Day',
  active: 'Active',
  completed: 'Completed',
  planned: 'Planned',
  important: 'Important',
}

function todayDateInput(): string {
  const now = new Date()
  const month = `${now.getMonth() + 1}`.padStart(2, '0')
  const day = `${now.getDate()}`.padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export default function QuestsScreen({ navigation }: Props) {
  const activeVaultId = useWorkspaceStore((s) => s.activeVaultId)
  const quests = useQuestStore((s) => s.quests)
  const myDayIds = useQuestStore((s) => s.myDayIds)
  const isLoading = useQuestStore((s) => s.isLoading)
  const loadQuests = useQuestStore((s) => s.loadQuests)
  const createQuest = useQuestStore((s) => s.createQuest)
  const completeQuest = useQuestStore((s) => s.completeQuest)
  const toggleQuestStar = useQuestStore((s) => s.toggleQuestStar)
  const setQuestMyDay = useQuestStore((s) => s.setQuestMyDay)
  const [refreshing, setRefreshing] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [activeFilter, setActiveFilter] = useState<QuestFilter>('all')

  useEffect(() => {
    if (activeVaultId) void loadQuests(activeVaultId)
  }, [activeVaultId, loadQuests])

  const onRefresh = useCallback(async () => {
    if (!activeVaultId) return
    setRefreshing(true)
    try {
      await loadQuests(activeVaultId)
    } finally {
      setRefreshing(false)
    }
  }, [activeVaultId, loadQuests])

  const visibleRows = useMemo<QuestRow[]>(() => {
    const liveQuests = quests.filter((q) => !q.is_deleted)
    const filtered = liveQuests.filter((quest) => {
      if (activeFilter === 'my_day') return myDayIds.includes(quest.id)
      if (activeFilter === 'active') return quest.status !== 'done'
      if (activeFilter === 'completed') return quest.status === 'done'
      if (activeFilter === 'planned') return Boolean(quest.due_date) && quest.status !== 'done'
      if (activeFilter === 'important') return quest.is_starred
      return true
    })

    return STATUS_ORDER.flatMap((status) => {
      const statusQuests = filtered.filter((q) => q.status === status)
      if (statusQuests.length === 0) return []
      return [
        { type: 'header', id: `h-${status}`, status, label: STATUS_LABELS[status] } satisfies QuestRow,
        ...statusQuests.map((q) => ({ type: 'quest' as const, ...q })),
      ]
    })
  }, [activeFilter, myDayIds, quests])

  const handleCreate = async () => {
    if (!activeVaultId || !newTitle.trim()) return
    try {
      const quest = await createQuest(activeVaultId, {
        title: newTitle.trim(),
        my_day_date: activeFilter === 'my_day' ? todayDateInput() : null,
        is_starred: activeFilter === 'important',
        rrule: null,
      })
      if (activeFilter === 'my_day' && !quest.my_day_date) await setQuestMyDay(quest.id, true)
      setNewTitle('')
      setShowCreate(false)
    } catch (error) {
      Alert.alert('Create failed', String(error))
    }
  }

  const handleComplete = async (quest: Quest) => {
    try {
      await completeQuest(quest.id, quest.status !== 'done')
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const handleStar = async (questId: string) => {
    try {
      await toggleQuestStar(questId)
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const handleMyDay = async (questId: string, isAssigned: boolean) => {
    try {
      await setQuestMyDay(questId, !isAssigned)
    } catch (error) {
      Alert.alert('Update failed', String(error))
    }
  }

  const emptyText = activeFilter === 'my_day'
    ? 'No quests in My Day.'
    : activeFilter === 'important'
      ? 'No important quests yet.'
      : activeFilter === 'completed'
        ? 'No completed quests yet.'
        : activeFilter === 'planned'
          ? 'No planned quests yet.'
      : 'No quests yet.'

  return (
    <View style={styles.container}>
      <View style={styles.filterRow}>
        {(['all', 'my_day', 'active', 'completed', 'planned', 'important'] as const).map((filter) => (
          <TouchableOpacity
            key={filter}
            style={[styles.filterChip, activeFilter === filter && styles.filterChipActive]}
            onPress={() => setActiveFilter(filter)}
          >
            <Text style={[styles.filterText, activeFilter === filter && styles.filterTextActive]}>
              {FILTER_LABELS[filter]}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {showCreate && (
        <View style={styles.createBar}>
          <TextInput
            style={styles.input}
            placeholder="Quest title..."
            placeholderTextColor="#8b8f96"
            value={newTitle}
            onChangeText={setNewTitle}
            onSubmitEditing={() => void handleCreate()}
            autoFocus
          />
          <TouchableOpacity style={styles.createBtn} onPress={() => void handleCreate()}>
            <Text style={styles.createBtnText}>Add</Text>
          </TouchableOpacity>
        </View>
      )}

      {isLoading && !refreshing && quests.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color="#6f7cf7" />
        </View>
      ) : (
        <FlatList
          data={visibleRows}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#6f7cf7" />}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={<Text style={styles.empty}>{emptyText}</Text>}
          renderItem={({ item }) => {
            if (item.type === 'header') {
              return <Text style={styles.sectionHeader}>{item.label}</Text>
            }

            const isMyDay = myDayIds.includes(item.id)

            return (
              <TouchableOpacity
                style={styles.card}
                onPress={() => navigation.navigate('QuestDetail', { questId: item.id, title: item.title })}
              >
                <TouchableOpacity
                  style={styles.checkboxButton}
                  onPress={(event) => {
                    event.stopPropagation()
                    void handleComplete(item)
                  }}
                >
                  <Text style={styles.checkbox}>{item.status === 'done' ? '[x]' : '[ ]'}</Text>
                </TouchableOpacity>

                <View style={styles.questIcon}>
                  <Text style={styles.questIconText}>{item.icon_emoji?.trim() || 'Q'}</Text>
                </View>

                <View style={styles.questBody}>
                  <Text style={[styles.questTitle, item.status === 'done' && styles.doneTitle]} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <View style={styles.metaRow}>
                    {item.due_date && <Text style={styles.metaText}>Due {new Date(item.due_date).toLocaleDateString()}</Text>}
                    {item.category && <Text style={styles.metaText}>{item.category}</Text>}
                    {item.energy_level && <Text style={styles.metaText}>{item.energy_level} energy</Text>}
                    {item.estimate_minutes !== null && <Text style={styles.metaText}>{item.estimate_minutes}m</Text>}
                    {item.rrule && <Text style={styles.metaText}>Repeats</Text>}
                  </View>
                  <View style={styles.actionRow}>
                    <TouchableOpacity
                      style={[styles.smallAction, item.is_starred && styles.smallActionActive]}
                      onPress={(event) => {
                        event.stopPropagation()
                        void handleStar(item.id)
                      }}
                    >
                      <Text style={[styles.smallActionText, item.is_starred && styles.smallActionTextActive]}>
                        {item.is_starred ? 'Starred' : 'Star'}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.smallAction, isMyDay && styles.smallActionActive]}
                      onPress={(event) => {
                        event.stopPropagation()
                        void handleMyDay(item.id, isMyDay)
                      }}
                    >
                      <Text style={[styles.smallActionText, isMyDay && styles.smallActionTextActive]}>
                        {isMyDay ? 'My Day' : 'Add My Day'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <View style={[styles.priorityDot, { backgroundColor: PRIORITY_COLORS[item.priority] }]} />
              </TouchableOpacity>
            )
          }}
        />
      )}

      <TouchableOpacity style={styles.fab} onPress={() => setShowCreate(true)}>
        <Text style={styles.fabText}>+</Text>
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 10,
    backgroundColor: '#0d0f12',
  },
  filterChip: {
    borderWidth: 1,
    borderColor: '#2a2d36',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: '#1a1c23',
  },
  filterChipActive: { backgroundColor: '#6f7cf7', borderColor: '#6f7cf7' },
  filterText: { color: '#8b8f96', fontSize: 13, fontWeight: '600' },
  filterTextActive: { color: '#fff' },
  createBar: { flexDirection: 'row', padding: 12, gap: 8, backgroundColor: '#1a1c23', borderBottomWidth: 1, borderBottomColor: '#1e2028' },
  input: { flex: 1, backgroundColor: '#0d0f12', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8, color: '#e8eaed', fontSize: 15, borderWidth: 1, borderColor: '#2a2d36' },
  createBtn: { backgroundColor: '#6f7cf7', borderRadius: 6, paddingHorizontal: 16, justifyContent: 'center' },
  createBtnText: { color: '#fff', fontWeight: '600', fontSize: 14 },
  listContent: { paddingHorizontal: 16, paddingBottom: 92 },
  sectionHeader: { fontSize: 15, fontWeight: '700', color: '#e8eaed', marginTop: 16, marginBottom: 6 },
  card: { flexDirection: 'row', alignItems: 'flex-start', backgroundColor: '#1a1c23', borderRadius: 8, padding: 12, marginBottom: 8, gap: 10 },
  checkboxButton: { paddingTop: 2 },
  checkbox: { fontSize: 15, color: '#6f7cf7', fontWeight: '700' },
  questIcon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0d0f12', borderWidth: 1, borderColor: '#2a2d36' },
  questIconText: { color: '#6f7cf7', fontSize: 12, fontWeight: '800' },
  questBody: { flex: 1, gap: 6 },
  questTitle: { color: '#e8eaed', fontSize: 15, fontWeight: '600', lineHeight: 20 },
  doneTitle: { textDecorationLine: 'line-through', color: '#8b8f96' },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metaText: { color: '#8b8f96', fontSize: 12 },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  smallAction: { borderWidth: 1, borderColor: '#2a2d36', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  smallActionActive: { borderColor: '#6f7cf7', backgroundColor: '#252a58' },
  smallActionText: { color: '#8b8f96', fontSize: 12, fontWeight: '600' },
  smallActionTextActive: { color: '#e8eaed' },
  priorityDot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
  empty: { color: '#8b8f96', fontSize: 14, textAlign: 'center', marginTop: 40 },
  fab: { position: 'absolute', right: 20, bottom: 20, width: 52, height: 52, borderRadius: 26, backgroundColor: '#6f7cf7', justifyContent: 'center', alignItems: 'center', elevation: 4 },
  fabText: { color: '#fff', fontSize: 26, fontWeight: '300' },
})
