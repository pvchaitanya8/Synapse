import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { CanvasStackParams } from '../navigation/AppNavigator'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Canvas } from '../types/workspace'

type Props = NativeStackScreenProps<CanvasStackParams, 'CanvasesList'>

const colors = {
  background: '#0d0f12',
  surface: '#1a1c23',
  border: '#1e2028',
  text: '#e8eaed',
  muted: '#8b8f96',
  accent: '#6f7cf7',
  accentSoft: '#252a52',
}

function formatUpdatedAt(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value))
}

export default function CanvasesScreen({ navigation }: Props) {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const loadCanvases = useWorkspaceStore((state) => state.loadCanvases)
  const [refreshing, setRefreshing] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const visibleCanvases = useMemo(
    () => canvases.filter((canvas) => !canvas.is_deleted),
    [canvases],
  )

  const load = useCallback(async () => {
    if (!activeVaultId) return
    setIsLoading(true)
    try {
      await loadCanvases(activeVaultId)
    } catch (error) {
      Alert.alert('Canvas refresh failed', String(error))
    } finally {
      setIsLoading(false)
    }
  }, [activeVaultId, loadCanvases])

  useEffect(() => {
    void load()
  }, [load])

  const onRefresh = useCallback(async () => {
    if (!activeVaultId) return
    setRefreshing(true)
    try {
      await loadCanvases(activeVaultId)
    } catch (error) {
      Alert.alert('Canvas refresh failed', String(error))
    } finally {
      setRefreshing(false)
    }
  }, [activeVaultId, loadCanvases])

  const renderCanvas = useCallback(
    ({ item }: { item: Canvas }) => (
      <TouchableOpacity
        style={styles.card}
        onPress={() => navigation.navigate('CanvasView', { canvasId: item.id, title: item.title || 'Canvas' })}
        accessibilityRole="button"
        accessibilityLabel={`Open canvas ${item.title || 'Untitled canvas'}`}
      >
        <View style={styles.iconBox}>
          <Text style={styles.iconText}>{item.icon_emoji ?? 'C'}</Text>
        </View>
        <View style={styles.cardBody}>
          <Text style={styles.title} numberOfLines={1}>
            {item.title || 'Untitled canvas'}
          </Text>
          <Text style={styles.meta}>Updated {formatUpdatedAt(item.updated_at)}</Text>
          {item.exclude_from_ai && <Text style={styles.privacy}>Excluded from AI context</Text>}
        </View>
      </TouchableOpacity>
    ),
    [navigation],
  )

  const emptyMessage = activeVaultId ? 'No canvases synced to this vault yet.' : 'Select or create a vault first.'

  return (
    <View style={styles.container}>
      {isLoading && visibleCanvases.length === 0 ? (
        <ActivityIndicator style={styles.loader} color={colors.accent} />
      ) : (
        <FlatList
          data={visibleCanvases}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={<Text style={styles.empty}>{emptyMessage}</Text>}
          renderItem={renderCanvas}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  loader: { marginTop: 40 },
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
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentSoft,
  },
  iconText: { color: colors.text, fontSize: 18, fontWeight: '700' },
  cardBody: { flex: 1, minWidth: 0 },
  title: { color: colors.text, fontSize: 16, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 12, marginTop: 3 },
  privacy: { color: colors.accent, fontSize: 12, marginTop: 4 },
  empty: { color: colors.muted, fontSize: 14, textAlign: 'center', marginTop: 40 },
})
