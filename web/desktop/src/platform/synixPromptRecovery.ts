import { apiRequest } from '../api/client'
import type { SynixConversation } from '../types/synix'
import type { Vault } from '../types/workspace'
import type { SynixCalendarWindow } from '../types/synix'
import { readCalendarWindow, type SynixCalendarSelection } from '../utils/synixCalendarWindow'
import { browserSessionGuard, currentBrowserSession, type BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, readDraft, saveDraft, type RecoveryDraft } from './drafts'

export interface SynixPrompt { text: string; conversationId: string | null; calendarWindow?: SynixCalendarWindow; calendarSelection?: SynixCalendarSelection }

export function readSynixPrompt(draft: RecoveryDraft): SynixPrompt {
  const payload = draft.payload
  if (draft.workflow !== 'synix_prompt' || draft.schemaVersion !== 2 || !draft.generation || !draft.editorId
    || draft.entityType !== 'synix_prompt' || !draft.userId || !draft.vaultId || !draft.entityId
    || draft.operationId || draft.pendingOperationId || draft.baseRevision !== null || draft.baseline !== null
    || !payload || typeof payload !== 'object' || Array.isArray(payload)
    || typeof payload.text !== 'string' || !(payload.conversationId === null || (typeof payload.conversationId === 'string' && payload.conversationId))
    || Object.keys(payload).some(key => !['text', 'conversationId', 'calendarWindow', 'calendarSelection'].includes(key))
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'synix_prompt', draft.entityId, draft.editorId)) {
    throw new Error('This prompt cannot be resumed by this version. Export it to preserve your text.')
  }
  let selection: SynixCalendarSelection | undefined
  if (Object.hasOwn(payload, 'calendarSelection')) {
    const value = payload.calendarSelection
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('This Calendar selection cannot be resumed. Export it to preserve your text.')
    const fields = value as Record<string, unknown>
    if (Object.keys(fields).length !== 3 || typeof fields.startDay !== 'string' || typeof fields.endDay !== 'string'
      || typeof fields.timezone !== 'string') throw new Error('This Calendar selection cannot be resumed. Export it to preserve your text.')
    selection = { startDay: fields.startDay, endDay: fields.endDay, timezone: fields.timezone }
  }
  return { text: payload.text, conversationId: payload.conversationId as string | null,
    ...(selection ? { calendarSelection: selection } : {}),
    ...(Object.hasOwn(payload, 'calendarWindow') ? { calendarWindow: readCalendarWindow(payload.calendarWindow) } : {}) }
}

export class SynixPromptCheckpoint extends DraftCheckpoint<SynixPrompt> {
  constructor(lease: BrowserDraftLease, vaultId: string, editorId: string, previous: RecoveryDraft | null = null) {
    const entityId = previous?.entityId ?? crypto.randomUUID()
    if (previous) {
      readSynixPrompt(previous)
      if (previous.userId !== lease.userId || previous.vaultId !== vaultId || previous.editorId !== editorId) throw new Error('Open the original prompt owner before editing.')
    }
    super(lease, previous, async (values, retained, current) => {
      const draft: RecoveryDraft = { workflow: 'synix_prompt', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
        key: draftKey(lease.userId, vaultId, 'synix_prompt', entityId, editorId), userId: lease.userId, vaultId,
        entityType: 'synix_prompt', entityId, title: values.text.trim().slice(0, 100) || 'Unsent question',
        baseline: null, baseRevision: null, payload: { ...values }, savedAt: new Date().toISOString() }
      readSynixPrompt(draft)
      if (retained && readSynixPrompt(retained).conversationId !== values.conversationId) throw new Error('The original conversation changed. Keep this prompt in its original scope.')
      await saveDraft(draft, retained?.generation ?? null, current, lease.writer)
      if (!current()) throw new Error('The workspace session changed.')
      return draft
    }, values => !values.text.trim())
  }
}

export async function inspectSynixPrompt(draft: RecoveryDraft): Promise<SynixConversation | null> {
  const prompt = readSynixPrompt(draft)
  if (currentBrowserSession()?.user.id !== draft.userId) throw new Error('Sign in with the account that owns this question.')
  const guard = browserSessionGuard()
  const retained = await readDraft(draft.key)
  guard()
  if (!retained || retained.generation !== draft.generation) throw new Error('This prompt changed or was discarded. Reopen Recovery drafts.')
  const vaults = await apiRequest<Vault[]>('/vaults/', undefined, 'Prompt recovery vault check')
  guard()
  if (!vaults.some(vault => vault.id === draft.vaultId && vault.user_id === draft.userId && vault.vault_type === 'cloud' && !vault.is_deleted)) {
    throw new Error('The original cloud vault is unavailable. Export or discard this question.')
  }
  if (!prompt.conversationId) return null
  const saved = await apiRequest<{ conversation: SynixConversation }>(`/conversations/${encodeURIComponent(prompt.conversationId)}`, undefined, 'Prompt recovery conversation check')
  guard()
  if (!saved.conversation || saved.conversation.id !== prompt.conversationId || saved.conversation.user_id !== draft.userId || saved.conversation.is_deleted) {
    throw new Error('The original conversation is unavailable. Export or discard this question; it will not be recreated.')
  }
  return saved.conversation
}
