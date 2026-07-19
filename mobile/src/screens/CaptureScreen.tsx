import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CaptureItem } from '../types/workspace'

type CaptureMode = 'text' | 'checklist'
type TriageTarget = 'page' | 'quest'

const COLOR_OPTIONS: CaptureItem['color'][] = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink']

const COLOR_SWATCHES: Record<CaptureItem['color'], string> = {
  default: '#242832',
  red: '#4a2428',
  orange: '#4a3320',
  yellow: '#4a4420',
  green: '#203d2c',
  blue: '#20324a',
  purple: '#34264a',
  pink: '#4a263d',
}

function inferMode(body: string): CaptureMode {
  const lines = body.split('\n').filter((line) => line.trim() !== '')
  if (lines.length > 0 && lines.every((line) => /^- \[(x| )\] .+/.test(line))) {
    return 'checklist'
  }
  return 'text'
}

function serializeBody(mode: CaptureMode, body: string): string {
  if (mode === 'text') return body.trim()

  return body
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^- \[(x| )\] (.*)/)
      return match ? `- [${match[1]}] ${match[2] ?? ''}` : `- [ ] ${line}`
    })
    .join('\n')
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString()
}

function truncateBody(value: string): string {
  return value.length > 180 ? `${value.slice(0, 180)}...` : value
}

