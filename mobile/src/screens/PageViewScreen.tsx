import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  View,
  Text,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  Alert,
  RefreshControl,
  Keyboard,
} from 'react-native'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useTagStore } from '../store/tagStore'
import BlockRenderer from '../components/BlockRenderer'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { PagesStackParams } from '../navigation/AppNavigator'
import type { Block } from '../types/workspace'

type Props = NativeStackScreenProps<PagesStackParams, 'PageView'>

type TipTapNode = {
  type?: string
  text?: string
  content?: TipTapNode[]
}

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

const EDITABLE_BLOCK_TYPES = new Set(['text', 'paragraph'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseTipTapContent(content: string): TipTapNode | null {
  try {
    const parsed: unknown = JSON.parse(content)
    if (isRecord(parsed) && typeof parsed.type === 'string') {
      return parsed as TipTapNode
    }
  } catch {
    return null
  }
  return null
}

function extractTextFromNode(node: TipTapNode): string {
  if (node.type === 'text') return node.text ?? ''
  if (!node.content || node.content.length === 0) return ''

  const childText = node.content.map(extractTextFromNode).join('')
  switch (node.type) {
    case 'paragraph':
    case 'heading':
    case 'listItem':
    case 'codeBlock':
      return childText
    case 'bulletList':
    case 'orderedList':
      return node.content.map(extractTextFromNode).join('\n')
    case 'doc':
      return node.content.map(extractTextFromNode).join('\n')
    default:
      return childText
  }
}

function getEditableText(content: string): string {
  const doc = parseTipTapContent(content)
  return doc ? extractTextFromNode(doc) : content
}

function createTipTapDocumentFromText(text: string): string {
  const lines = text.split(/\r?\n/)
  return JSON.stringify({
    type: 'doc',
    content: lines.map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : undefined,
    })),
  })
}

function formatUpdatedAt(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value))
}

function getEditableBlock(blocks: Block[]): Block | null {
  return blocks.find((block) => EDITABLE_BLOCK_TYPES.has(block.block_type) && !block.is_deleted) ?? null
}

function getTagFillColor(color: string | null): string {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : colors.accentSoft
}

function getTagTextColor(color: string | null): string {
  const fillColor = getTagFillColor(color)
  if (fillColor === colors.accentSoft) return colors.text

  const red = parseInt(fillColor.slice(1, 3), 16)
  const green = parseInt(fillColor.slice(3, 5), 16)
  const blue = parseInt(fillColor.slice(5, 7), 16)
  const brightness = (red * 299 + green * 587 + blue * 114) / 1000
  return brightness > 150 ? colors.background : colors.white
}

