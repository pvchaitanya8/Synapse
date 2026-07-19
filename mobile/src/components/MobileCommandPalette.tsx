import React, { useEffect, useMemo } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import type { SearchEntityType, SearchResult, SearchSourceModule } from '../api/search'
import { BRAND_ACCENT_BLUE, BRAND_DEEP_NAVY } from '../constants/colors'
import { useSearchStore } from '../store/searchStore'
import { useTagStore } from '../store/tagStore'

const ENTITY_FILTERS: { value: SearchEntityType; label: string }[] = [
  { value: 'page', label: 'Pages' },
  { value: 'block', label: 'Blocks' },
  { value: 'quest', label: 'Quests' },
  { value: 'q_card', label: 'Q Cards' },
  { value: 'calendar_event', label: 'Calendar' },
]

const STATUS_FILTERS = [
  { value: 'todo', label: 'Todo' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Done' },
]

const SOURCE_ORDER: SearchSourceModule[] = ['pages', 'quests', 'q_cards', 'calendar']
const SOURCE_LABELS: Record<SearchSourceModule, string> = {
  pages: 'Pages',
  quests: 'Quests',
  q_cards: 'Q Cards',
  calendar: 'Calendar',
}

type SearchSection = {
  title: string
  data: SearchResult[]
}

type DatePreset = 'today' | 'next_7_days'

type MobileCommandPaletteProps = {
  vaultId: string | null
  onOpenResult: (result: SearchResult) => void
  onClose?: () => void
}

function datePresetRange(preset: DatePreset): { start: string; end: string } {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  if (preset === 'today') {
    end.setHours(23, 59, 59, 999)
  } else {
    end.setDate(end.getDate() + 7)
    end.setHours(23, 59, 59, 999)
  }
  return { start: start.toISOString(), end: end.toISOString() }
}

function resultTypeLabel(result: SearchResult): string {
  if (result.entity_type === 'block') return result.parent?.title ? `Block in ${result.parent.title}` : 'Block'
  return ENTITY_FILTERS.find((item) => item.value === result.entity_type)?.label ?? result.entity_type
}

function resultMeta(result: SearchResult): string {
  const parts = [resultTypeLabel(result)]
  if (result.metadata.status) parts.push(result.metadata.status.replaceAll('_', ' '))
  if (result.metadata.tags?.length) parts.push(result.metadata.tags.slice(0, 3).join(', '))
  return parts.join(' / ')
}

export default function MobileCommandPalette({ vaultId, onOpenResult, onClose }: MobileCommandPaletteProps) {
  const query = useSearchStore((state) => state.query)
  const filters = useSearchStore((state) => state.filters)
  const results = useSearchStore((state) => state.results)
  const total = useSearchStore((state) => state.total)
  const isLoading = useSearchStore((state) => state.isLoading)
  const error = useSearchStore((state) => state.error)
  const setQuery = useSearchStore((state) => state.setQuery)
  const toggleEntityType = useSearchStore((state) => state.toggleEntityType)
  const setTagId = useSearchStore((state) => state.setTagId)
  const setStatus = useSearchStore((state) => state.setStatus)
  const setDateRange = useSearchStore((state) => state.setDateRange)
  const clearFilters = useSearchStore((state) => state.clearFilters)
  const clearResults = useSearchStore((state) => state.clearResults)
  const runSearch = useSearchStore((state) => state.runSearch)

  const tags = useTagStore((state) => state.tags)
  const loadTags = useTagStore((state) => state.loadTags)

  useEffect(() => {
    if (!vaultId) {
      clearResults()
      return
    }
    void loadTags(vaultId).catch(() => undefined)
  }, [clearResults, loadTags, vaultId])

  useEffect(() => {
    if (!vaultId) return
    const timeout = setTimeout(() => {
      void runSearch(vaultId)
    }, 250)
    return () => clearTimeout(timeout)
  }, [filters, query, runSearch, vaultId])

  const sections = useMemo<SearchSection[]>(() => {
    return SOURCE_ORDER.map((source) => ({
      title: SOURCE_LABELS[source],
      data: results.filter((result) => result.source_module === source),
    })).filter((section) => section.data.length > 0)
  }, [results])

  const activeDatePreset = useMemo<DatePreset | null>(() => {
    if (!filters.start || !filters.end) return null
    const today = datePresetRange('today')
    if (filters.start === today.start && filters.end === today.end) return 'today'
    const nextSeven = datePresetRange('next_7_days')
    if (filters.start === nextSeven.start && filters.end === nextSeven.end) return 'next_7_days'
    return null
  }, [filters.end, filters.start])

  const applyDatePreset = (preset: DatePreset) => {
    if (activeDatePreset === preset) {
      setDateRange(null, null)
      return
    }
    const range = datePresetRange(preset)
    setDateRange(range.start, range.end)
  }

  return (
    <View style={styles.container}>
      {onClose ? (
        <View style={styles.headerRow}>
          <Text style={styles.headerTitle}>Search</Text>
          <Pressable onPress={onClose} style={styles.closeButton}>
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.searchRow}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search pages, quests, cards, calendar"
          placeholderTextColor={COLORS.muted}
          autoCorrect={false}
          clearButtonMode="while-editing"
          style={styles.searchInput}
        />
        {isLoading ? <ActivityIndicator color={BRAND_ACCENT_BLUE} /> : null}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {ENTITY_FILTERS.map((filter) => {
          const active = filters.entityTypes.includes(filter.value)
          return (
            <Pressable
              key={filter.value}
              onPress={() => toggleEntityType(filter.value)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{filter.label}</Text>
            </Pressable>
          )
        })}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {STATUS_FILTERS.map((filter) => {
          const active = filters.status === filter.value
          return (
            <Pressable
              key={filter.value}
              onPress={() => setStatus(active ? null : filter.value)}
              style={[styles.chip, active && styles.chipActive]}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{filter.label}</Text>
            </Pressable>
          )
        })}
        <Pressable
          onPress={() => applyDatePreset('today')}
          style={[styles.chip, activeDatePreset === 'today' && styles.chipActive]}
        >
          <Text style={[styles.chipText, activeDatePreset === 'today' && styles.chipTextActive]}>Today</Text>
        </Pressable>
        <Pressable
          onPress={() => applyDatePreset('next_7_days')}
          style={[styles.chip, activeDatePreset === 'next_7_days' && styles.chipActive]}
        >
          <Text style={[styles.chipText, activeDatePreset === 'next_7_days' && styles.chipTextActive]}>Next 7 Days</Text>
        </Pressable>
      </ScrollView>

      <FlatList
        horizontal
        data={tags}
        keyExtractor={(tag) => tag.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}
        ListHeaderComponent={
          <Pressable onPress={() => setTagId(null)} style={[styles.chip, filters.tagId === null && styles.chipActive]}>
            <Text style={[styles.chipText, filters.tagId === null && styles.chipTextActive]}>All Tags</Text>
          </Pressable>
        }
        renderItem={({ item }) => {
          const active = filters.tagId === item.id
          return (
            <Pressable onPress={() => setTagId(active ? null : item.id)} style={[styles.chip, active && styles.chipActive]}>
              <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.name}</Text>
            </Pressable>
          )
        }}
      />

      <View style={styles.summaryRow}>
        <Text style={styles.summaryText}>{total > 0 ? `${total} results` : 'No matching results'}</Text>
        <Pressable
          onPress={() => {
            clearFilters()
            setQuery('')
          }}
        >
          <Text style={styles.clearText}>Clear</Text>
        </Pressable>
      </View>

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      <SectionList
        sections={sections}
        keyExtractor={(item) => `${item.entity_type}-${item.entity_id}`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.resultsContent}
        renderSectionHeader={({ section }) => <Text style={styles.sectionHeader}>{section.title}</Text>}
        renderItem={({ item }) => (
          <Pressable style={styles.resultCard} onPress={() => onOpenResult(item)}>
            <View style={styles.resultHeader}>
              <Text numberOfLines={1} style={styles.resultTitle}>{item.title}</Text>
              <Text style={styles.resultScore}>{Math.round(item.score)}</Text>
            </View>
            <Text numberOfLines={1} style={styles.resultMeta}>{resultMeta(item)}</Text>
            {item.snippet ? <Text numberOfLines={2} style={styles.resultSnippet}>{item.snippet}</Text> : null}
          </Pressable>
        )}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {query.trim() || filters.entityTypes.length || filters.tagId || filters.status || filters.start
              ? 'Try a different query or filter.'
              : 'Search across your vault.'}
          </Text>
        }
      />
    </View>
  )
}

const COLORS = {
  background: BRAND_DEEP_NAVY,
  panel: '#0d0f12',
  surface: '#1a1c23',
  border: '#2b2f3a',
  text: '#e8eaed',
  secondary: '#b5bac4',
  muted: '#8b8f96',
  danger: '#ff6b6b',
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.panel,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  searchRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
  },
  headerTitle: {
    color: COLORS.text,
    fontSize: 20,
    fontWeight: '800',
  },
  closeButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  closeText: {
    color: COLORS.secondary,
    fontSize: 13,
    fontWeight: '700',
  },
  searchInput: {
    flex: 1,
    color: COLORS.text,
    fontSize: 15,
    minHeight: 44,
  },
  filterRow: {
    gap: 8,
    paddingTop: 12,
    paddingRight: 16,
  },
  chip: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chipActive: {
    borderColor: BRAND_ACCENT_BLUE,
    backgroundColor: BRAND_DEEP_NAVY,
  },
  chipText: {
    color: COLORS.secondary,
    fontSize: 13,
    fontWeight: '600',
  },
  chipTextActive: {
    color: COLORS.text,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 12,
  },
  summaryText: {
    color: COLORS.muted,
    fontSize: 13,
  },
  clearText: {
    color: BRAND_ACCENT_BLUE,
    fontSize: 13,
    fontWeight: '700',
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 13,
    paddingTop: 8,
  },
  resultsContent: {
    paddingBottom: 32,
  },
  sectionHeader: {
    color: COLORS.secondary,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.6,
    paddingTop: 18,
    paddingBottom: 8,
    textTransform: 'uppercase',
    backgroundColor: COLORS.panel,
  },
  resultCard: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
  },
  resultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  resultTitle: {
    flex: 1,
    color: COLORS.text,
    fontSize: 15,
    fontWeight: '700',
  },
  resultScore: {
    color: BRAND_ACCENT_BLUE,
    fontSize: 12,
    fontWeight: '800',
  },
  resultMeta: {
    color: COLORS.muted,
    fontSize: 12,
    paddingTop: 4,
    textTransform: 'capitalize',
  },
  resultSnippet: {
    color: COLORS.secondary,
    fontSize: 13,
    lineHeight: 18,
    paddingTop: 8,
  },
  emptyText: {
    color: COLORS.muted,
    fontSize: 14,
    paddingTop: 24,
    textAlign: 'center',
  },
})