export default function CaptureScreen() {
  const captures = useCaptureStore((s) => s.captures)
  const isLoading = useCaptureStore((s) => s.isLoading)
  const error = useCaptureStore((s) => s.error)
  const loadInbox = useCaptureStore((s) => s.loadInbox)
  const createCapture = useCaptureStore((s) => s.createCapture)
  const updateCapture = useCaptureStore((s) => s.updateCapture)
  const triageCapture = useCaptureStore((s) => s.triageCapture)
  const deleteCapture = useCaptureStore((s) => s.deleteCapture)

  const vaults = useWorkspaceStore((s) => s.vaults)
  const folders = useWorkspaceStore((s) => s.folders)
  const activeVaultId = useWorkspaceStore((s) => s.activeVaultId)
  const loadVaults = useWorkspaceStore((s) => s.loadVaults)
  const loadFolders = useWorkspaceStore((s) => s.loadFolders)

  const collections = useQuestStore((s) => s.collections)
  const loadCollections = useQuestStore((s) => s.loadCollections)

  const [refreshing, setRefreshing] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [mode, setMode] = useState<CaptureMode>('text')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [selectedVaultId, setSelectedVaultId] = useState(activeVaultId ?? '')
  const [selectedColor, setSelectedColor] = useState<CaptureItem['color']>('default')
  const [isPinned, setIsPinned] = useState(false)
  const [reminderAt, setReminderAt] = useState('')

  const [selectedCapture, setSelectedCapture] = useState<CaptureItem | null>(null)
  const [editMode, setEditMode] = useState<CaptureMode>('text')
  const [editTitle, setEditTitle] = useState('')
  const [editBody, setEditBody] = useState('')
  const [editVaultId, setEditVaultId] = useState('')
  const [editColor, setEditColor] = useState<CaptureItem['color']>('default')
  const [editPinned, setEditPinned] = useState(false)
  const [editReminderAt, setEditReminderAt] = useState('')
  const [triageTarget, setTriageTarget] = useState<TriageTarget>('page')
  const [triageFolderId, setTriageFolderId] = useState('')
  const [triageCollectionId, setTriageCollectionId] = useState('')

  const inboxCaptures = useMemo(
    () => captures.filter((capture) => !capture.is_deleted && !capture.is_triaged),
    [captures],
  )
  const visibleVaults = useMemo(() => vaults.filter((vault) => !vault.is_deleted), [vaults])
  const folderOptions = useMemo(
    () => folders.filter((folder) => folder.vault_id === editVaultId && !folder.is_deleted),
    [editVaultId, folders],
  )
  const collectionOptions = useMemo(
    () => collections.filter((collection) => collection.vault_id === editVaultId && !collection.is_deleted),
    [collections, editVaultId],
  )

  useEffect(() => {
    void loadVaults()
    void loadInbox()
  }, [loadInbox, loadVaults])

  useEffect(() => {
    if (!selectedVaultId && activeVaultId) {
      setSelectedVaultId(activeVaultId)
    }
  }, [activeVaultId, selectedVaultId])

  useEffect(() => {
    if (!selectedVaultId) return
    void loadFolders(selectedVaultId).catch((loadError) => Alert.alert('Folders unavailable', String(loadError)))
    void loadCollections(selectedVaultId).catch((loadError) => Alert.alert('Collections unavailable', String(loadError)))
  }, [loadCollections, loadFolders, selectedVaultId])

  useEffect(() => {
    if (!editVaultId) return
    void loadFolders(editVaultId).catch((loadError) => Alert.alert('Folders unavailable', String(loadError)))
    void loadCollections(editVaultId).catch((loadError) => Alert.alert('Collections unavailable', String(loadError)))
  }, [editVaultId, loadCollections, loadFolders])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadInbox()
    } catch (loadError) {
      Alert.alert('Inbox unavailable', String(loadError))
    } finally {
      setRefreshing(false)
    }
  }, [loadInbox])

  const resetCreateForm = () => {
    setTitle('')
    setBody('')
    setMode('text')
    setSelectedColor('default')
    setIsPinned(false)
    setReminderAt('')
  }

  const handleCapture = async () => {
    if (!title.trim() && !body.trim()) return

    setIsSubmitting(true)
    try {
      await createCapture({
        title,
        body: serializeBody(mode, body),
        vault_id: selectedVaultId || null,
        color: selectedColor,
        is_pinned: isPinned,
        reminder_at: reminderAt.trim() || null,
      })
      resetCreateForm()
    } catch (captureError) {
      Alert.alert('Capture failed', String(captureError))
    } finally {
      setIsSubmitting(false)
    }
  }

  const openCapture = (capture: CaptureItem) => {
    const captureMode = inferMode(capture.body)
    setSelectedCapture(capture)
    setEditMode(captureMode)
    setEditTitle(capture.title)
    setEditBody(capture.body)
    setEditVaultId(capture.vault_id ?? activeVaultId ?? visibleVaults[0]?.id ?? '')
    setEditColor(capture.color ?? 'default')
    setEditPinned(capture.is_pinned ?? false)
    setEditReminderAt(capture.reminder_at ?? '')
    setTriageTarget('page')
    setTriageFolderId('')
    setTriageCollectionId('')
  }

  const closeCapture = () => {
    setSelectedCapture(null)
    setTriageFolderId('')
    setTriageCollectionId('')
  }

  const handleSaveCapture = async () => {
    if (!selectedCapture) return
    if (!editTitle.trim() && !editBody.trim()) {
      Alert.alert('Capture needs content', 'Add a title or body before saving.')
      return
    }

    setIsSubmitting(true)
    try {
      const updated = await updateCapture(selectedCapture.id, {
        title: editTitle,
        body: serializeBody(editMode, editBody),
        vault_id: editVaultId || null,
        color: editColor,
        is_pinned: editPinned,
        reminder_at: editReminderAt.trim() || null,
      })
      setSelectedCapture(updated)
      Alert.alert('Saved', 'Capture updated.')
    } catch (saveError) {
      Alert.alert('Save failed', String(saveError))
    } finally {
      setIsSubmitting(false)
    }
  }

  const performDeleteCapture = async (captureId: string) => {
    setIsSubmitting(true)
    try {
      await deleteCapture(captureId)
      closeCapture()
    } catch (deleteError) {
      Alert.alert('Delete failed', String(deleteError))
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleDeleteCapture = (capture: CaptureItem) => {
    Alert.alert(
      'Delete capture?',
      `Delete "${capture.title || 'Untitled capture'}" from your inbox?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => { void performDeleteCapture(capture.id) },
        },
      ],
    )
  }

  const handleTriage = async () => {
    if (!selectedCapture) return
    if (!editVaultId) {
      Alert.alert('Vault required', 'Select a vault before filing this capture.')
      return
    }

    setIsSubmitting(true)
    try {
      await updateCapture(selectedCapture.id, {
        title: editTitle,
        body: serializeBody(editMode, editBody),
        vault_id: editVaultId,
        color: editColor,
        is_pinned: editPinned,
        reminder_at: editReminderAt.trim() || null,
      })
      await triageCapture(selectedCapture.id, {
        vault_id: editVaultId,
        target_type: triageTarget,
        folder_id: triageTarget === 'page' ? triageFolderId || undefined : undefined,
        collection_id: triageTarget === 'quest' ? triageCollectionId || undefined : undefined,
      })
      closeCapture()
    } catch (triageError) {
      Alert.alert('Filing failed', String(triageError))
    } finally {
      setIsSubmitting(false)
    }
  }

  const renderVaultButtons = (value: string, onChange: (vaultId: string) => void) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.optionStrip}>
      {visibleVaults.map((vault) => (
        <TouchableOpacity
          key={vault.id}
          style={[styles.optionChip, value === vault.id && styles.optionChipActive]}
          onPress={() => onChange(vault.id)}
        >
          <Text style={[styles.optionChipText, value === vault.id && styles.optionChipTextActive]}>{vault.name}</Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  )

  const renderColorButtons = (value: CaptureItem['color'], onChange: (color: CaptureItem['color']) => void) => (
    <View style={styles.colorRow}>
      {COLOR_OPTIONS.map((color) => (
        <TouchableOpacity
          key={color}
          accessibilityLabel={`Set color ${color}`}
          style={[
            styles.colorDot,
            { backgroundColor: COLOR_SWATCHES[color] },
            value === color && styles.colorDotActive,
          ]}
          onPress={() => onChange(color)}
        />
      ))}
    </View>
  )

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Capture Inbox</Text>
        <Text style={styles.headerMeta}>{inboxCaptures.length} open</Text>
      </View>

      <View style={styles.form}>
        <View style={styles.segment}>
          <TouchableOpacity
            style={[styles.segmentButton, mode === 'text' && styles.segmentButtonActive]}
            onPress={() => setMode('text')}
          >
            <Text style={[styles.segmentText, mode === 'text' && styles.segmentTextActive]}>Text</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentButton, mode === 'checklist' && styles.segmentButtonActive]}
            onPress={() => setMode('checklist')}
          >
            <Text style={[styles.segmentText, mode === 'checklist' && styles.segmentTextActive]}>Checklist</Text>
          </TouchableOpacity>
        </View>

        <TextInput
          style={styles.input}
          placeholder="Title"
          placeholderTextColor="#8b8f96"
          value={title}
          onChangeText={setTitle}
        />
        <TextInput
          style={[styles.input, styles.bodyInput]}
          placeholder={mode === 'checklist' ? 'One item per line' : 'Take a note'}
          placeholderTextColor="#8b8f96"
          value={body}
          onChangeText={setBody}
          multiline
        />

        <Text style={styles.label}>Vault</Text>
        {renderVaultButtons(selectedVaultId, setSelectedVaultId)}

        <View style={styles.formRow}>
          <View style={styles.formRowMain}>
            <Text style={styles.label}>Color</Text>
            {renderColorButtons(selectedColor, setSelectedColor)}
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.label}>Pinned</Text>
            <Switch value={isPinned} onValueChange={setIsPinned} />
          </View>
        </View>

        <TextInput
          style={styles.input}
          placeholder="Reminder date/time (optional)"
          placeholderTextColor="#8b8f96"
          value={reminderAt}
          onChangeText={setReminderAt}
        />

        <TouchableOpacity
          style={[styles.captureBtn, (!title.trim() && !body.trim()) || isSubmitting ? styles.disabledButton : null]}
          onPress={() => void handleCapture()}
          disabled={(!title.trim() && !body.trim()) || isSubmitting}
        >
          <Text style={styles.captureBtnText}>{isSubmitting ? 'Saving...' : 'Capture'}</Text>
        </TouchableOpacity>
      </View>

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      <FlatList
        data={inboxCaptures}
        keyExtractor={(item) => item.id}
        refreshControl={<RefreshControl refreshing={refreshing || isLoading} onRefresh={onRefresh} tintColor="#6f7cf7" />}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={<Text style={styles.empty}>Inbox is clear. New captures will appear here.</Text>}
        renderItem={({ item }) => (
          <TouchableOpacity style={[styles.card, { backgroundColor: COLOR_SWATCHES[item.color ?? 'default'] }]} onPress={() => openCapture(item)}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>{item.title || 'Untitled capture'}</Text>
              {item.is_pinned ? <Text style={styles.badge}>Pinned</Text> : null}
            </View>
            {item.body ? <Text style={styles.cardBody}>{truncateBody(item.body)}</Text> : null}
            <View style={styles.metaRow}>
              <Text style={styles.metaText}>{formatDate(item.created_at)}</Text>
              {item.reminder_at ? <Text style={styles.metaText}>Reminder {formatDate(item.reminder_at)}</Text> : null}
            </View>
          </TouchableOpacity>
        )}
      />

      <Modal visible={selectedCapture !== null} animationType="slide" onRequestClose={closeCapture}>
        <ScrollView style={styles.modalContainer} contentContainerStyle={styles.modalContent}>
          <View style={styles.modalHeader}>
            <Text style={styles.headerTitle}>Capture Detail</Text>
            <TouchableOpacity onPress={closeCapture} disabled={isSubmitting}>
              <Text style={styles.closeText}>Close</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.segment}>
            <TouchableOpacity
              style={[styles.segmentButton, editMode === 'text' && styles.segmentButtonActive]}
              onPress={() => setEditMode('text')}
              disabled={isSubmitting}
            >
              <Text style={[styles.segmentText, editMode === 'text' && styles.segmentTextActive]}>Text</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.segmentButton, editMode === 'checklist' && styles.segmentButtonActive]}
              onPress={() => setEditMode('checklist')}
              disabled={isSubmitting}
            >
              <Text style={[styles.segmentText, editMode === 'checklist' && styles.segmentTextActive]}>Checklist</Text>
            </TouchableOpacity>
          </View>

          <TextInput style={styles.input} value={editTitle} onChangeText={setEditTitle} placeholder="Title" placeholderTextColor="#8b8f96" />
          <TextInput
            style={[styles.input, styles.detailBodyInput]}
            value={editBody}
            onChangeText={setEditBody}
            multiline
            placeholder={editMode === 'checklist' ? 'One item per line' : 'Take a note'}
            placeholderTextColor="#8b8f96"
          />

          <Text style={styles.label}>Vault</Text>
          {renderVaultButtons(editVaultId, (vaultId) => {
            setEditVaultId(vaultId)
            setTriageFolderId('')
            setTriageCollectionId('')
          })}

          <View style={styles.formRow}>
            <View style={styles.formRowMain}>
              <Text style={styles.label}>Color</Text>
              {renderColorButtons(editColor, setEditColor)}
            </View>
            <View style={styles.switchRow}>
              <Text style={styles.label}>Pinned</Text>
              <Switch value={editPinned} onValueChange={setEditPinned} disabled={isSubmitting} />
            </View>
          </View>

          <TextInput
            style={styles.input}
            placeholder="Reminder date/time (optional)"
            placeholderTextColor="#8b8f96"
            value={editReminderAt}
            onChangeText={setEditReminderAt}
          />

          <TouchableOpacity style={styles.saveBtn} onPress={() => void handleSaveCapture()} disabled={isSubmitting}>
            <Text style={styles.captureBtnText}>{isSubmitting ? 'Saving...' : 'Save changes'}</Text>
          </TouchableOpacity>

          <View style={styles.triagePanel}>
            <Text style={styles.sectionTitle}>File capture</Text>
            <View style={styles.segment}>
              <TouchableOpacity
                style={[styles.segmentButton, triageTarget === 'page' && styles.segmentButtonActive]}
                onPress={() => {
                  setTriageTarget('page')
                  setTriageCollectionId('')
                }}
                disabled={isSubmitting}
              >
                <Text style={[styles.segmentText, triageTarget === 'page' && styles.segmentTextActive]}>Page</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.segmentButton, triageTarget === 'quest' && styles.segmentButtonActive]}
                onPress={() => {
                  setTriageTarget('quest')
                  setTriageFolderId('')
                }}
                disabled={isSubmitting}
              >
                <Text style={[styles.segmentText, triageTarget === 'quest' && styles.segmentTextActive]}>Quest</Text>
              </TouchableOpacity>
            </View>

            {triageTarget === 'page' ? (
              <>
                <Text style={styles.label}>Folder</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.optionStrip}>
                  <TouchableOpacity
                    style={[styles.optionChip, triageFolderId === '' && styles.optionChipActive]}
                    onPress={() => setTriageFolderId('')}
                  >
                    <Text style={[styles.optionChipText, triageFolderId === '' && styles.optionChipTextActive]}>Unfiled</Text>
                  </TouchableOpacity>
                  {folderOptions.map((folder) => (
                    <TouchableOpacity
                      key={folder.id}
                      style={[styles.optionChip, triageFolderId === folder.id && styles.optionChipActive]}
                      onPress={() => setTriageFolderId(folder.id)}
                    >
                      <Text style={[styles.optionChipText, triageFolderId === folder.id && styles.optionChipTextActive]}>{folder.name}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            ) : (
              <>
                <Text style={styles.label}>Collection</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.optionStrip}>
                  <TouchableOpacity
                    style={[styles.optionChip, triageCollectionId === '' && styles.optionChipActive]}
                    onPress={() => setTriageCollectionId('')}
                  >
                    <Text style={[styles.optionChipText, triageCollectionId === '' && styles.optionChipTextActive]}>No collection</Text>
                  </TouchableOpacity>
                  {collectionOptions.map((collection) => (
                    <TouchableOpacity
                      key={collection.id}
                      style={[styles.optionChip, triageCollectionId === collection.id && styles.optionChipActive]}
                      onPress={() => setTriageCollectionId(collection.id)}
                    >
                      <Text style={[styles.optionChipText, triageCollectionId === collection.id && styles.optionChipTextActive]}>{collection.name}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            )}

            <TouchableOpacity style={styles.fileBtn} onPress={() => void handleTriage()} disabled={isSubmitting || !editVaultId}>
              <Text style={styles.captureBtnText}>File as {triageTarget === 'page' ? 'Page' : 'Quest'}</Text>
            </TouchableOpacity>
          </View>

          {selectedCapture ? (
            <TouchableOpacity style={styles.deleteBtn} onPress={() => handleDeleteCapture(selectedCapture)} disabled={isSubmitting}>
              <Text style={styles.deleteBtnText}>Delete capture</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  header: { padding: 16, paddingTop: 56, borderBottomWidth: 1, borderBottomColor: '#1e2028', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headerTitle: { fontSize: 20, fontWeight: '700', color: '#e8eaed' },
  headerMeta: { color: '#8b8f96', fontSize: 13 },
  form: { padding: 16, gap: 10, borderBottomWidth: 1, borderBottomColor: '#1e2028' },
  segment: { flexDirection: 'row', backgroundColor: '#171a21', borderRadius: 8, padding: 3, gap: 4 },
  segmentButton: { flex: 1, borderRadius: 6, paddingVertical: 8, alignItems: 'center' },
  segmentButtonActive: { backgroundColor: '#2a2d36' },
  segmentText: { color: '#8b8f96', fontSize: 13, fontWeight: '600' },
  segmentTextActive: { color: '#e8eaed' },
  input: { backgroundColor: '#1a1c23', borderRadius: 6, paddingHorizontal: 12, paddingVertical: 10, color: '#e8eaed', fontSize: 15, borderWidth: 1, borderColor: '#2a2d36' },
  bodyInput: { minHeight: 70, textAlignVertical: 'top' },
  detailBodyInput: { minHeight: 150, textAlignVertical: 'top' },
  label: { color: '#8b8f96', fontSize: 12, fontWeight: '700', textTransform: 'uppercase' },
  optionStrip: { flexGrow: 0 },
  optionChip: { borderWidth: 1, borderColor: '#2a2d36', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, marginRight: 8 },
  optionChipActive: { borderColor: '#6f7cf7', backgroundColor: '#222945' },
  optionChipText: { color: '#8b8f96', fontSize: 13, fontWeight: '600' },
  optionChipTextActive: { color: '#e8eaed' },
  formRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  formRowMain: { flex: 1, gap: 6 },
  switchRow: { alignItems: 'center', gap: 4 },
  colorRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  colorDot: { width: 26, height: 26, borderRadius: 13, borderWidth: 1, borderColor: '#2a2d36' },
  colorDotActive: { borderColor: '#e8eaed', borderWidth: 2 },
  captureBtn: { backgroundColor: '#6f7cf7', borderRadius: 6, paddingVertical: 11, alignItems: 'center' },
  saveBtn: { backgroundColor: '#6f7cf7', borderRadius: 6, paddingVertical: 11, alignItems: 'center', marginTop: 8 },
  fileBtn: { backgroundColor: '#6f7cf7', borderRadius: 6, paddingVertical: 11, alignItems: 'center', marginTop: 12 },
  disabledButton: { opacity: 0.55 },
  captureBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  errorText: { color: '#ff7a7a', paddingHorizontal: 16, paddingTop: 10 },
  listContent: { padding: 16 },
  card: { borderRadius: 8, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#2a2d36' },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' },
  cardTitle: { color: '#e8eaed', fontSize: 16, fontWeight: '700', flex: 1, marginBottom: 4 },
  cardBody: { color: '#c6cbd3', fontSize: 14, marginBottom: 8, lineHeight: 20 },
  badge: { color: '#dce2ff', borderColor: '#6f7cf7', borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, fontSize: 11 },
  metaRow: { gap: 4 },
  metaText: { color: '#8b8f96', fontSize: 12 },
  empty: { color: '#8b8f96', fontSize: 14, textAlign: 'center', marginTop: 40 },
  modalContainer: { flex: 1, backgroundColor: '#0d0f12' },
  modalContent: { padding: 16, paddingTop: 56, gap: 12 },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  closeText: { color: '#6f7cf7', fontSize: 15, fontWeight: '700' },
  triagePanel: { marginTop: 8, borderTopWidth: 1, borderTopColor: '#2a2d36', paddingTop: 14, gap: 10 },
  sectionTitle: { color: '#e8eaed', fontSize: 16, fontWeight: '700' },
  deleteBtn: { borderColor: '#ff5f5f', borderWidth: 1, borderRadius: 6, paddingVertical: 11, alignItems: 'center', marginTop: 12, marginBottom: 24 },
  deleteBtnText: { color: '#ff7a7a', fontWeight: '700', fontSize: 15 },
})
