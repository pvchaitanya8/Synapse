import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSettingsStore } from '../store/settingsStore'
import { useSynixStore } from '../store/synixStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useAuthStore } from '../store/authStore'
import { readSynixPrompt } from '../platform/synixPromptRecovery'
import type { RecoveryDraft } from '../platform/drafts'
import { useNavigationWork } from '../platform/navigationContext'
import { isDesktop } from '../platform/runtime'
import SynixComposer, { type SynixComposerHandle } from './SynixComposer'
import type { PageRef, SynixConversation } from '../types/synix'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { useConversationScroll } from '../hooks/useConversationScroll'
import { formatSyncDate } from '../utils/syncTimestamp'
import CitationPill from './CitationPill'
import ConfirmDialog from './ConfirmDialog'
import SynixMessageBubble from './SynixMessageBubble'
import SynixScopeControls from './SynixScopeControls'
import Select from './ui/Select'
import { Button } from './ui/Button'
import {
  CheckCircle2,
  Clock3,
  MessageSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from './ui/icons'

type SynixChatPanelProps = {
  embedded?: boolean
  connectedForm?: RecoveryDraft | null
  onConnectedFormOpened?: () => void
}

const starterPrompts = [
  'Summarize my recent research with sources',
  'Plan my day from active quests and calendar events',
  'Find connections across my notes',
]

function uniqueSources(sources: PageRef[]): PageRef[] {
  const seen = new Set<string>()
  return sources.filter((source) => {
    const key = `${source.entity_type}:${source.entity_id}:${source.block_id ?? ''}:${source.occurrence_start ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export default function SynixChatPanel({ embedded = false, connectedForm, onConnectedFormOpened }: SynixChatPanelProps) {
  const synix = useSynixStore()
  const { loadConversations, checkModelReady, setActiveConversation, activeConversationId, isMessagesLoading, conversations } = synix
  const activeVault = useWorkspaceStore((state) => state.vaults.find((vault) => vault.id === state.activeVaultId))
  const isMinimalMode = useSettingsStore(state => isDesktop() ? state.isMinimalMode
    : !state.browserMode || state.isMinimalMode || state.isLoading)
  const userId = useAuthStore(state => state.user?.id)
  const [deleteCandidate, setDeleteCandidate] = useState<SynixConversation | null>(null)
  const shellRef = useRef<HTMLElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const composer = useRef<SynixComposerHandle>(null)
  const [transitionError, setTransitionError] = useState<string | null>(null)
  const [hasUnsentQuestion, setHasUnsentQuestion] = useState(false)
  const [accessVault, setAccessVault] = useState<string | null>(null)
  const [reopenedForm, setReopenedForm] = useState<RecoveryDraft | null>(null)
  const navigationWork = useNavigationWork()
  const resumedPrompt = useRef<string | null>(null)
  const visible = embedded || synix.isChatOpen
  const blocked = isMinimalMode || !activeVault || activeVault.vault_type === 'local'
  const eligibleVaultId = !isDesktop() && userId && activeVault?.user_id === userId
    && activeVault.vault_type === 'cloud' ? activeVault.id : null
  const showResearchAccess = Boolean(eligibleVaultId)
  const researchAccessOpen = showResearchAccess && accessVault === eligibleVaultId
  const legacyAvailable = isDesktop() || (synix.modelStatus === 'ready' && synix.providerStatus?.mode === 'mock')
  const { viewportRef, contentRef, isFollowing, onScroll, followLatest } = useConversationScroll(
    JSON.stringify([activeVault?.id, activeConversationId]),
    visible && !blocked && legacyAvailable && !isMessagesLoading,
    synix.messages,
  )

  useFocusTrap(shellRef, {
    active: visible && !embedded && !deleteCandidate,
    onEscape: () => { void changeConversation(() => synix.setChatOpen(false)) },
  })

  useEffect(() => {
    if (!visible || blocked) return
    void checkModelReady()
  }, [activeVault?.id, blocked, visible, checkModelReady])

  useEffect(() => {
    if (visible && !blocked && legacyAvailable) void loadConversations()
  }, [activeVault?.id, blocked, visible, legacyAvailable, loadConversations])

  useEffect(() => {
    if (!eligibleVaultId || connectedForm?.vaultId !== eligibleVaultId || connectedForm.userId !== userId) return
    setReopenedForm(connectedForm)
    setAccessVault(eligibleVaultId)
    onConnectedFormOpened?.()
  }, [connectedForm, eligibleVaultId, onConnectedFormOpened, userId])

  useEffect(() => {
    const draft = synix.recoveredPrompt
    if (!visible || blocked || !legacyAvailable || !draft || draft.userId !== userId || draft.vaultId !== activeVault?.id) return
    const identity = JSON.stringify([userId, activeVault.id, draft.key, draft.generation])
    if (resumedPrompt.current === identity) return
    try {
      const prompt = readSynixPrompt(draft)
      resumedPrompt.current = identity
      void setActiveConversation(prompt.conversationId)
    } catch { /* Unsupported drafts remain exportable, never implicitly submitted. */ }
  }, [visible, blocked, legacyAvailable, userId, activeVault?.id, synix.recoveredPrompt, setActiveConversation])

  useLayoutEffect(() => {
    if (!visible || blocked || !legacyAvailable || activeConversationId || hasUnsentQuestion || synix.recoveredPrompt || isMessagesLoading || synix.conversationListStatus !== 'ready' || conversations.length === 0) return
    // User focus or unsent text takes priority over automatic selection.
    // Otherwise select before paint, not after the browser accepts new input.
    const field = composerRef.current
    if (field && (field.value.length > 0 || field === document.activeElement)) return
    void setActiveConversation(conversations[0].id)
  }, [blocked, legacyAvailable, visible, activeConversationId, hasUnsentQuestion, conversations, isMessagesLoading, setActiveConversation, synix.conversationListStatus, synix.recoveredPrompt])

  const sources = useMemo(
    () => uniqueSources(synix.messages.flatMap((message) => message.sources ?? [])),
    [synix.messages],
  )
  const activeConversation = legacyAvailable ? synix.conversations.find(conversation => conversation.id === activeConversationId) ?? null : null
  const providerReady = synix.modelStatus === 'ready'
  const historyUnavailable = Boolean(synix.messageLoadError) || (!activeConversationId && synix.conversationListStatus !== 'ready')
  const providerLabel = synix.providerStatus?.provider === 'gemini' ? 'Gemini' : synix.providerStatus?.provider ?? 'Checking'
  const modeLabel = synix.providerStatus?.mode === 'live' ? 'Live' : synix.providerStatus?.mode === 'mock' ? 'Test mode' : synix.providerStatus?.mode ?? 'Checking'

  let recovered = null
  const selectedPrompt = synix.recoveredPrompt
  if (selectedPrompt && selectedPrompt.userId === userId && selectedPrompt.vaultId === activeVault?.id) {
    try { if (readSynixPrompt(selectedPrompt).conversationId === activeConversationId) recovered = selectedPrompt } catch { /* Unreadable records stay exportable in Recovery. */ }
  }
  const transitioning = useRef(false)
  const changeConversation = useCallback(async (next: () => void | Promise<unknown>) => {
    if (transitioning.current) return
    transitioning.current = true; setTransitionError(null)
    try {
      if (researchAccessOpen) await navigationWork?.keep()
      else await composer.current?.keep()
      useSynixStore.setState({ recoveredPrompt: null })
      await next()
    } catch (failure) { setTransitionError(failure instanceof Error ? failure.message : 'Keep this question before leaving.') }
    finally { transitioning.current = false }
  }, [navigationWork, researchAccessOpen])

  const createConversation = useCallback(async () => {
    try {
      await changeConversation(() => synix.createConversation())
      requestAnimationFrame(() => composerRef.current?.focus())
    } catch {
      // The store exposes the actionable backend error in the workspace.
    }
  }, [synix, changeConversation])

  const removeConversation = useCallback(async () => {
    if (!deleteCandidate) return
    try {
      await composer.current?.keep()
      await synix.deleteConversation(deleteCandidate.id)
      setDeleteCandidate(null)
    } catch (failure) {
      // Keep confirmation open so the user can retry or cancel.
      setTransitionError(failure instanceof Error ? failure.message : 'Could not delete this conversation.')
    }
  }, [deleteCandidate, synix])

  if (!visible) return null

  const blockingTitle = isMinimalMode
    ? 'Synix is paused in Minimal Mode'
    : !activeVault
      ? 'Choose a cloud vault'
      : 'This vault stays private on this device'
  const blockingBody = isMinimalMode
    ? 'Turn off Minimal Mode in Settings to open Synix.'
    : !activeVault
      ? 'Synix needs an active synced vault before it can retrieve context.'
      : 'Local vault content is never sent to cloud AI providers.'

  return (
    <section
      ref={shellRef}
      className={`synix-workspace${embedded ? '' : ' is-overlay'}`}
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-labelledby="synix-title"
    >
      <header className="synix-header">
        <div className="synix-heading">
          <span className="synix-heading-icon"><Sparkles size={18} aria-hidden="true" /></span>
          <div><h1 id="synix-title">Synix</h1><p>{activeConversation?.title ?? 'Research assistant'}</p></div>
        </div>
        <div className="synix-header-actions">
          {legacyAvailable && <span className="synix-provider-badge" data-ready={providerReady || undefined}>
            <span aria-hidden="true" />{providerReady ? `${providerLabel} / ${modeLabel}` : synix.modelStatus === 'unknown' ? 'Checking provider' : 'Provider unavailable'}
          </span>}
          {showResearchAccess && <button className="synix-new-button" type="button" aria-pressed={researchAccessOpen}
            aria-label="Research access" onClick={() => void changeConversation(() => {
              setAccessVault(researchAccessOpen ? null : eligibleVaultId)
              if (researchAccessOpen) setReopenedForm(null)
            })}>
            <ShieldCheck size={15} aria-hidden="true" />Research access
          </button>}
          {legacyAvailable && <button type="button" className="synix-new-button" onClick={() => void createConversation()} disabled={blocked || synix.conversationListStatus === 'loading' || synix.isMessagesLoading || synix.isStreaming}>
            <Plus size={15} aria-hidden="true" />New conversation
          </button>}
          {!embedded && <button type="button" className="synix-icon-button" aria-label="Close Synix" onClick={() => void changeConversation(() => synix.setChatOpen(false))}><X size={18} /></button>}
        </div>
      </header>

      {researchAccessOpen && eligibleVaultId ? <SynixScopeControls key={eligibleVaultId} vaultId={eligibleVaultId}
        previous={reopenedForm?.vaultId === eligibleVaultId ? reopenedForm : null} /> : blocked ? (
        <div className="synix-blocked">
          <ShieldCheck size={28} aria-hidden="true" />
          <h2>{blockingTitle}</h2>
          <p>{blockingBody}</p>
        </div>
      ) : !legacyAvailable ? (
        <div className="synix-blocked">
          <ShieldCheck size={28} aria-hidden="true" />
          <h2>Verified research</h2>
          <p>Use Research access to choose eligible sources and view answers that Synix can verify.</p>
        </div>
      ) : (
        <div className="synix-layout">
          <aside className="synix-conversations" aria-label="Conversations" aria-busy={synix.conversationListStatus === 'loading'}>
            <div className="synix-mobile-conversation-picker">
              <Select
                value={synix.activeConversationId ?? ''}
                onValueChange={(id) => { if (id !== activeConversationId) void changeConversation(() => synix.setActiveConversation(id)) }}
                options={synix.conversations.map((conversation) => ({ value: conversation.id, label: conversation.title }))}
                ariaLabel="Select conversation"
                layer={embedded ? 'default' : 'dialog'}
                placeholder="Select a conversation"
                disabled={synix.isMessagesLoading}
              />
            </div>
            <div className="synix-conversation-heading"><span>Conversations</span><small>{synix.conversations.length}</small></div>
            <div className="synix-conversation-list">
              {synix.conversations.map((conversation) => (
                <div key={conversation.id} className="synix-conversation-item" data-active={conversation.id === synix.activeConversationId || undefined}>
                  <button type="button" disabled={synix.isMessagesLoading} onClick={() => { if (conversation.id !== activeConversationId) void changeConversation(() => synix.setActiveConversation(conversation.id)) }} aria-current={conversation.id === synix.activeConversationId ? 'page' : undefined}>
                    <MessageSquare size={15} aria-hidden="true" />
                    <span><strong>{conversation.title}</strong><small>{formatSyncDate(conversation.updated_at)}</small></span>
                  </button>
                  <button type="button" disabled={synix.isMessagesLoading} aria-label={`Delete ${conversation.title}`} onClick={() => setDeleteCandidate(conversation)}><Trash2 size={14} /></button>
                </div>
              ))}
              {!synix.conversations.length && synix.conversationListStatus === 'ready' && <p>No conversations yet.</p>}
            </div>
          </aside>

          <div className="synix-thread">
            <div>
              {transitionError && <div className="synix-errors" role="alert">{transitionError}</div>}
              {synix.conversationListStatus === 'loading' && <div className="synix-read-status" role="status">Loading conversations{conversations.length ? ' (showing saved history)' : ''}...</div>}
              {synix.conversationListError && <div className="synix-errors" role="alert"><span>{synix.conversationListError}{conversations.length ? ' Showing previously loaded conversations.' : ''}</span><Button size="sm" variant="ghost" onClick={() => void synix.loadConversations()}><RefreshCw size={14} />Retry conversations</Button></div>}
              {synix.messageLoadError && <div className="synix-errors" role="alert"><span>{synix.messageLoadError}{synix.messages.length ? ' Showing previously loaded messages.' : ''}</span><Button size="sm" variant="ghost" onClick={() => void synix.setActiveConversation(activeConversationId)}><RefreshCw size={14} />Retry history</Button></div>}
              {(synix.modelError || synix.backendError || synix.citationNavigationError) && (
                <div className="synix-errors" role="alert">
                  <span>{synix.backendError ?? synix.modelError ?? synix.citationNavigationError}</span>
                  <Button size="sm" variant="ghost" onClick={() => void Promise.all([synix.loadConversations(), synix.checkModelReady()])}><RefreshCw size={14} />Retry</Button>
                </div>
              )}
            </div>
            <div ref={viewportRef} className="synix-messages" onScroll={onScroll} tabIndex={0} role="log" aria-live="polite" aria-label="Conversation messages">
              <div ref={contentRef} className="synix-message-history">
              {synix.isMessagesLoading && <div className="synix-loading" role="status"><span aria-hidden="true" />Loading conversation...</div>}
              {!synix.isMessagesLoading && !historyUnavailable && synix.messages.length === 0 && (
                <div className="synix-empty">
                  <Sparkles size={24} aria-hidden="true" />
                  <h2>{activeConversation ? 'Start with a question' : 'Create a conversation'}</h2>
                  <div className="synix-starters">
                    {starterPrompts.map((prompt) => <button key={prompt} type="button" disabled={!activeConversation || !providerReady} onClick={() => composer.current?.suggest(prompt)}>{prompt}</button>)}
                  </div>
                </div>
              )}
              {!synix.isMessagesLoading && synix.messages.map((message) => (
                <SynixMessageBubble
                  key={message.id}
                  message={message}
                  isStreaming={synix.isStreaming && message.id === synix.streamingMessageId}
                  onApproveToolDraft={(messageId) => void synix.approveToolDraft(messageId)}
                  onCancelToolDraft={synix.cancelToolDraft}
                />
              ))}
              </div>
            </div>
            {activeVault && <SynixComposer key={JSON.stringify([userId, activeVault.id, activeConversationId, recovered?.key, recovered?.generation])}
              ref={composer} fieldRef={composerRef} vaultId={activeVault.id} conversationId={activeConversationId} previous={recovered}
              isFollowing={isFollowing} followLatest={followLatest} onDirty={setHasUnsentQuestion} />}
          </div>

          <aside className="synix-context" aria-label="Synix context">
            <section>
              <header><span>Sources</span><small>{sources.length}</small></header>
              {sources.length ? <div className="synix-source-list">{sources.map((source, index) => <CitationPill key={`${source.entity_type}-${source.entity_id}-${source.block_id ?? ''}-${source.occurrence_start ?? ''}`} source={source} index={index + 1} />)}</div> : <p>Sources appear here after a cited response.</p>}
            </section>
            <section>
              <header><span>Provider</span></header>
              <dl>
                <div><dt>Status</dt><dd>{providerReady ? <><CheckCircle2 size={13} />Ready</> : synix.modelStatus === 'unknown' ? 'Checking' : 'Unavailable'}</dd></div>
                <div><dt>Provider</dt><dd>{providerLabel}</dd></div>
                <div><dt>Model</dt><dd>{synix.providerStatus?.model ?? 'Not checked'}</dd></div>
                <div><dt>Mode</dt><dd>{modeLabel}</dd></div>
              </dl>
            </section>
            <section>
              <header><span>Boundaries</span></header>
              <ul>
                <li><ShieldCheck size={13} />Cloud vault only</li>
                <li><ShieldCheck size={13} />Excluded items stay private</li>
                <li><Clock3 size={13} />Writes wait for review</li>
              </ul>
            </section>
          </aside>
        </div>
      )}

      {deleteCandidate && (
        <ConfirmDialog
          title="Delete conversation?"
          body={`"${deleteCandidate.title}" will be moved out of your conversation history.`}
          confirmLabel="Delete"
          isDanger
          onCancel={() => setDeleteCandidate(null)}
          onConfirm={() => void removeConversation()}
        />
      )}
    </section>
  )
}
