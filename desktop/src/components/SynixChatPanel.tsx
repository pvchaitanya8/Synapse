import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSynixStore } from '../store/synixStore'

import { useSettingsStore } from '../store/settingsStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import KnowledgeGraphPanel from './KnowledgeGraphPanel'
import SynixMessageBubble from './SynixMessageBubble'
import SynixVoiceButton from './SynixVoiceButton'

export default function SynixChatPanel() {
  const isChatOpen = useSynixStore((s) => s.isChatOpen)
  const setChatOpen = useSynixStore((s) => s.setChatOpen)

  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useWorkspaceStore((state) =>
    state.vaults.find((v) => v.id === state.activeVaultId)
  )
  const isMinimalMode = useSettingsStore((s) => s.isMinimalMode)
  const isLocalVaultActive = activeVault?.vault_type === 'local'

  const conversations = useSynixStore((s) => s.conversations)
  const activeConversationId = useSynixStore((s) => s.activeConversationId)
  const messages = useSynixStore((s) => s.messages)
  const isMessagesLoading = useSynixStore((s) => s.isMessagesLoading)
  const citationNavigationError = useSynixStore((s) => s.citationNavigationError)
  const isStreaming = useSynixStore((s) => s.isStreaming)
  const streamingMessageId = useSynixStore((s) => s.streamingMessageId)
  const modelStatus = useSynixStore((s) => s.modelStatus)
  const modelError = useSynixStore((s) => s.modelError)
  const backendStatus = useSynixStore((s) => s.backendStatus)
  const backendError = useSynixStore((s) => s.backendError)
  const createConversation = useSynixStore((s) => s.createConversation)
  const setActiveConversation = useSynixStore((s) => s.setActiveConversation)
  const sendMessage = useSynixStore((s) => s.sendMessage)
  const approveToolDraft = useSynixStore((s) => s.approveToolDraft)
  const cancelToolDraft = useSynixStore((s) => s.cancelToolDraft)
  const loadConversations = useSynixStore((s) => s.loadConversations)
  const checkModelReady = useSynixStore((s) => s.checkModelReady)

  const [input, setInput] = useState('')
  const messagesEndRef = useRef<HTMLDivElement>(null)

  const blockingState = useMemo(() => {
    if (isMinimalMode) {
      return {
        title: 'Minimal Mode Active',
        body: 'Synix is paused while Minimal Mode is enabled.',
      }
    }
    if (!activeVault) {
      return {
        title: 'No Cloud Vault Selected',
        body: 'Select a synced cloud vault to use Synix.',
      }
    }
    if (isLocalVaultActive) {
      return {
        title: 'Local Vault - Synix Disabled',
        body: 'Synix requires a synced cloud vault. Local vaults stay air-gapped from AI and cloud integrations.',
      }
    }
    return null
  }, [activeVault, isLocalVaultActive, isMinimalMode])

  useEffect(() => {
    if (isChatOpen && !blockingState) {
      void loadConversations()
      void checkModelReady()
    }
  }, [blockingState, checkModelReady, isChatOpen, loadConversations])

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, isStreaming])

  const handleSend = useCallback(async () => {
    if (!input.trim() || isMessagesLoading || isStreaming || modelStatus !== 'ready' || backendStatus === 'unavailable') return
    const content = input.trim()
    setInput('')

    if (!activeConversationId) {
      await createConversation()
    }
    await sendMessage(content)
  }, [input, isMessagesLoading, isStreaming, modelStatus, backendStatus, activeConversationId, createConversation, sendMessage])

  const handleInsertTranscription = useCallback((text: string) => {
    setInput((prev) => (prev ? `${text} ${prev}` : text))
  }, [])

  const sendDisabled = !input.trim() || isMessagesLoading || isStreaming || modelStatus !== 'ready' || backendStatus === 'unavailable'

  if (!isChatOpen) return null

  if (blockingState) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-base)]">
        <div className="flex max-w-sm flex-col items-center gap-4 p-8 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-[var(--radius-pill)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] text-[var(--text-muted)]">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="4" y="11" width="16" height="9" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </div>
          <h3 className="text-xl font-bold text-[var(--text-primary)]">{blockingState.title}</h3>
          <p className="text-sm leading-6 text-[var(--text-secondary)]">{blockingState.body}</p>
          <button
            onClick={() => setChatOpen(false)}
            className="rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-4 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)]"
          >
            Close
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex bg-[var(--bg-base)]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="synix-chat-title"
    >
      <div className="w-2/5 overflow-hidden border-r border-[var(--border-panel)]">
        <KnowledgeGraphPanel vaultId={activeVaultId || ''} entityType="page" entityId="" />
      </div>

      <div className="flex w-3/5 flex-col bg-[var(--bg-surface-1)]">
        <div className="flex items-center justify-between border-b border-[var(--border-panel)] px-5 py-3">
          <div className="flex items-center gap-3">
            <h2 className="font-[var(--font-ui)] text-lg font-bold text-[var(--text-primary)]" id="synix-chat-title">Synix</h2>
            {modelStatus === 'unknown' && (
              <span className="rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-muted)]">
                Checking model
              </span>
            )}
            {modelStatus === 'unavailable' && (
              <span className="rounded-[var(--radius-pill)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-2 py-1 text-xs text-[var(--color-danger)]">
                Model unavailable
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Select conversation"
              disabled={backendStatus === 'unavailable'}
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue-bright)] disabled:cursor-not-allowed disabled:opacity-50"
              value={activeConversationId ?? ''}
              onChange={(e) => void setActiveConversation(e.target.value)}
            >
              <option value="" disabled>Select a conversation...</option>
              {conversations.map(c => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>
            <button
              onClick={() => void createConversation()}
              disabled={backendStatus === 'unavailable'}
              aria-label="New conversation"
              className="rounded-[var(--radius-sm)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              +
            </button>
            <button
              onClick={() => setChatOpen(false)}
              aria-label="Close Synix chat"
              className="rounded-[var(--radius-sm)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            >
              x
            </button>
          </div>
        </div>

        {(modelError || backendError) && (
          <div className="flex flex-col gap-2 border-b border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-4 py-3">
            {modelError && (
              <div className="rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-3 py-2 text-sm text-[var(--color-danger)]">
                {modelError}
              </div>
            )}
            {backendError && (
              <div className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-3 py-2 text-sm text-[var(--color-danger)]">
                <span>{backendError}</span>
                <button
                  onClick={() => void loadConversations()}
                  className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-2 py-1 text-xs hover:bg-[var(--bg-surface-3)]"
                >
                  Retry
                </button>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4" role="log" aria-live="polite" aria-label="Chat messages">
          {isMessagesLoading && (
            <div className="mt-10 flex flex-col items-center gap-3 text-[var(--text-muted)]" role="status" aria-live="polite">
              <div className="h-5 w-5 animate-spin rounded-[var(--radius-pill)] border border-[var(--border-input)] border-t-[var(--accent-blue-bright)]" />
              <div className="text-sm">Loading conversation...</div>
            </div>
          )}
          {!isMessagesLoading && messages.length === 0 && (
            <div className="mt-10 text-center text-[var(--text-muted)]">
              {modelStatus === 'ready' && backendStatus !== 'unavailable'
                ? 'Send a message to start chatting with Synix.'
                : 'Synix is waiting for required services to become available.'}
            </div>
          )}
          {citationNavigationError && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-3 py-2 text-sm text-[var(--color-danger)]">
              {citationNavigationError}
            </div>
          )}
          {!isMessagesLoading && messages.map((msg, idx) => {
            const isStreamingMsg = isStreaming && msg.id === streamingMessageId

            return (
              <div key={msg.id || idx} className="w-full">
                <SynixMessageBubble
                  message={msg}
                  isStreaming={isStreamingMsg}
                  onApproveToolDraft={(messageId) => void approveToolDraft(messageId)}
                  onCancelToolDraft={cancelToolDraft}
                />
              </div>
            )
          })}
          <div ref={messagesEndRef} />
        </div>

        <div className="flex items-center gap-2 border-t border-[var(--border-panel)] bg-[var(--bg-surface-2)] px-4 py-3">
          <div className="flex items-center gap-2">
            <SynixVoiceButton onInsertTranscription={handleInsertTranscription} compact />
            <span className="hidden text-xs text-[var(--text-muted)] sm:inline">Voice unavailable in V1</span>
          </div>
          <textarea
            aria-label="Chat message input"
            className="flex-1 resize-none rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-1)] px-4 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            placeholder={modelStatus === 'ready' ? 'Ask Synix...' : 'Synix model unavailable'}
            rows={1}
            value={input}
            disabled={isMessagesLoading || modelStatus !== 'ready' || backendStatus === 'unavailable'}
            onChange={e => { setInput(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px` }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void handleSend() } }}
          />
          <button
            onClick={() => void handleSend()}
            disabled={sendDisabled}
            aria-label="Send message"
            className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] text-[var(--text-primary)] shadow-[var(--glow-blue)] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M3 4.5 21 12 3 19.5v-6l10-1.5L3 10.5v-6Z" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  )
}
