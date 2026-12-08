import { apiRequest } from '../api/client'
import type { SynixAgentResponse, SynixConversation } from '../types/synix'
import type { Vault } from '../types/workspace'
import { BrowserRequestError, browserSessionGuard, currentBrowserSession } from './browserSession'
import { draftKey, handoffDraft, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { readSynixPrompt } from './synixPromptRecovery'
import { AI_TIMEOUT_MS } from './requestDeadline'
import type { SynixCalendarWindow } from '../types/synix'
import { calendarWindowFromSelection, readCalendarWindow, sameCalendarWindow } from '../utils/synixCalendarWindow'

export interface AgentRetryIdentity {
  operationId: string
  userId: string
  vaultId: string
  conversationId: string
  content: string
  body: string
  userMessageId: string
  responseMessageId: string
  calendarWindow?: SynixCalendarWindow
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function account(userId: string) {
  if (currentBrowserSession()?.user.id !== userId) throw new Error('Sign in with the account that owns this AI request.')
  const guard = browserSessionGuard()
  const isCurrent = () => { try { guard(); return currentBrowserSession()?.user.id === userId } catch { return false } }
  return { guard, isCurrent }
}

export function agentRetryIdentity(draft: RecoveryDraft): AgentRetryIdentity {
  const invalid = () => new Error('This AI retry record cannot be verified. Export it instead of submitting it.')
  if (draft.workflow !== 'synix_agent' || draft.schemaVersion !== 2 || !draft.generation || !draft.operationId
    || !uuid.test(draft.operationId) || draft.entityType !== 'synix_agent' || !draft.userId || !draft.vaultId || !draft.entityId
    || typeof draft.payload.body !== 'string' || typeof draft.payload.userMessageId !== 'string'
    || !uuid.test(draft.payload.userMessageId) || typeof draft.payload.responseMessageId !== 'string'
    || !uuid.test(draft.payload.responseMessageId) || !['pending', 'rejected'].includes(String(draft.payload.outcome))) throw invalid()
  let body: unknown
  try { body = JSON.parse(draft.payload.body) } catch { throw invalid() }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid()
  const value = body as Record<string, unknown>
  if (Object.keys(value).some(key => !['operation_id', 'vault_id', 'content', 'calendar_window'].includes(key))
    || value.operation_id !== draft.operationId || value.vault_id !== draft.vaultId
    || typeof value.content !== 'string' || !value.content.trim() || value.content.trim().length > 4000
    || draft.key !== agentRequestKey(draft.userId, draft.vaultId, draft.entityId, draft.operationId)) throw invalid()
  return { operationId: draft.operationId, userId: draft.userId, vaultId: draft.vaultId, conversationId: draft.entityId,
    content: value.content, body: draft.payload.body, userMessageId: draft.payload.userMessageId, responseMessageId: draft.payload.responseMessageId,
    ...(Object.hasOwn(value, 'calendar_window') ? { calendarWindow: readCalendarWindow(value.calendar_window) } : {}) }
}

export function agentRequestKey(userId: string, vaultId: string, conversationId: string, operationId: string) {
  return draftKey(userId, vaultId, 'synix_agent', conversationId, 'agent-request', operationId)
}

export async function stageAgentRun(identity: AgentRetryIdentity, isCurrentScope: () => boolean, sourceDraft?: RecoveryDraft): Promise<RecoveryDraft> {
  const { guard, isCurrent } = account(identity.userId)
  const key = agentRequestKey(identity.userId, identity.vaultId, identity.conversationId, identity.operationId)
  const existing = await readDraft(key)
  guard()
  if (!isCurrentScope()) throw new Error('The workspace session changed.')
  // Verify the supplied metadata against the immutable body before consuming raw input.
  const bodyDraft: RecoveryDraft = { key, workflow: 'synix_agent', schemaVersion: 2, generation: 'validation', operationId: identity.operationId,
    userId: identity.userId, vaultId: identity.vaultId, entityType: 'synix_agent', entityId: identity.conversationId,
    title: identity.content, baseRevision: null, savedAt: '', payload: { body: identity.body,
      userMessageId: identity.userMessageId, responseMessageId: identity.responseMessageId, outcome: 'pending' } }
  const verified = agentRetryIdentity(bodyDraft)
  if (verified.content !== identity.content || !sameCalendarWindow(verified.calendarWindow, identity.calendarWindow)) throw new Error('The Calendar window does not match this saved AI request.')
  if (sourceDraft) {
    const prompt = readSynixPrompt(sourceDraft)
    if (prompt.calendarSelection && !sameCalendarWindow(calendarWindowFromSelection(prompt.calendarSelection), identity.calendarWindow)) {
      throw new Error('The raw Calendar selection differs from this AI request. Review the dates before sending.')
    }
    if (sourceDraft.userId !== identity.userId || sourceDraft.vaultId !== identity.vaultId
      || prompt.text.trim() !== identity.content || !sameCalendarWindow(prompt.calendarWindow, identity.calendarWindow)
      || (prompt.conversationId !== null && prompt.conversationId !== identity.conversationId)) {
      throw new Error('The question belongs to a different account, vault or conversation. Reopen its original composer.')
    }
  }
  if (existing) {
    const stored = agentRetryIdentity(existing)
    if (stored.body !== identity.body || stored.userMessageId !== identity.userMessageId || stored.responseMessageId !== identity.responseMessageId) {
      throw new Error('A different AI retry record exists. Review it in Recovery drafts.')
    }
    if (existing.payload.outcome !== 'pending') throw new Error('This AI request was rejected. Review it in Recovery drafts before creating another request.')
    if (sourceDraft) await handoffDraft(sourceDraft, existing, () => isCurrent() && isCurrentScope(), existing.generation!)
    guard()
    if (!isCurrentScope()) throw new Error('The workspace session changed.')
    return existing
  }
  const draft: RecoveryDraft = { workflow: 'synix_agent', schemaVersion: 2, generation: crypto.randomUUID(), key,
    userId: identity.userId, vaultId: identity.vaultId, entityType: 'synix_agent', entityId: identity.conversationId,
    operationId: identity.operationId, title: identity.content.slice(0, 100), baseRevision: null,
    baseline: { content: identity.content }, payload: { body: identity.body, userMessageId: identity.userMessageId,
      responseMessageId: identity.responseMessageId, outcome: 'pending' }, savedAt: new Date().toISOString() }
  agentRetryIdentity(draft)
  if (sourceDraft) await handoffDraft(sourceDraft, draft, () => isCurrent() && isCurrentScope())
  else await saveDraft(draft, null, () => isCurrent() && isCurrentScope())
  guard()
  if (!isCurrentScope()) throw new Error('The workspace session changed.')
  return draft
}

async function currentRequest(draft: RecoveryDraft) {
  const { guard } = account(draft.userId)
  agentRetryIdentity(draft)
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body) {
    throw new Error('This AI retry record changed or was discarded. Reopen Recovery drafts.')
  }
  if (current.payload.outcome !== 'pending') throw new Error('This request was rejected. Export or discard it; no new request will be sent automatically.')
  return guard
}

export async function reviewAgentRun(draft: RecoveryDraft): Promise<SynixConversation> {
  const guard = await currentRequest(draft)
  const vaults = await apiRequest<Vault[]>('/vaults/', undefined, 'AI recovery vault check')
  guard()
  if (!Array.isArray(vaults) || !vaults.some(vault => vault.id === draft.vaultId && vault.user_id === draft.userId && vault.vault_type === 'cloud' && !vault.is_deleted)) {
    throw new Error('The original cloud vault is unavailable. Export or discard this request; it cannot be recovered here.')
  }
  const saved = await apiRequest<{ conversation: SynixConversation }>(`/conversations/${encodeURIComponent(draft.entityId)}`, undefined, 'AI recovery conversation check')
  guard()
  if (saved.conversation?.id !== draft.entityId || saved.conversation.user_id !== draft.userId || saved.conversation.is_deleted) {
    throw new Error('The original conversation is unavailable. Export or discard this request; it will not be recreated.')
  }
  return saved.conversation
}

export async function submitAgentRun(draft: RecoveryDraft, signal?: AbortSignal, isCurrentScope: () => boolean = () => true): Promise<{ response: SynixAgentResponse; cleanupWarning: string | null }> {
  const sessionGuard = await currentRequest(draft)
  const guard = () => { sessionGuard(); if (!isCurrentScope()) throw new Error('The workspace session changed.') }
  guard()
  const { isCurrent } = account(draft.userId)
  signal?.throwIfAborted()
  let response: SynixAgentResponse
  try {
    response = await apiRequest<SynixAgentResponse>(`/conversations/${encodeURIComponent(draft.entityId)}/agent`,
      { method: 'POST', body: String(draft.payload.body), signal, timeoutMs: AI_TIMEOUT_MS }, 'Synix agent request')
    guard()
    signal?.throwIfAborted()
  } catch (failure) {
    guard()
    if (failure instanceof BrowserRequestError && [409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, isCurrent)
    }
    throw failure
  }
  if (!response || response.operation_id !== draft.operationId || response.conversation?.id !== draft.entityId
    || response.conversation.user_id !== draft.userId || response.conversation.is_deleted
    || typeof response.answer !== 'string' || !response.answer.trim()
    || !Array.isArray(response.messages) || !response.messages.some(message => message?.role === 'assistant')
    || response.messages.some(message => !message || typeof message.id !== 'string' || !message.id
      || message.conversation_id !== draft.entityId || typeof message.content !== 'string')
    || !Array.isArray(response.review_actions) || response.review_actions.some(action => !action || typeof action.id !== 'string' || !action.id)
    || new Set(response.review_actions.map(action => action.id)).size !== response.review_actions.length) {
    throw new Error('The saved AI acknowledgment could not be verified. Keep this request and retry it unchanged.')
  }
  let cleanupWarning: string | null = null
  try {
    guard()
    if (!await removeDraft(draft.key, draft.generation)) cleanupWarning = 'The turn was saved, but a newer retry record remains. Review Recovery drafts.'
  } catch {
    guard()
    cleanupWarning = 'The turn was saved, but its local retry record could not be cleared. Keep the same request to check it again.'
  }
  guard()
  return { response, cleanupWarning }
}
