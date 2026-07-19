import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { synixApi, type SynixConversation, type SynixMessage, type SynixPageRef } from '../api/endpoints'
import type { RootTabParams, SettingsStackParams } from '../navigation/AppNavigator'
import {
  ACCENT_PRIMARY,
  BG_VOID,
  BORDER_PANEL,
  BORDER_SUBTLE,
  DANGER,
  getMobileThemeAccentColor,
  SURFACE_1,
  SURFACE_ACTIVE,
  SURFACE_LOW,
  TEXT_MUTED,
  TEXT_PRIMARY,
  WHITE,
} from '../constants/colors'
import { useSettingsStore } from '../store/settingsStore'
import { useWorkspaceStore } from '../store/workspaceStore'

type SynixChatScreenProps = NativeStackScreenProps<SettingsStackParams, 'SynixChat'>

function formatError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  return 'Synix is unavailable. Check your connection and try again.'
}

export default function SynixChatScreen({ navigation }: SynixChatScreenProps) {
  const vaults = useWorkspaceStore((s) => s.vaults)
  const activeVaultId = useWorkspaceStore((s) => s.activeVaultId)
  const loadVaults = useWorkspaceStore((s) => s.loadVaults)
  const themeAccent = useSettingsStore((s) => s.themeAccent)
  const accentColor = getMobileThemeAccentColor(themeAccent)

  const [conversations, setConversations] = useState<SynixConversation[]>([])
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<SynixMessage[]>([])
  const [draft, setDraft] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const activeVault = useMemo(() => {
    const cloudVaults = vaults.filter((vault) => vault.vault_type === 'cloud' && !vault.is_deleted)
    return cloudVaults.find((vault) => vault.id === activeVaultId) ?? cloudVaults[0] ?? null
  }, [activeVaultId, vaults])

  const loadMessages = useCallback(async (conversationId: string) => {
    const loadedMessages = await synixApi.getMessages(conversationId)
    setMessages(loadedMessages)
  }, [])

  const loadConversations = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      const loadedConversations = await synixApi.listConversations()
      setConversations(loadedConversations)
      const firstConversation = loadedConversations[0] ?? null
      setActiveConversationId(firstConversation?.id ?? null)
      if (firstConversation) {
        await loadMessages(firstConversation.id)
      } else {
        setMessages([])
      }
    } catch (loadError) {
      setError(formatError(loadError))
    } finally {
      setIsLoading(false)
    }
  }, [loadMessages])

  useEffect(() => {
    void loadVaults()
  }, [loadVaults])

  useEffect(() => {
    void loadConversations()
  }, [loadConversations])

  const selectConversation = useCallback(
    async (conversationId: string) => {
      setActiveConversationId(conversationId)
      setError(null)
      try {
        await loadMessages(conversationId)
      } catch (loadError) {
        setError(formatError(loadError))
      }
    },
    [loadMessages],
  )

  const createConversation = useCallback(async (): Promise<SynixConversation> => {
    const conversation = await synixApi.createConversation()
    setConversations((current) => [conversation, ...current])
    setActiveConversationId(conversation.id)
    setMessages([])
    return conversation
  }, [])

  const openSource = useCallback(
    (source: SynixPageRef) => {
      const rootNavigation = navigation.getParent<BottomTabNavigationProp<RootTabParams>>()
      rootNavigation?.navigate('PagesTab', {
        screen: 'PageView',
        params: { pageId: source.page_id, title: source.page_title },
      })
    },
    [navigation],
  )

  const handleSend = useCallback(async () => {
    const content = draft.trim()
    if (!content || isSending) return
    if (!activeVault) {
      setError('Select or create a synced cloud vault before using mobile Synix chat.')
      return
    }

    setIsSending(true)
    setError(null)
    try {
      const conversation = activeConversationId
        ? conversations.find((item) => item.id === activeConversationId)
        : await createConversation()
      const conversationId = conversation?.id ?? (await createConversation()).id
      const response = await synixApi.sendMessage(conversationId, {
        vault_id: activeVault.id,
        content,
      })
      setDraft('')
      setActiveConversationId(response.conversation.id)
      setConversations((current) => {
        const withoutCurrent = current.filter((item) => item.id !== response.conversation.id)
        return [response.conversation, ...withoutCurrent]
      })
      setMessages((current) => [...current, ...response.messages])
    } catch (sendError) {
      setError(formatError(sendError))
    } finally {
      setIsSending(false)
    }
  }, [activeConversationId, activeVault, conversations, createConversation, draft, isSending])

  const renderMessage = useCallback(
    ({ item }: { item: SynixMessage }) => {
      const isUser = item.role === 'user'
      return (
        <View style={[styles.message, isUser ? styles.userMessage : styles.assistantMessage]}>
          <Text style={[styles.messageText, isUser && styles.userMessageText]}>{item.content}</Text>
          {!isUser && item.sources.length > 0 ? (
            <View style={styles.sources}>
              {item.sources.map((source) => (
                <TouchableOpacity
                  key={`${source.page_id}-${source.block_id ?? source.entity_id}`}
                  style={styles.sourcePill}
                  onPress={() => openSource(source)}
                >
                  <Text style={styles.sourceTitle}>{source.page_title}</Text>
                  <Text style={styles.sourceExcerpt} numberOfLines={2}>{source.excerpt}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
        </View>
      )
    },
    [openSource],
  )

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={88}
    >
      <View style={styles.header}>
        <Text style={styles.title}>Synix</Text>
        <Text style={styles.subtitle}>
          {activeVault ? `Chat over ${activeVault.name}` : 'Synced cloud vault required'}
        </Text>
      </View>

      <View style={styles.threadPicker}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.threadPickerContent}>
          <TouchableOpacity
            style={[styles.threadChip, { borderColor: accentColor }]}
            onPress={() => { void createConversation() }}
          >
            <Text style={[styles.threadChipText, { color: accentColor }]}>New chat</Text>
          </TouchableOpacity>
          {conversations.map((conversation) => {
            const selected = conversation.id === activeConversationId
            return (
              <TouchableOpacity
                key={conversation.id}
                style={[
                  styles.threadChip,
                  selected && styles.threadChipSelected,
                  selected && { backgroundColor: accentColor, borderColor: accentColor },
                ]}
                onPress={() => { void selectConversation(conversation.id) }}
              >
                <Text style={[styles.threadChipText, selected && styles.threadChipTextSelected]}>
                  {conversation.title}
                </Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>
      </View>

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {!activeVault ? (
        <View style={styles.infoBanner}>
          <Text style={styles.infoText}>Mobile Synix cannot read local-only vaults. Switch to a synced cloud vault.</Text>
        </View>
      ) : null}

      <FlatList
        data={messages}
        keyExtractor={(item) => item.id}
        renderItem={renderMessage}
        contentContainerStyle={styles.messagesContent}
        ListEmptyComponent={
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>{isLoading ? 'Loading Synix...' : 'Ask about your synced notes'}</Text>
            <Text style={styles.emptyText}>
              Mobile V1 supports read-only chat with citations. Voice and reviewed writes remain on desktop.
            </Text>
          </View>
        }
      />

      <View style={styles.composer}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Ask Synix..."
          placeholderTextColor={TEXT_MUTED}
          multiline
          style={styles.input}
          editable={!isSending && Boolean(activeVault)}
        />
        <TouchableOpacity
          style={[
            styles.sendButton,
            { backgroundColor: accentColor },
            (!draft.trim() || isSending || !activeVault) && styles.sendButtonDisabled,
          ]}
          onPress={() => { void handleSend() }}
          disabled={!draft.trim() || isSending || !activeVault}
        >
          <Text style={styles.sendButtonText}>{isSending ? '...' : 'Send'}</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: BG_VOID },
  header: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: BORDER_SUBTLE },
  title: { color: TEXT_PRIMARY, fontSize: 22, fontWeight: '700' },
  subtitle: { color: TEXT_MUTED, fontSize: 13, marginTop: 4 },
  threadPicker: { borderBottomWidth: 1, borderBottomColor: BORDER_SUBTLE },
  threadPickerContent: { paddingHorizontal: 16, paddingVertical: 10, gap: 8 },
  threadChip: {
    borderWidth: 1,
    borderColor: BORDER_PANEL,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: 180,
  },
  threadChipSelected: { borderColor: ACCENT_PRIMARY, backgroundColor: SURFACE_ACTIVE },
  threadChipText: { color: TEXT_MUTED, fontSize: 12, fontWeight: '600' },
  threadChipTextSelected: { color: WHITE },
  errorBanner: {
    marginHorizontal: 16,
    marginTop: 12,
    borderWidth: 1,
    borderColor: DANGER,
    borderRadius: 8,
    padding: 12,
    backgroundColor: SURFACE_LOW,
  },
  errorText: { color: TEXT_PRIMARY, fontSize: 12, lineHeight: 18 },
  infoBanner: {
    marginHorizontal: 16,
    marginTop: 12,
    borderWidth: 1,
    borderColor: BORDER_PANEL,
    borderRadius: 8,
    padding: 12,
    backgroundColor: SURFACE_1,
  },
  infoText: { color: TEXT_MUTED, fontSize: 12, lineHeight: 18 },
  messagesContent: { flexGrow: 1, padding: 16, gap: 12 },
  emptyState: { flex: 1, justifyContent: 'center', paddingHorizontal: 12 },
  emptyTitle: { color: TEXT_PRIMARY, fontSize: 18, fontWeight: '700', textAlign: 'center' },
  emptyText: { color: TEXT_MUTED, fontSize: 13, lineHeight: 20, marginTop: 8, textAlign: 'center' },
  message: {
    borderRadius: 8,
    padding: 12,
    maxWidth: '90%',
    borderWidth: 1,
  },
  userMessage: {
    alignSelf: 'flex-end',
    backgroundColor: SURFACE_ACTIVE,
    borderColor: ACCENT_PRIMARY,
  },
  assistantMessage: {
    alignSelf: 'flex-start',
    backgroundColor: SURFACE_1,
    borderColor: BORDER_PANEL,
  },
  messageText: { color: TEXT_PRIMARY, fontSize: 14, lineHeight: 20 },
  userMessageText: { color: WHITE },
  sources: { marginTop: 10, gap: 8 },
  sourcePill: {
    borderWidth: 1,
    borderColor: BORDER_PANEL,
    borderRadius: 8,
    padding: 10,
    backgroundColor: BG_VOID,
  },
  sourceTitle: { color: TEXT_PRIMARY, fontSize: 12, fontWeight: '700' },
  sourceExcerpt: { color: TEXT_MUTED, fontSize: 12, lineHeight: 17, marginTop: 3 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: BORDER_SUBTLE,
    backgroundColor: BG_VOID,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: BORDER_PANEL,
    backgroundColor: SURFACE_1,
    color: TEXT_PRIMARY,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    lineHeight: 20,
  },
  sendButton: {
    minWidth: 64,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  sendButtonDisabled: { opacity: 0.45 },
  sendButtonText: { color: WHITE, fontSize: 13, fontWeight: '700' },
})
