import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  View,
  Text,
  FlatList,
  RefreshControl,
  TouchableOpacity,
  StyleSheet,
  Alert,
  TextInput,
  ActivityIndicator,
  Keyboard,
} from 'react-native'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { PagesStackParams } from '../navigation/AppNavigator'
import type { Page } from '../types/workspace'

type Props = NativeStackScreenProps<PagesStackParams, 'PagesList'>

const colors = {
  background: '#0d0f12',
  surface: '#1a1c23',
  border: '#1e2028',
  inputBorder: '#2a2d36',
  text: '#e8eaed',
  muted: '#8b8f96',
  accent: '#6f7cf7',
  accentSoft: '#252a52',
  danger: '#ff6b7a',
  white: '#ffffff',
}

function formatUpdatedAt(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value))
}

export default function PagesScreen({ navigation }: Props) {
  const pages = useWorkspaceStore((s) => s.pages)
  const activeVaultId = useWorkspaceStore((s) => s.activeVaultId)
  const loadPages = useWorkspaceStore((s) => s.loadPages)
  const createPage = useWorkspaceStore((s) => s.createPage)
  const [refreshing, setRefreshing] = useState(false)
  const [isCreating, setIsCreating] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (activeVaultId) void loadPages(activeVaultId)
  }, [activeVaultId, loadPages])

  const visiblePages = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    const livePages = pages.filter((page) => !page.is_deleted)
    if (!normalizedQuery) return livePages
    return livePages.filter((page) => page.title.toLowerCase().includes(normalizedQuery))
  }, [pages, query])

  const onRefresh = useCallback(async () => {
    if (!activeVaultId) return
    setRefreshing(true)
    try {
      await loadPages(activeVaultId)
    } catch (error) {
      Alert.alert('Refresh failed', String(error))
    } finally {
      setRefreshing(false)
    }
  }, [activeVaultId, loadPages])

  const handleCreate = useCallback(async () => {
    const title = newTitle.trim()
    if (!activeVaultId || !title || isCreating) return

    setIsCreating(true)
    try {
      const page = await createPage(activeVaultId, title)
      setNewTitle('')
      setShowCreate(false)
      Keyboard.dismiss()
      navigation.navigate('PageView', { pageId: page.id, title: page.title })
    } catch (error) {
      Alert.alert('Create failed', String(error))
    } finally {
      setIsCreating(false)
    }
  }, [activeVaultId, createPage, isCreating, navigation, newTitle])

  const renderPage = useCallback(
    ({ item }: { item: Page }) => (
      <TouchableOpacity
        style={styles.card}
        onPress={() => navigation.navigate('PageView', { pageId: item.id, title: item.title })}
        accessibilityRole="button"
        accessibilityLabel={`Open page ${item.title || 'Untitled'}`}
      >
        <View style={styles.pageIcon}>
          <Text style={styles.pageIconText}>{item.icon_emoji ?? 'P'}</Text>
        </View>
        <View style={styles.cardBody}>
          <View style={styles.titleRow}>
            <Text style={styles.title} numberOfLines={1}>
              {item.title || 'Untitled'}
            </Text>
            {item.is_pinned && <Text style={styles.pinBadge}>Pinned</Text>}
          </View>
          <View style={styles.metaRow}>
            <Text style={styles.meta}>{item.word_count} words</Text>
            <Text style={styles.metaDot}>/</Text>
            <Text style={styles.meta}>Updated {formatUpdatedAt(item.updated_at)}</Text>
          </View>
          {item.exclude_from_ai && <Text style={styles.privacyText}>Excluded from AI context</Text>}
        </View>
      </TouchableOpacity>
    ),
    [navigation],
  )

  const emptyMessage = activeVaultId
    ? query.trim()
      ? 'No pages match this search.'
      : 'No pages yet. Create one from this device.'
    : 'Select or create a vault before adding pages.'

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TextInput
          style={styles.searchInput}
          placeholder="Search pages"
          placeholderTextColor={colors.muted}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
        <TouchableOpacity
          style={styles.newButton}
          onPress={() => setShowCreate((value) => !value)}
          accessibilityRole="button"
          accessibilityLabel={showCreate ? 'Close page creation' : 'Create page'}
        >
          <Text style={styles.newButtonText}>{showCreate ? 'Close' : 'New'}</Text>
        </TouchableOpacity>
      </View>

      {showCreate && (
        <View style={styles.createBar}>
          <TextInput
            style={styles.input}
            placeholder="Page title"
            placeholderTextColor={colors.muted}
            value={newTitle}
            onChangeText={setNewTitle}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void handleCreate()}
          />
          <TouchableOpacity
            style={[styles.createBtn, (!newTitle.trim() || isCreating) && styles.disabledButton]}
            onPress={() => void handleCreate()}
            disabled={!newTitle.trim() || isCreating}
            accessibilityRole="button"
          >
            {isCreating ? (
              <ActivityIndicator color={colors.white} />
            ) : (
              <Text style={styles.createBtnText}>Create</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      <FlatList
        data={visiblePages}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
        }
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={<Text style={styles.empty}>{emptyMessage}</Text>}
        renderItem={renderPage}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 10,
    backgroundColor: colors.background,
  },
  searchInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
    borderWidth: 1,
    borderColor: colors.border,
  },
  newButton: {
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: colors.accent,
  },
  newButtonText: { color: colors.white, fontWeight: '700', fontSize: 14 },
  createBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingBottom: 12,
    gap: 8,
    backgroundColor: colors.background,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  input: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 15,
    borderWidth: 1,
    borderColor: colors.inputBorder,
  },
  createBtn: {
    minWidth: 88,
    backgroundColor: colors.accent,
    borderRadius: 8,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  disabledButton: { opacity: 0.5 },
  createBtnText: { color: colors.white, fontWeight: '700', fontSize: 14 },
  listContent: { padding: 16, paddingBottom: 28 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 8,
    padding: 14,
    marginBottom: 8,
    gap: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pageIcon: {
    width: 38,
    height: 38,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  pageIconText: { color: colors.text, fontSize: 20, fontWeight: '700' },
  cardBody: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '600' },
  pinBadge: {
    color: colors.accent,
    fontSize: 11,
    fontWeight: '700',
    backgroundColor: colors.accentSoft,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
  meta: { color: colors.muted, fontSize: 12 },
  metaDot: { color: colors.muted, fontSize: 12 },
  privacyText: { color: colors.danger, fontSize: 12, marginTop: 4 },
  empty: { color: colors.muted, fontSize: 14, textAlign: 'center', marginTop: 40 },
})