export default function PageViewScreen({ route, navigation }: Props) {
  const { pageId } = route.params
  const currentPage = useWorkspaceStore((s) => s.currentPage)
  const loadPageDetail = useWorkspaceStore((s) => s.loadPageDetail)
  const updatePage = useWorkspaceStore((s) => s.updatePage)
  const updatePageTextBlock = useWorkspaceStore((s) => s.updatePageTextBlock)
  const pageTags = useTagStore((s) => s.pageTags)
  const loadTags = useTagStore((s) => s.loadTags)
  const loadPageTags = useTagStore((s) => s.loadPageTags)
  const [refreshing, setRefreshing] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isTagLoading, setIsTagLoading] = useState(false)
  const [tagError, setTagError] = useState<string | null>(null)
  const [titleDraft, setTitleDraft] = useState('')
  const [bodyDraft, setBodyDraft] = useState('')

  useEffect(() => {
    void loadPageDetail(pageId).catch((error) => {
      Alert.alert('Page failed to load', String(error))
    })
  }, [pageId, loadPageDetail])

  const pageDetail = currentPage?.page.id === pageId ? currentPage : null
  const editableBlock = useMemo(
    () => (pageDetail ? getEditableBlock(pageDetail.blocks) : null),
    [pageDetail],
  )
  const pageVaultId = pageDetail?.page.vault_id ?? null

  const refreshTagData = useCallback(
    async (vaultId: string) => {
      setIsTagLoading(true)
      setTagError(null)
      try {
        await Promise.all([loadTags(vaultId), loadPageTags(pageId)])
      } catch (error) {
        setTagError(String(error))
      } finally {
        setIsTagLoading(false)
      }
    },
    [loadPageTags, loadTags, pageId],
  )

  useEffect(() => {
    if (!pageDetail || isEditing) return
    setTitleDraft(pageDetail.page.title)
    setBodyDraft(editableBlock ? getEditableText(editableBlock.content) : '')
  }, [editableBlock, isEditing, pageDetail])

  useEffect(() => {
    if (pageDetail) {
      navigation.setOptions({ title: pageDetail.page.title || 'Untitled' })
    }
  }, [navigation, pageDetail])

  useEffect(() => {
    if (!pageVaultId) return
    void refreshTagData(pageVaultId)
  }, [pageVaultId, refreshTagData])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadPageDetail(pageId)
      const refreshedVaultId = useWorkspaceStore.getState().currentPage?.page.vault_id ?? pageVaultId
      if (refreshedVaultId) {
        await refreshTagData(refreshedVaultId)
      }
    } catch (error) {
      Alert.alert('Refresh failed', String(error))
    } finally {
      setRefreshing(false)
    }
  }, [loadPageDetail, pageId, pageVaultId, refreshTagData])

  const startEditing = useCallback(() => {
    if (!pageDetail) return
    setTitleDraft(pageDetail.page.title)
    setBodyDraft(editableBlock ? getEditableText(editableBlock.content) : '')
    setIsEditing(true)
  }, [editableBlock, pageDetail])

  const cancelEditing = useCallback(() => {
    if (!pageDetail) return
    setTitleDraft(pageDetail.page.title)
    setBodyDraft(editableBlock ? getEditableText(editableBlock.content) : '')
    setIsEditing(false)
    Keyboard.dismiss()
  }, [editableBlock, pageDetail])

  const saveChanges = useCallback(async () => {
    if (!pageDetail || isSaving) return

    const nextTitle = titleDraft.trim()
    if (!nextTitle) {
      Alert.alert('Title required', 'Pages need a title before saving.')
      return
    }

    setIsSaving(true)
    try {
      if (nextTitle !== pageDetail.page.title) {
        await updatePage(pageId, { title: nextTitle })
      }
      if (editableBlock && bodyDraft !== getEditableText(editableBlock.content)) {
        await updatePageTextBlock(editableBlock.id, createTipTapDocumentFromText(bodyDraft))
      }
      setIsEditing(false)
      Keyboard.dismiss()
    } catch (error) {
      Alert.alert('Save failed', String(error))
    } finally {
      setIsSaving(false)
    }
  }, [
    bodyDraft,
    editableBlock,
    isSaving,
    pageDetail,
    pageId,
    titleDraft,
    updatePage,
    updatePageTextBlock,
  ])

  const togglePinned = useCallback(async () => {
    if (!pageDetail || isSaving) return
    setIsSaving(true)
    try {
      await updatePage(pageId, { is_pinned: !pageDetail.page.is_pinned })
    } catch (error) {
      Alert.alert('Update failed', String(error))
    } finally {
      setIsSaving(false)
    }
  }, [isSaving, pageDetail, pageId, updatePage])

  const toggleAiPrivacy = useCallback(async () => {
    if (!pageDetail || isSaving) return
    setIsSaving(true)
    try {
      await updatePage(pageId, { exclude_from_ai: !pageDetail.page.exclude_from_ai })
    } catch (error) {
      Alert.alert('Update failed', String(error))
    } finally {
      setIsSaving(false)
    }
  }, [isSaving, pageDetail, pageId, updatePage])

  if (!pageDetail) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={colors.accent} />
      </View>
    )
  }

  const { page, blocks } = pageDetail
  const readonlyBlocks = editableBlock
    ? blocks.filter((block) => block.id !== editableBlock.id)
    : blocks

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />
      }
      keyboardShouldPersistTaps="handled"
    >
      {isEditing ? (
        <TextInput
          style={styles.titleInput}
          value={titleDraft}
          onChangeText={setTitleDraft}
          placeholder="Page title"
          placeholderTextColor={colors.muted}
          returnKeyType="next"
        />
      ) : (
        <Text style={styles.pageTitle}>
          {page.icon_emoji ? `${page.icon_emoji} ` : ''}
          {page.title || 'Untitled'}
        </Text>
      )}

      <View style={styles.metaRow}>
        <Text style={styles.meta}>{page.word_count} words</Text>
        <Text style={styles.metaDot}>/</Text>
        <Text style={styles.meta}>Updated {formatUpdatedAt(page.updated_at)}</Text>
      </View>

      <View style={styles.actionRow}>
        <TouchableOpacity
          style={[styles.actionButton, page.is_pinned && styles.activeButton]}
          onPress={() => void togglePinned()}
          disabled={isSaving}
          accessibilityRole="button"
        >
          <Text style={[styles.actionText, page.is_pinned && styles.activeButtonText]}>
            {page.is_pinned ? 'Pinned' : 'Pin'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.actionButton, page.exclude_from_ai && styles.dangerButton]}
          onPress={() => void toggleAiPrivacy()}
          disabled={isSaving}
          accessibilityRole="button"
        >
          <Text style={[styles.actionText, page.exclude_from_ai && styles.dangerText]}>
            {page.exclude_from_ai ? 'AI excluded' : 'AI allowed'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tagPanel}>
        <View style={styles.tagHeader}>
          <Text style={styles.tagTitle}>Tags</Text>
          {isTagLoading ? <ActivityIndicator size="small" color={colors.accent} /> : null}
        </View>
        {pageTags.length > 0 ? (
          <View style={styles.tagList}>
            {pageTags.map((tag) => (
              <View
                key={tag.id}
                style={[styles.tagChip, { backgroundColor: getTagFillColor(tag.color) }]}
              >
                <Text style={[styles.tagText, { color: getTagTextColor(tag.color) }]}>
                  {tag.icon_emoji ? `${tag.icon_emoji} ` : ''}
                  {tag.name}
                </Text>
              </View>
            ))}
          </View>
        ) : (
          <Text style={styles.emptyTags}>No tags assigned.</Text>
        )}
        {tagError ? <Text style={styles.tagError}>Tags failed to sync: {tagError}</Text> : null}
      </View>

      <View style={styles.divider} />

      {isEditing ? (
        <View style={styles.editorPanel}>
          {editableBlock ? (
            <TextInput
              style={styles.bodyInput}
              value={bodyDraft}
              onChangeText={setBodyDraft}
              multiline
              textAlignVertical="top"
              placeholder="Write a quick mobile note"
              placeholderTextColor={colors.muted}
            />
          ) : (
            <Text style={styles.readonlyNotice}>
              This page has no editable text block. Rich blocks remain available in read-only mode.
            </Text>
          )}

          <View style={styles.saveRow}>
            <TouchableOpacity style={styles.secondaryButton} onPress={cancelEditing} disabled={isSaving}>
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.saveButton} onPress={() => void saveChanges()} disabled={isSaving}>
              {isSaving ? (
                <ActivityIndicator color={colors.white} />
              ) : (
                <Text style={styles.saveButtonText}>Save</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View>
          {editableBlock ? (
            <BlockRenderer content={editableBlock.content} blockType={editableBlock.block_type} />
          ) : null}
          {readonlyBlocks.length === 0 && !editableBlock ? (
            <Text style={styles.empty}>This page is empty.</Text>
          ) : (
            readonlyBlocks.map((block) => (
              <BlockRenderer key={block.id} content={block.content} blockType={block.block_type} />
            ))
          )}
        </View>
      )}

      {!isEditing && (
        <TouchableOpacity style={styles.editButton} onPress={startEditing} accessibilityRole="button">
          <Text style={styles.editButtonText}>Edit title and quick note</Text>
        </TouchableOpacity>
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, paddingBottom: 80 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.background },
  pageTitle: { fontSize: 24, fontWeight: '700', color: colors.text, marginBottom: 6 },
  titleInput: {
    color: colors.text,
    fontSize: 24,
    fontWeight: '700',
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginBottom: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    borderRadius: 8,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 },
  meta: { fontSize: 13, color: colors.muted },
  metaDot: { fontSize: 13, color: colors.muted },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  actionButton: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  activeButton: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  dangerButton: { borderColor: colors.danger },
  actionText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  activeButtonText: { color: colors.accent },
  dangerText: { color: colors.danger },
  tagPanel: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  tagHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  tagTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
  tagList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tagChip: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  tagText: { fontSize: 12, fontWeight: '700' },
  emptyTags: { color: colors.muted, fontSize: 13 },
  tagError: { color: colors.danger, fontSize: 12, lineHeight: 18, marginTop: 8 },
  divider: { height: 1, backgroundColor: colors.border, marginBottom: 16 },
  editorPanel: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 12,
  },
  bodyInput: {
    minHeight: 180,
    color: colors.text,
    fontSize: 16,
    lineHeight: 24,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.inputBorder,
    backgroundColor: colors.background,
  },
  readonlyNotice: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  saveRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 12 },
  secondaryButton: {
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryButtonText: { color: colors.text, fontWeight: '700', fontSize: 14 },
  saveButton: {
    minWidth: 84,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: colors.accent,
    alignItems: 'center',
  },
  saveButtonText: { color: colors.white, fontWeight: '700', fontSize: 14 },
  editButton: {
    marginTop: 20,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: colors.accent,
  },
  editButtonText: { color: colors.white, fontWeight: '700', fontSize: 14 },
  empty: { color: colors.muted, fontSize: 14, fontStyle: 'italic' },
})
