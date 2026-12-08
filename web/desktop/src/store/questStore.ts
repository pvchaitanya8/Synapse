import { invoke } from '../platform/invoke'
import { create } from 'zustand'
import type { QuestLinkIdentity } from '../platform/questLinkFormRecovery'
import { apiRequest } from '../api/client'
import { AI_TIMEOUT_MS } from '../platform/requestDeadline'
import { isDesktop } from '../platform/runtime'
import { acknowledgeBrowserAttachment, invalidateBrowserEntities } from '../platform/browserRepository'
import { uploadQuestFile } from '../platform/fileUploads'
import { generateInitialRank, generateRankAfter, generateRankBetween } from '../utils/lexorank'
import type { Quest, QuestCollection, QuestCollectionDeletion, QuestReminder, QuestSubtask } from '../types/workspace'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { playSignature } from '../utils/soundEngine'
import { useNotificationStore } from './notificationStore'
import { workspaceSessionGuard } from './workspaceMutation'
import { ScopedEntityReads } from './scopedEntityReads'
import { useAuthStore } from './authStore'
import { getNextRecurringOccurrence, questRecurrenceParts } from '../utils/questRecurrence'
import { completeBrowserQuest } from '../platform/questCompletion'
import { completeNativeQuest } from '../platform/nativeQuestCompletion'
import type { QuestCaptureIdentity } from '../platform/questCaptureRecovery'
import type { CollectionFormIdentity } from '../platform/collectionFormRecovery'
import type { QuestStepIdentity } from '../platform/questStepFormRecovery'
import type { RecoveryDraft } from '../platform/drafts'
import { localDateInput, observeLocalDay } from '../utils/localDay'

const QUEST_LINK_MIME_TYPE = 'application/x-synapse-link'
const QUEST_LINK_UPLOAD_STATUS = 'linked'
const QUEST_LINK_STORAGE_PREFIX = 'synapse-link://'
type StepAttempt = { signature: string; value: QuestSubtask; baseline: QuestSubtask | null; guard: () => void; acknowledged: boolean; running: Promise<void> | null }
const pendingSubtaskAttempts = new WeakMap<object, StepAttempt>()
type AttachmentAttempt = { signature: string; value: QuestAttachment; baseline: QuestAttachment | null;
  guard: () => void; acknowledged: boolean; running: Promise<void> | null; linkRevisions?: RecoveryDraft['linkRevisions'] }
const pendingAttachmentAttempts = new WeakMap<object, AttachmentAttempt>()
type QuestRowAction = { signature: string; value: Quest; baseline: Quest; guard: () => void;
  acknowledged: boolean; running: Promise<void> | null }
const pendingQuestRowActions = new Map<string, QuestRowAction>()
const pendingReminderDeletes = new WeakMap<object, { baseline: QuestReminder; hlc: string; guard: () => void;
  acknowledged: boolean; running: Promise<void> | null }>()
const detailReadVersions = new Map<string, number>()
const questReads = new ScopedEntityReads()
const collectionReads = new ScopedEntityReads()
const trashReads = new ScopedEntityReads()
const pendingWorkspaceReads = new Map<string, Promise<void>>()
const proposalGuards = new WeakMap<QuestAiProposalAction, () => void>()
const approvedAiActions = new WeakSet<QuestAiProposalAction>()
const pendingAiActions = new WeakMap<QuestAiProposalAction, Promise<void>>()
useAuthStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id || state.isAuthenticated !== previous.isAuthenticated || state.isLocked !== previous.isLocked) {
    detailReadVersions.clear(); pendingQuestRowActions.clear(); questReads.clear(); collectionReads.clear(); trashReads.clear()
    pendingWorkspaceReads.clear()
    useQuestStore.setState({ savingQuestIds: [], workspaceLoads: {}, myDayIds: [], detailPublications: {}, undoQuestId: null })
  }
})

async function saveQuestRowAction(questId: string, signature: string, prepare: (baseline: Quest) => Quest) {
  const previous = pendingQuestRowActions.get(questId)
  const baseline = previous?.baseline ?? useQuestStore.getState().quests.find(row => row.id === questId && !row.is_deleted)
  if (!baseline) throw new Error('This task is unavailable. Refresh the original vault.')
  const owned: QuestRowAction = previous ?? { signature, baseline: structuredClone(baseline), value: prepare(baseline),
    guard: workspaceSessionGuard(), acknowledged: false, running: null }
  owned.guard()
  if (!previous && !isDesktop() && owned.baseline.status === 'done' && owned.value.status !== 'done') {
    useQuestStore.getState().setUndoQuestId(questId)
    throw new Error('Review Undo completion before reopening this task. Other edits were not saved.')
  }
  if (owned.signature !== signature) throw new Error('Retry the original task action unchanged, or review its Recovery draft before another action.')
  if (owned.running) return owned.running
  pendingQuestRowActions.set(questId, owned)
  const running = (async () => {
    const state = useQuestStore.getState()
    const current = state.quests.find(row => row.id === questId && !row.is_deleted)
    if (!current && !owned.acknowledged) throw new Error('This task is unavailable. Restore it through Trash before editing it.')
    if (isDesktop() && current && !owned.acknowledged && current.hlc_timestamp !== owned.baseline.hlc_timestamp) {
      throw new Error('This task changed after submission. Review its saved version instead of replaying the action.')
    }
    const completing = owned.baseline.status !== 'done' && owned.value.status === 'done'
    if (completing) {
      if (!owned.acknowledged) {
        if (isDesktop()) await completeNativeQuest(owned.baseline, owned.value, state.quests, owned.guard)
        else {
          const result = await completeBrowserQuest(owned.baseline, owned.value)
          owned.guard(); owned.acknowledged = true
          if (result.cleanupWarning) throw new Error(result.cleanupWarning)
        }
        owned.guard(); owned.acknowledged = true
      }
      try { await useQuestStore.getState().loadQuests(owned.baseline.vault_id); owned.guard() }
      catch (error) { owned.guard(); throw new Error('Task completed, but its saved state could not be refreshed. Retry to refresh without completing again.', { cause: error }) }
    } else {
      const saved = await invoke<Quest | undefined>('update_quest', { quest: owned.value, baseline: owned.baseline,
        ...(owned.value.status !== owned.baseline.status ? { transitioning: true } : {}) })
      owned.guard(); owned.acknowledged = true
      const acknowledged = saved?.id === questId && saved.vault_id === owned.baseline.vault_id
        && typeof saved.hlc_timestamp === 'string' ? saved : owned.value
      useQuestStore.setState(live => {
        if (live.quests.find(row => row.id === questId)?.hlc_timestamp !== owned.baseline.hlc_timestamp) return {}
        const quests = live.quests.map(row => row.id === questId ? acknowledged : row)
        return { quests, myDayIds: myDayIdsForQuests(quests) }
      })
    }
    if (pendingQuestRowActions.get(questId) === owned) pendingQuestRowActions.delete(questId)
  })()
  owned.running = running
  useQuestStore.setState(state => ({ savingQuestIds: [...new Set([...state.savingQuestIds, questId])] }))
  try { await running } finally {
    if (owned.running === running) owned.running = null
    try {
      owned.guard()
      if (!pendingQuestRowActions.has(questId) || pendingQuestRowActions.get(questId) === owned) {
        useQuestStore.setState(state => ({ savingQuestIds: state.savingQuestIds.filter(id => id !== questId) }))
      }
    } catch { /* A retired request cannot publish private state. */ }
  }
}

export class StepRefreshRequiredError extends Error {
  constructor(cause: unknown) {
    super('Step saved, but task details could not be refreshed. Retry to refresh without saving it again.', { cause })
    this.name = 'StepRefreshRequiredError'
  }
}

export class ReminderRefreshRequiredError extends Error {
  constructor(cause: unknown) {
    super('Reminder deleted, but task details could not be refreshed. Retry to refresh without deleting again.', { cause })
    this.name = 'ReminderRefreshRequiredError'
  }
}

async function saveStep(value: QuestSubtask, baseline: QuestSubtask | null, signature: string,
  refresh: () => Promise<void>, attempt?: object, deleting = false) {
  const previous = attempt ? pendingSubtaskAttempts.get(attempt) : undefined
  const owned = previous ?? { value: structuredClone(value), baseline: baseline ? structuredClone(baseline) : null,
    signature, guard: workspaceSessionGuard(), acknowledged: false, running: null }
  owned.guard()
  if (owned.signature !== signature) throw new Error('Retry the original step change unchanged, or review its recovery draft.')
  if (owned.running) return owned.running
  if (attempt) pendingSubtaskAttempts.set(attempt, owned)
  const running = (async () => {
    if (!owned.acknowledged) {
      const parent = useQuestStore.getState().quests.find(row => row.id === owned.value.quest_id && !row.is_deleted)
      if (!parent) throw new Error('This task is unavailable. Restore it through Trash before editing its steps.')
      detailReadVersions.set(parent.id, (detailReadVersions.get(parent.id) ?? 0) + 1)
      const args = deleting ? { subtaskId: owned.value.id, hlc: owned.value.hlc_timestamp, baseline: owned.baseline }
        : { subtask: owned.value, baseline: owned.baseline, creating: owned.baseline === null }
      await invoke(deleting ? 'delete_quest_subtask' : 'upsert_quest_subtask', args)
      owned.guard(); owned.acknowledged = true
    }
    try {
      if (!isDesktop()) invalidateBrowserEntities()
      await refresh(); owned.guard()
    } catch (error) {
      owned.guard()
      throw new StepRefreshRequiredError(error)
    }
  })()
  owned.running = running
  try { await running } finally { if (owned.running === running) owned.running = null }
}
const pendingReminderAttempts = new WeakMap<object, {
  value: QuestReminder; guard: () => void; acknowledged: boolean; running: Promise<void> | null
}>()

async function saveAttachment(value: QuestAttachment, baseline: QuestAttachment | null, signature: string,
  refresh: () => Promise<void>, attempt?: object, deleting = false, linkRevisions?: RecoveryDraft['linkRevisions']) {
  const previous = attempt ? pendingAttachmentAttempts.get(attempt) : undefined
  const owned = previous ?? { value: structuredClone(value), baseline: baseline ? structuredClone(baseline) : null,
    signature, guard: workspaceSessionGuard(), acknowledged: false, running: null,
    linkRevisions: linkRevisions ? structuredClone(linkRevisions) : undefined }
  owned.guard()
  if (owned.signature !== signature) throw new Error('Retry the original attachment change unchanged, or review its recovery draft.')
  if (owned.running) return owned.running
  if (attempt) pendingAttachmentAttempts.set(attempt, owned)
  const running = (async () => {
    if (!owned.acknowledged) {
      if (!useQuestStore.getState().quests.some(row => row.id === owned.value.quest_id && !row.is_deleted)) {
        throw new Error('This task is unavailable. Restore it through Trash before changing its attachments.')
      }
      const local = useQuestStore.getState().attachments.find(row => row.id === owned.value.id)
      if (isDesktop() && local && (local.is_deleted && !deleting
        || local.hlc_timestamp !== owned.baseline?.hlc_timestamp && local.hlc_timestamp !== owned.value.hlc_timestamp)) {
        throw new Error('This attachment changed after submission. Review its saved version instead of replaying the change.')
      }
      detailReadVersions.set(owned.value.quest_id, (detailReadVersions.get(owned.value.quest_id) ?? 0) + 1)
      const args = deleting ? { attachmentId: owned.value.id, hlc: owned.value.hlc_timestamp, baseline: owned.baseline }
        : { attachment: owned.value, baseline: owned.baseline, creating: owned.baseline === null,
            ...(owned.linkRevisions ? { linkRevisions: owned.linkRevisions } : {}) }
      await invoke(deleting ? 'delete_quest_attachment' : 'upsert_quest_attachment', args)
      owned.guard(); owned.acknowledged = true
    }
    try {
      if (!isDesktop()) invalidateBrowserEntities()
      await refresh(); owned.guard()
    } catch (error) {
      owned.guard()
      throw new Error('Attachment change saved, but task details could not be refreshed. Retry to refresh without saving again.', { cause: error })
    }
  })()
  owned.running = running
  try { await running } finally { if (owned.running === running) owned.running = null }
}
const pendingQuestAttempts = new WeakMap<object, {
  signature: string; value: Quest; guard: () => void; acknowledged: boolean; running: Promise<string> | null
}>()
const pendingCollectionAttempts = new WeakMap<object, {
  signature: string; value: QuestCollection; baseline: QuestCollection | null; guard: () => void
  saved: QuestCollection | null; running: Promise<QuestCollection> | null
}>()
const pendingQuestRestores = new WeakMap<object, {
  value: Quest; baseline: Quest; guard: () => void; selectionVault: string | null; saved: Quest | null; running: Promise<Quest> | null
}>()
const pendingNativeCollectionDeletes = new WeakMap<object, {
  collectionId: string; args: { collectionId: string; hlc: string; operationId: string; expectedRevision: string }
  guard: () => void; running: Promise<QuestCollectionDeletion> | null
}>()

async function deleteNativeCollection(collection: QuestCollection, attempt: object) {
  const previous = pendingNativeCollectionDeletes.get(attempt)
  const owned = previous ?? {
    collectionId: collection.id,
    args: { collectionId: collection.id, hlc: generateHlc(collection.hlc_timestamp), operationId: crypto.randomUUID(), expectedRevision: collection.hlc_timestamp },
    guard: workspaceSessionGuard(), running: null,
  }
  owned.guard()
  if (owned.collectionId !== collection.id) throw new Error('Retry the original collection deletion unchanged.')
  if (owned.running) return owned.running
  pendingNativeCollectionDeletes.set(attempt, owned)
  const running = invoke<QuestCollectionDeletion>('delete_quest_collection', owned.args).then(saved => { owned.guard(); return saved })
  owned.running = running
  try { return await running } finally { if (owned.running === running) owned.running = null }
}

async function saveCollection(command: 'create_quest_collection' | 'update_quest_collection', value: QuestCollection, baseline: QuestCollection | null, signature: string, attempt?: object) {
  const previous = attempt ? pendingCollectionAttempts.get(attempt) : undefined
  const owned = previous ?? { signature, value, baseline, guard: workspaceSessionGuard(), saved: null, running: null }
  owned.guard()
  if (owned.signature !== signature) throw new Error('Retry the original collection change unchanged, or review its recovery draft.')
  if (owned.saved) return owned.saved
  if (owned.running) return owned.running
  if (attempt) pendingCollectionAttempts.set(attempt, owned)
  const running = invoke<QuestCollection | undefined>(command, { collection: owned.value, baseline: owned.baseline }).then(saved => {
    owned.guard()
    owned.saved = saved ?? owned.value
    return owned.saved
  })
  owned.running = running
  try { return await running } finally { if (owned.running === running) owned.running = null }
}

function collectionNameInput(name: string) {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Enter a collection name.')
  return trimmed
}

function acknowledgedCollection(state: QuestState, saved: QuestCollection) {
  const newer = [...state.collections, ...state.deletedCollections]
    .some(row => row.id === saved.id && row.hlc_timestamp > saved.hlc_timestamp)
  if (newer) return {}
  return {
    collections: [...state.collections.filter(row => row.id !== saved.id), ...(saved.is_deleted ? [] : [saved])],
    deletedCollections: [...state.deletedCollections.filter(row => row.id !== saved.id), ...(saved.is_deleted ? [saved] : [])],
  }
}

export class CollectionRefreshRequiredError extends Error {
  constructor(cause: unknown) {
    super('Collection deleted, but its saved state could not be refreshed. Retry to refresh without deleting again.', { cause })
    this.name = 'CollectionRefreshRequiredError'
  }
}

export type QuestLinkedEntityType = 'page' | 'q_card' | 'calendar_event' | 'canvas'

export type QuestAttachment = {
  id: string
  quest_id: string
  user_id: string
  filename: string
  mime_type: string
  size_bytes: number
  storage_key: string
  upload_status: string
  hlc_timestamp: string
  is_deleted: boolean
  created_at: string
  updated_at: string
  is_link?: boolean
  linked_entity_type?: QuestLinkedEntityType | null
  linked_entity_id?: string | null
  linked_entity_title?: string | null
  link_available?: boolean | null
}

type DownloadUrlResponse = {
  download_url: string
  expires_in: number
}

export type QuestAiProposalAction = {
  type: 'create_quest' | 'update_quest' | 'create_subtask' | 'create_reminder' | 'add_my_day' | 'suggest_category'
  label: string
  rationale: string
  confidence: number
  payload: Record<string, unknown>
}

export type QuestAiProposalResponse = {
  summary: string
  actions: QuestAiProposalAction[]
  source?: 'gemini' | 'rules' | 'mock' | 'none'
  model?: string | null
}

export function questProposalSource(response: QuestAiProposalResponse): string {
  if (response.source === 'gemini') return `Gemini${response.model ? ` · ${response.model}` : ''}`
  if (response.source === 'mock') return 'Development mock · not live AI'
  if (response.source === 'rules') return 'Rule-based suggestions · not live AI'
  return 'No live AI suggestions'
}

export type CreateQuestOptions = {
  priority?: Quest['priority']
  startDate?: string | null
  dueDate?: string | null
  category?: string | null
  iconEmoji?: string | null
  myDayDate?: string | null
  estimateMinutes?: number | null
  energyLevel?: Quest['energy_level']
  addToMyDay?: boolean
  isStarred?: boolean
  rrule?: string | null
  openAfterCreate?: boolean
  attempt?: object
  captureIdentity?: QuestCaptureIdentity
  captureReminderAt?: string | null
}

export type QuestWorkspaceLoad = { status: 'loading' | 'ready' | 'error'; hasLoaded: boolean; error: string | null }
type QuestReadReceipt = { applied: boolean }

type QuestState = {
  workspaceLoads: Record<string, QuestWorkspaceLoad>
  savingQuestIds: string[]
  collections: QuestCollection[]
  deletedCollections: QuestCollection[]
  quests: Quest[]
  deletedQuests: Quest[]
  subtasks: QuestSubtask[]
  reminders: QuestReminder[]
  attachments: QuestAttachment[]
  detailPublications: Record<string, number>

  activeCollectionId: string | null
  activeQuestId: string | null
  undoQuestId: string | null
  statusFilter: string | null

  myDayIds: string[]
  lastXpEvent: number

  loadCollections: (vaultId: string, receipt?: QuestReadReceipt) => Promise<void>
  loadQuestWorkspace: (vaultId: string) => Promise<void>
  loadQuestTrash: (vaultId: string, receipt?: QuestReadReceipt) => Promise<void>
  loadQuests: (vaultId: string, receipt?: QuestReadReceipt) => Promise<void>
  loadQuestDetails: (questId: string) => Promise<void>

  setActiveCollectionId: (collectionId: string | null) => void
  setActiveQuestId: (questId: string | null) => void
  setUndoQuestId: (questId: string | null) => void
  setStatusFilter: (status: string | null) => void
  toggleMyDay: (questId: string) => Promise<void>
  setQuestMyDay: (questId: string, isAssigned: boolean) => Promise<void>
  completeQuest: (questId: string) => Promise<void>
  requestQuestAiProposals: (request: { intent: string; vaultId?: string; questId?: string; text?: string; mode?: 'ai' | 'rules' }) => Promise<QuestAiProposalResponse>
  acceptQuestAiProposal: (action: QuestAiProposalAction) => Promise<void>

  createCollection: (vaultId: string, name: string, attempt?: object, identity?: CollectionFormIdentity) => Promise<string>
  renameCollection: (collectionId: string, name: string, attempt?: object, baseline?: QuestCollection) => Promise<void>
  deleteCollection: (collectionId: string, attempt?: object) => Promise<void>
  restoreCollection: (collectionId: string, attempt?: object) => Promise<void>

  createQuest: (
    vaultId: string,
    title: string,
    status: string,
    collectionId: string | null,
    description?: string | null,
    options?: CreateQuestOptions,
  ) => Promise<string>
  updateQuest: (quest: Quest, baseline?: Quest, sourceDraft?: RecoveryDraft) => Promise<Quest>
  skipQuestOccurrence: (questId: string) => Promise<void>
  deleteQuest: (questId: string) => Promise<void>
  restoreQuest: (questId: string, attempt?: object) => Promise<void>
  moveQuestToStatus: (questId: string, newStatus: string, newOrderingIndex: string) => Promise<void>
  reorderQuest: (
    questId: string,
    updates: {
      status?: Quest['status']
      collectionId?: string | null
      beforeQuestId?: string | null
      afterQuestId?: string | null
    },
  ) => Promise<void>
  toggleQuestStar: (questId: string) => Promise<void>

  addSubtask: (questId: string, title: string, attempt?: object, identity?: QuestStepIdentity) => Promise<void>
  reorderSubtask: (
    subtaskId: string,
    updates: {
      beforeSubtaskId?: string | null
      afterSubtaskId?: string | null
    },
    attempt?: object,
  ) => Promise<void>
  toggleSubtask: (subtaskId: string, attempt?: object) => Promise<void>
  deleteSubtask: (subtaskId: string, attempt?: object) => Promise<void>

  addReminder: (questId: string, remindAt: string, attempt?: object) => Promise<void>
  deleteReminder: (reminderId: string, attempt?: object) => Promise<void>
  uploadQuestAttachment: (questId: string, file: File, signal?: AbortSignal) => Promise<void>
  openQuestAttachment: (attachmentId: string) => Promise<void>
  linkQuestEntity: (questId: string, targetType: QuestLinkedEntityType, targetId: string, title: string, attempt?: object, linkRevisions?: RecoveryDraft['linkRevisions'], identity?: QuestLinkIdentity) => Promise<void>
  deleteQuestAttachment: (attachmentId: string, attempt?: object) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function myDayIdsForQuests(quests: Quest[]): string[] {
  const today = localDateInput()
  return quests
    .filter((quest) => !quest.is_deleted && quest.status !== 'done' && quest.my_day_date === today)
    .map((quest) => quest.id)
}

function nextRank(existingRanks: string[]): string {
  if (existingRanks.length === 0) {
    return generateInitialRank()
  }

  const sorted = [...existingRanks].sort((a, b) => a.localeCompare(b))
  const last = sorted[sorted.length - 1]
  return last ? generateRankAfter(last) : generateInitialRank()
}

function rankForNeighbors(beforeRank: string | null, afterRank: string | null): string {
  if (!beforeRank && !afterRank) {
    return generateInitialRank()
  }
  return generateRankBetween(beforeRank, afterRank)
}

function buildQuestLinkStorageKey(targetType: QuestLinkedEntityType, targetId: string): string {
  return `${QUEST_LINK_STORAGE_PREFIX}${targetType}/${targetId}`
}

function parseQuestLinkStorageKey(storageKey: string): { targetType: QuestLinkedEntityType; targetId: string } | null {
  if (!storageKey.startsWith(QUEST_LINK_STORAGE_PREFIX)) {
    return null
  }

  const rawPath = storageKey.slice(QUEST_LINK_STORAGE_PREFIX.length)
  const [targetType, targetId] = rawPath.split('/')
  if (
    (targetType === 'page' || targetType === 'q_card' || targetType === 'calendar_event' || targetType === 'canvas') &&
    targetId
  ) {
    return { targetType, targetId }
  }
  return null
}

function normalizeQuestAttachment(attachment: QuestAttachment): QuestAttachment {
  const parsedLink = attachment.mime_type === QUEST_LINK_MIME_TYPE ? parseQuestLinkStorageKey(attachment.storage_key) : null
  return {
    ...attachment,
    is_link: parsedLink !== null,
    linked_entity_type: attachment.linked_entity_type ?? parsedLink?.targetType ?? null,
    linked_entity_id: attachment.linked_entity_id ?? parsedLink?.targetId ?? null,
    linked_entity_title: attachment.linked_entity_title ?? (parsedLink ? attachment.filename : null),
  }
}

function fileMimeType(file: File): string {
  return file.type || 'application/octet-stream'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key]
  return typeof value === 'string' ? value : null
}

function payloadNumber(payload: Record<string, unknown>, key: string): number | null {
  const value = payload[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function payloadBoolean(payload: Record<string, unknown>, key: string): boolean | null {
  const value = payload[key]
  return typeof value === 'boolean' ? value : null
}

function isQuestStatus(value: string): value is Quest['status'] {
  return value === 'backlog' || value === 'todo' || value === 'in_progress' || value === 'done'
}

function isQuestPriority(value: string): value is Quest['priority'] {
  return value === 'none' || value === 'low' || value === 'medium' || value === 'high' || value === 'urgent'
}

function isQuestEnergy(value: string): value is NonNullable<Quest['energy_level']> {
  return value === 'low' || value === 'medium' || value === 'high'
}

function payloadQuestFields(payload: Record<string, unknown>): Partial<Quest> {
  const rawFields = payload.fields
  if (!isRecord(rawFields)) {
    return {}
  }

  const fields: Partial<Quest> = {}
  const title = payloadString(rawFields, 'title')
  if (title !== null) fields.title = title
  const description = payloadString(rawFields, 'description')
  if (description !== null || rawFields.description === null) fields.description = description
  const statusValue = payloadString(rawFields, 'status')
  if (statusValue !== null && isQuestStatus(statusValue)) fields.status = statusValue
  const priorityValue = payloadString(rawFields, 'priority')
  if (priorityValue !== null && isQuestPriority(priorityValue)) fields.priority = priorityValue
  const startDate = payloadString(rawFields, 'start_date')
  if (startDate !== null || rawFields.start_date === null) fields.start_date = startDate
  const dueDate = payloadString(rawFields, 'due_date')
  if (dueDate !== null || rawFields.due_date === null) fields.due_date = dueDate
  const category = payloadString(rawFields, 'category')
  if (category !== null || rawFields.category === null) fields.category = category
  const iconEmoji = payloadString(rawFields, 'icon_emoji')
  if (iconEmoji !== null || rawFields.icon_emoji === null) fields.icon_emoji = iconEmoji
  const myDayDate = payloadString(rawFields, 'my_day_date')
  if (myDayDate !== null || rawFields.my_day_date === null) fields.my_day_date = myDayDate
  const estimateMinutes = payloadNumber(rawFields, 'estimate_minutes')
  if (estimateMinutes !== null || rawFields.estimate_minutes === null) fields.estimate_minutes = estimateMinutes
  const energyValue = payloadString(rawFields, 'energy_level')
  if (energyValue !== null && isQuestEnergy(energyValue)) fields.energy_level = energyValue
  if (rawFields.energy_level === null) fields.energy_level = null
  const collectionId = payloadString(rawFields, 'collection_id')
  if (collectionId !== null || rawFields.collection_id === null) fields.collection_id = collectionId
  const isStarred = payloadBoolean(rawFields, 'is_starred')
  if (isStarred !== null) fields.is_starred = isStarred
  return fields
}

function resolveQuestAttachmentUserId(vaultId: string): string {
  const state = useWorkspaceStore.getState()
  const vault = state.vaults.find(item => item.id === vaultId && !item.is_deleted)
  const userId = useAuthStore.getState().user?.id
  if (!userId || !vault || vault.user_id !== userId) {
    throw new Error('Cannot link a quest entity without a resolved user id')
  }
  return userId
}

function tomorrowDueIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0).toISOString()
}

function questProposalAction(
  type: QuestAiProposalAction['type'],
  label: string,
  rationale: string,
  confidence: number,
  payload: Record<string, unknown>,
): QuestAiProposalAction {
  return { type, label, rationale, confidence, payload }
}

function questProposalRank(quest: Quest): number {
  const priorityScore: Record<Quest['priority'], number> = {
    urgent: 0,
    high: 1,
    medium: 2,
    low: 3,
    none: 4,
  }
  return (quest.due_date ? 0 : 6) + (quest.is_starred ? 0 : 2) + priorityScore[quest.priority]
}

function questSignalText(quest: Quest): string {
  return `${quest.title} ${quest.description ?? ''}`.toLowerCase()
}

function suggestQuestCategory(quest: Quest): { category: string; rationale: string; confidence: number } | null {
  const text = questSignalText(quest)
  if (/\b(routine|habit|daily|workout|exercise|journal|meditat)/i.test(text)) {
    return { category: 'Routine', rationale: 'Routine language appears in the title or notes.', confidence: 0.72 }
  }
  if (/\b(meeting|appointment|call|interview|event|session)\b/i.test(text)) {
    return { category: 'Event', rationale: 'Calendar-like wording suggests this belongs with event work.', confidence: 0.7 }
  }
  if (/\b(release|launch|ship|milestone|project|proposal|strategy)\b/i.test(text)) {
    return { category: 'Main Quest', rationale: 'The wording looks like high-leverage project work.', confidence: 0.74 }
  }
  if (/\b(errand|chore|optional|side quest|cleanup)\b/i.test(text)) {
    return { category: 'Side Quest', rationale: 'The wording looks like supporting or optional work.', confidence: 0.68 }
  }
  return null
}

function suggestQuestPriority(quest: Quest): { priority: Quest['priority']; rationale: string; confidence: number } | null {
  const text = questSignalText(quest)
  if (/\b(urgent|asap|blocked|critical|deadline)\b/i.test(text)) {
    return { priority: 'urgent', rationale: 'Urgency language suggests this should be treated as urgent.', confidence: 0.82 }
  }
  if (/\b(important|release|launch|client|review)\b/i.test(text)) {
    return { priority: 'high', rationale: 'Impact language suggests this should be elevated.', confidence: 0.74 }
  }
  return null
}

function reminderBeforeDueIso(dueDate: string): string | null {
  const due = new Date(dueDate)
  if (Number.isNaN(due.getTime())) {
    return null
  }
  return new Date(due.getTime() - 60 * 60 * 1000).toISOString()
}

function buildLocalQuestAiProposals(
  state: QuestState,
  request: { intent: string; vaultId?: string; questId?: string; text?: string },
): QuestAiProposalResponse | null {
  const intent = request.intent.trim().toLowerCase()
  const today = localDateInput()
  const actions: QuestAiProposalAction[] = []
  const quest = request.questId ? state.quests.find((candidate) => candidate.id === request.questId && !candidate.is_deleted) : null
  const resolvedVaultId = request.vaultId ?? quest?.vault_id ?? null
  const resolvedVault = resolvedVaultId
    ? useWorkspaceStore.getState().vaults.find((vault) => vault.id === resolvedVaultId && !vault.is_deleted)
    : null

  if (request.questId && !quest) {
    return {
      summary: 'This quest is stale or deleted. Refresh the Quest list and try again.',
      actions: [],
    }
  }
  if (resolvedVault?.vault_type === 'local') {
    return {
      summary: 'AI suggestions are disabled for local vaults to preserve the local-only privacy boundary.',
      actions: [],
    }
  }
  if (quest?.exclude_from_ai) {
    return {
      summary: 'This quest is excluded from AI suggestions.',
      actions: [],
    }
  }

  if (intent === 'plan_my_day') {
    if (quest) {
      if (quest.status !== 'done' && quest.my_day_date !== today) {
        actions.push(
          questProposalAction(
            'add_my_day',
            'Add to My Day',
            'This quest is still active and can be placed into today\'s focus list.',
            0.86,
            { quest_id: quest.id, my_day_date: today },
          ),
        )
      }
    } else if (request.vaultId) {
      state.quests
        .filter((candidate) => candidate.vault_id === request.vaultId && !candidate.is_deleted && candidate.status !== 'done' && candidate.my_day_date !== today && !candidate.exclude_from_ai)
        .slice()
        .sort((a, b) => {
          const rankDiff = questProposalRank(a) - questProposalRank(b)
          return rankDiff === 0 ? b.updated_at.localeCompare(a.updated_at) : rankDiff
        })
        .slice(0, 5)
        .forEach((candidate) => {
          actions.push(
            questProposalAction(
              'add_my_day',
              `Focus: ${candidate.title}`,
              'Selected from local open quests using due date, priority, and importance.',
              0.78,
              { quest_id: candidate.id, my_day_date: today },
            ),
          )
        })
    }
  } else if (intent === 'break_into_subtasks' && quest) {
    const baseTitle = quest.title.trim()
    actions.push(
      questProposalAction(
        'create_subtask',
        'Clarify the outcome',
        'A clear finish line makes the quest easier to complete.',
        0.82,
        { quest_id: quest.id, title: `Define the done state for ${baseTitle}` },
      ),
      questProposalAction(
        'create_subtask',
        'Do the main work',
        'This captures the central execution step without over-planning.',
        0.76,
        { quest_id: quest.id, title: `Complete the core work for ${baseTitle}` },
      ),
      questProposalAction(
        'create_subtask',
        'Review and close',
        'A final review step reduces unfinished follow-up work.',
        0.74,
        { quest_id: quest.id, title: `Review and close ${baseTitle}` },
      ),
    )
  } else if (intent === 'suggest_schedule' && quest) {
    const fields: Record<string, unknown> = {}
    const suggestedDueDate = quest.due_date ?? tomorrowDueIso()
    if (!quest.due_date) fields.due_date = suggestedDueDate
    if (quest.priority === 'none') {
      fields.priority = suggestQuestPriority(quest)?.priority ?? 'medium'
    }
    if (!quest.energy_level) fields.energy_level = 'medium'
    if (quest.estimate_minutes === null) fields.estimate_minutes = 30
    if (Object.keys(fields).length > 0) {
      actions.push(
        questProposalAction(
          'update_quest',
          'Set a practical schedule',
          'Adds a near-term due date plus moderate effort metadata for planning.',
          0.72,
          { quest_id: quest.id, fields },
        ),
      )
    }
    if (!quest.category) {
      const categorySignal = suggestQuestCategory(quest)
      if (categorySignal) {
        actions.push(
          questProposalAction(
            'suggest_category',
            `Classify as ${categorySignal.category}`,
            categorySignal.rationale,
            categorySignal.confidence,
            { quest_id: quest.id, fields: { category: categorySignal.category } },
          ),
        )
      }
    }
    const hasReminder = state.reminders.some((reminder) => reminder.quest_id === quest.id && !reminder.is_deleted)
    const remindAt = reminderBeforeDueIso(suggestedDueDate)
    if (!hasReminder && remindAt) {
      actions.push(
        questProposalAction(
          'create_reminder',
          'Remind before due time',
          'Adds a one-hour warning before the planned due time.',
          0.76,
          { quest_id: quest.id, remind_at: remindAt, reminder_type: 'notification' },
        ),
      )
    }
  } else if (intent === 'quick_create' && request.vaultId) {
    const title = request.text?.trim()
    if (title) {
      actions.push(
        questProposalAction(
          'create_quest',
          `Create quest: ${title}`,
          'Converted the supplied text into a reviewable quest draft.',
          0.7,
          {
            vault_id: request.vaultId,
            title,
            description: null,
            status: 'todo',
            priority: 'none',
            collection_id: null,
          },
        ),
      )
    }
  } else {
    return null
  }

  return {
    summary: actions.length === 0 ? 'No safe proposals found.' : `${actions.length} reviewable proposal(s) generated.`,
    actions,
    source: 'rules',
  }
}

export const useQuestStore = create<QuestState>((set, get) => ({
  workspaceLoads: {},
  savingQuestIds: [],
  collections: [],
  deletedCollections: [],
  quests: [],
  deletedQuests: [],
  subtasks: [],
  reminders: [],
  attachments: [],
  detailPublications: {},
  activeCollectionId: null,
  activeQuestId: null,
  undoQuestId: null,
  setUndoQuestId: undoQuestId => set({ undoQuestId }),
  statusFilter: null,
  myDayIds: [],
  lastXpEvent: 0,

  // Background consumers share one read; failures belong to this vault's visible state.
  loadQuestWorkspace: (vaultId: string) => {
    const pending = pendingWorkspaceReads.get(vaultId)
    if (pending) return pending
    const guard = workspaceSessionGuard()
    const hasLoaded = get().workspaceLoads[vaultId]?.hasLoaded ?? false
    const running = Promise.resolve().then(async () => {
      try {
        if (pendingWorkspaceReads.get(vaultId) !== running) return
        guard()
        const receipts = [{ applied: false }, { applied: false }, { applied: false }]
        const results = await Promise.allSettled([
          get().loadCollections(vaultId, receipts[0]), get().loadQuestTrash(vaultId, receipts[1]), get().loadQuests(vaultId, receipts[2]),
        ])
        guard()
        if (pendingWorkspaceReads.get(vaultId) !== running) return
        const failures = results.filter(result => result.status === 'rejected')
        const error = failures.length ? 'Could not load tasks, collections, or Trash. Retry to check the saved state.'
          : receipts.some(receipt => !receipt.applied) ? 'Task data changed during loading. Retry to verify the current saved state.' : null
        set(state => ({ workspaceLoads: { ...state.workspaceLoads, [vaultId]: failures.length || receipts.some(receipt => !receipt.applied)
          ? { status: 'error', hasLoaded, error }
          : { status: 'ready', hasLoaded: true, error: null } } }))
      } catch {
        try {
          guard()
          if (pendingWorkspaceReads.get(vaultId) === running) set(state => ({ workspaceLoads: {
            ...state.workspaceLoads, [vaultId]: { status: 'error', hasLoaded, error: 'Could not load tasks, collections, or Trash. Retry to check the saved state.' },
          } }))
        } catch { /* Session retirement is not an error in the next account's workspace. */ }
      } finally {
        if (pendingWorkspaceReads.get(vaultId) === running) pendingWorkspaceReads.delete(vaultId)
      }
    })
    pendingWorkspaceReads.set(vaultId, running)
    set(state => ({ workspaceLoads: { ...state.workspaceLoads, [vaultId]: { status: 'loading', hasLoaded, error: null } } }))
    return running
  },

  loadCollections: async (vaultId: string, receipt?: QuestReadReceipt) => {
    const guard = workspaceSessionGuard()
    const current = collectionReads.begin(vaultId, () => get().collections.filter(row => row.vault_id === vaultId))
    let collections: QuestCollection[]
    try { collections = await invoke<QuestCollection[]>('get_quest_collections', { vaultId }) }
    catch (failure) { guard(); if (current()) throw failure; return }
    guard()
    if (!current()) return

    set((state) => {
      const collectionsFromOtherVaults = state.collections.filter((collection) => collection.vault_id !== vaultId)
      const nextCollections = [...collectionsFromOtherVaults, ...collections]
      const activeCollectionStillExists = nextCollections.some((collection) => collection.id === state.activeCollectionId)

      return {
        collections: nextCollections,
        activeCollectionId: useWorkspaceStore.getState().activeVaultId !== vaultId || activeCollectionStillExists ? state.activeCollectionId : null,
      }
    })
    if (receipt) receipt.applied = true
  },

  loadQuests: async (vaultId: string, receipt?: QuestReadReceipt) => {
    const guard = workspaceSessionGuard()
    const current = questReads.begin(vaultId, () => get().quests.filter(quest => quest.vault_id === vaultId))
    let quests: Quest[]
    try { quests = await invoke<Quest[]>('get_quests', { vaultId }) }
    catch (failure) { guard(); if (current()) throw failure; return }
    guard()
    if (!current()) return

    set((state) => {
      const questsFromOtherVaults = state.quests.filter((quest) => quest.vault_id !== vaultId)
      const nextQuests = [...questsFromOtherVaults, ...quests]
      const activeQuestStillExists = nextQuests.some((quest) => quest.id === state.activeQuestId)

      return {
        quests: nextQuests,
        myDayIds: myDayIdsForQuests(nextQuests),
        activeQuestId: useWorkspaceStore.getState().activeVaultId !== vaultId || activeQuestStillExists ? state.activeQuestId : null,
      }
    })
    if (receipt) receipt.applied = true
  },

  loadQuestTrash: async (vaultId: string, receipt?: QuestReadReceipt) => {
    const guard = workspaceSessionGuard()
    const current = trashReads.begin(vaultId, () => [
      ...get().deletedCollections.filter(row => row.vault_id === vaultId),
      ...get().deletedQuests.filter(row => row.vault_id === vaultId),
    ])
    let rows: [QuestCollection[], Quest[]]
    try { rows = await Promise.all([
      invoke<QuestCollection[]>('get_deleted_quest_collections', { vaultId }),
      invoke<Quest[]>('get_deleted_quests', { vaultId }),
    ]) }
    catch (failure) { guard(); if (current()) throw failure; return }
    guard()
    if (!current()) return
    const [deletedCollections, deletedQuests] = rows

    set((state) => {
      const deletedCollectionsFromOtherVaults = state.deletedCollections.filter((collection) => collection.vault_id !== vaultId)
      const deletedQuestsFromOtherVaults = state.deletedQuests.filter((quest) => quest.vault_id !== vaultId)
      return {
        deletedCollections: [...deletedCollectionsFromOtherVaults, ...deletedCollections],
        deletedQuests: [...deletedQuestsFromOtherVaults, ...deletedQuests],
      }
    })
    if (receipt) receipt.applied = true
  },

  loadQuestDetails: async (questId: string) => {
    const guard = workspaceSessionGuard()
    const version = (detailReadVersions.get(questId) ?? 0) + 1
    detailReadVersions.set(questId, version)
    const [subtasks, reminders, attachments] = (await Promise.all([
      invoke('get_quest_subtasks', { questId: questId }),
      invoke('get_quest_reminders', { questId: questId }),
      invoke('get_quest_attachments', { questId: questId }),
    ])) as [QuestSubtask[], QuestReminder[], QuestAttachment[]]

    guard()
    if (detailReadVersions.get(questId) !== version) return
    if (get().deletedQuests.some(quest => quest.id === questId && quest.is_deleted)) return

    set((state) => {
      const subtasksForOtherQuests = state.subtasks.filter((subtask) => subtask.quest_id !== questId)
      const remindersForOtherQuests = state.reminders.filter((reminder) => reminder.quest_id !== questId)
      const attachmentsForOtherQuests = state.attachments.filter((attachment) => attachment.quest_id !== questId)

      return {
        subtasks: [...subtasksForOtherQuests, ...subtasks],
        reminders: [...remindersForOtherQuests, ...reminders],
        attachments: [...attachmentsForOtherQuests, ...attachments.map(normalizeQuestAttachment)],
        detailPublications: { ...state.detailPublications, [questId]: version },
      }
    })
  },

  setActiveCollectionId: (collectionId: string | null) => {
    set({ activeCollectionId: collectionId })
  },

  setActiveQuestId: (questId: string | null) => {
    set({ activeQuestId: questId })
  },

  setStatusFilter: (status: string | null) => {
    set({ statusFilter: status })
  },

  createCollection: async (vaultId: string, name: string, attempt?: object, identity?: CollectionFormIdentity) => {
    const guard = workspaceSessionGuard()
    name = collectionNameInput(name)
    const previousState = get()
    const timestamp = nowIso()
    const orderingIndex = nextRank(
      previousState.collections
        .filter((collection) => collection.vault_id === vaultId)
        .map((collection) => collection.ordering_index),
    )

    const collection: QuestCollection = {
      id: identity?.id ?? crypto.randomUUID(),
      vault_id: vaultId,
      name,
      icon_emoji: null,
      color: null,
      ordering_index: identity?.orderingIndex ?? orderingIndex,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: identity?.createdAt ?? timestamp,
      updated_at: timestamp,
    }

    const saved = await saveCollection('create_quest_collection', collection, null, JSON.stringify(['create', vaultId, name]), attempt)
    guard()
    set(state => acknowledgedCollection(state, saved))
    return saved.id
  },

  renameCollection: async (collectionId: string, name: string, attempt?: object, baseline?: QuestCollection) => {
    const guard = workspaceSessionGuard()
    name = collectionNameInput(name)
    const previousState = get()
    const currentCollection = (attempt ? pendingCollectionAttempts.get(attempt)?.baseline : undefined)
      ?? baseline
      ?? previousState.collections.find((collection) => collection.id === collectionId)
    if (!currentCollection) {
      throw new Error(`Quest collection ${collectionId} not found`)
    }
    if (currentCollection.id !== collectionId || currentCollection.is_deleted) throw new Error('Review the original collection before renaming it.')

    const updatedCollection: QuestCollection = {
      ...currentCollection,
      name,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    const saved = await saveCollection('update_quest_collection', updatedCollection, currentCollection, JSON.stringify(['rename', collectionId, name]), attempt)
    guard()
    set(state => acknowledgedCollection(state, saved))
  },

  deleteCollection: async (collectionId: string, attempt?: object) => {
    const guard = workspaceSessionGuard()
    const previousState = get()
    if (!isDesktop()) {
      const active = previousState.collections.find(collection => collection.id === collectionId)
      const acknowledged = previousState.deletedCollections.find(collection => collection.id === collectionId)
      const collection = active ?? acknowledged
      if (!collection) throw new Error('This collection is unavailable. Refresh the workspace.')
      if (active) {
        // The server detaches tasks in the same transaction. Do not replay stale
        // task payloads as independent writes after its acknowledgment.
        await invoke('delete_quest_collection', { collectionId, hlc: generateHlc() })
        guard()
        set(state => ({
          collections: state.collections.filter(item => item.id !== collectionId),
          deletedCollections: [...state.deletedCollections.filter(item => item.id !== collectionId), { ...collection, is_deleted: true }],
          quests: state.quests.map(item => item.collection_id === collectionId ? { ...item, collection_id: null } : item),
          deletedQuests: state.deletedQuests.map(item => item.collection_id === collectionId ? { ...item, collection_id: null } : item),
          activeCollectionId: state.activeCollectionId === collectionId ? null : state.activeCollectionId,
        }))
      }
      invalidateBrowserEntities()
      try {
        await Promise.all([get().loadCollections(collection.vault_id), get().loadQuests(collection.vault_id), get().loadQuestTrash(collection.vault_id)])
        guard()
      } catch (error) {
        guard()
        // The tombstone records acknowledgment for a refresh-only retry. Never
        // roll back a committed deletion or silently label failed reads as empty.
        throw new CollectionRefreshRequiredError(error)
      }
      return
    }
    const collection = [...previousState.collections, ...previousState.deletedCollections].find(item => item.id === collectionId)
    if (!collection) throw new Error('This collection is unavailable. Refresh the workspace.')
    const saved = await deleteNativeCollection(collection, attempt ?? {})
    guard()
    // SQLite owns detachment and queue ordering. Publish its versions, never
    // replay captured task snapshots as independent mutations.
    generateHlc(saved.collection.hlc_timestamp)
    set(state => {
      const collections = acknowledgedCollection(state, saved.collection)
      const acknowledged = new Map(saved.quests.map(row => [row.id, row]))
      const current = new Map([...state.quests, ...state.deletedQuests].map(row => [row.id, row]))
      const merged = [...current.values()].map(row => {
        const replacement = acknowledged.get(row.id)
        return replacement && replacement.vault_id === row.vault_id && replacement.hlc_timestamp >= row.hlc_timestamp
          ? replacement : row
      })
      const quests = merged.filter(row => !row.is_deleted)
      return {
        ...collections,
        quests,
        deletedQuests: merged.filter(row => row.is_deleted),
        myDayIds: myDayIdsForQuests(quests),
        activeCollectionId: state.activeCollectionId === collectionId
          && !(collections.collections ?? state.collections).some(row => row.id === collectionId)
          ? null : state.activeCollectionId,
      }
    })
  },

  restoreCollection: async (collectionId: string, attempt?: object) => {
    const guard = workspaceSessionGuard()
    const previousState = get()
    const currentCollection = (attempt ? pendingCollectionAttempts.get(attempt)?.baseline : undefined)
      ?? previousState.deletedCollections.find((collection) => collection.id === collectionId)
    if (!currentCollection) {
      throw new Error(`Deleted quest collection ${collectionId} not found`)
    }

    const restoredCollection: QuestCollection = {
      ...currentCollection,
      is_deleted: false,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    const saved = await saveCollection('update_quest_collection', restoredCollection, currentCollection, JSON.stringify(['restore', collectionId]), attempt)
    guard()
    set(state => acknowledgedCollection(state, saved))
  },

  createQuest: async (
    vaultId: string,
    title: string,
    status: string,
    collectionId: string | null,
    description: string | null = null,
    options: CreateQuestOptions = {},
  ) => {
    const { attempt, ...fields } = options
    const signature = JSON.stringify([vaultId, title, status, collectionId, description, fields])
    const pending = attempt ? pendingQuestAttempts.get(attempt) : undefined
    if (pending) {
      pending.guard()
      if (pending.signature !== signature) throw new Error('Retry the original task unchanged, or review its recovery draft before starting another attempt.')
      if (pending.acknowledged) return pending.value.id
      if (pending.running) return pending.running
    }
    if (!pending && options.rrule !== undefined && options.rrule !== null) questRecurrenceParts(options.rrule)
    const guard = pending?.guard ?? workspaceSessionGuard()
    guard()
    const previousState = get()
    const timestamp = nowIso()
    const orderingIndex = nextRank(
      previousState.quests
        .filter((quest) => quest.vault_id === vaultId && quest.status === status && quest.collection_id === collectionId)
        .map((quest) => quest.ordering_index),
    )

    const quest: Quest = pending?.value ?? {
      id: options.captureIdentity?.id ?? crypto.randomUUID(),
      vault_id: vaultId,
      collection_id: collectionId,
      title,
      description,
      status: status as Quest['status'],
      priority: options.priority ?? 'none',
      start_date: options.startDate ?? null,
      due_date: options.dueDate ?? null,
      category: options.category ?? null,
      icon_emoji: options.iconEmoji ?? null,
      my_day_date: options.myDayDate ?? (options.addToMyDay ? localDateInput() : null),
      estimate_minutes: options.estimateMinutes ?? null,
      energy_level: options.energyLevel ?? null,
      completed_at: status === 'done' ? timestamp : null,
      ordering_index: orderingIndex,
      is_pinned: false,
      is_starred: options.isStarred ?? false,
      rrule: options.rrule ?? null,
      exclude_from_ai: false,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: options.captureIdentity?.createdAt ?? timestamp,
      updated_at: timestamp,
    }
    const owned = pending ?? { signature, value: quest, guard, acknowledged: false, running: null }
    if (attempt) pendingQuestAttempts.set(attempt, owned)
    const existing = previousState.quests.find(item => item.id === quest.id)
    if (isDesktop() && existing && existing.hlc_timestamp !== quest.hlc_timestamp) {
      throw new Error('The task changed after submission. Review its saved version instead of replaying creation.')
    }
    const nextQuests = existing ? previousState.quests : [...previousState.quests, quest]
    const nextMyDayIds = myDayIdsForQuests(nextQuests)

    set({
      quests: nextQuests,
      myDayIds: nextMyDayIds,
      activeQuestId: pending || options.openAfterCreate === false ? previousState.activeQuestId : quest.id,
    })

    const save = async () => {
      try {
        guard()
        let savedQuest: Quest | undefined
        if (!isDesktop() && options.captureIdentity) {
          const reminder: QuestReminder | null = options.captureReminderAt ? {
            id: options.captureIdentity.reminderId, quest_id: quest.id, remind_at: options.captureReminderAt,
            reminder_type: 'notification', is_triggered: false, is_deleted: false,
            hlc_timestamp: quest.hlc_timestamp, created_at: quest.created_at, updated_at: quest.updated_at,
          } : null
          const saved = await invoke<{ quest?: Quest; reminder?: QuestReminder | null } | undefined>('apply_quest_capture', { quest, reminder, operationId: options.captureIdentity.operationId })
          guard()
          savedQuest = saved?.quest
          if (reminder) {
            const acknowledgedReminder = saved?.reminder?.id === reminder.id ? saved.reminder : reminder
            set(state => ({ reminders: [...state.reminders.filter(item => item.id !== reminder.id), acknowledgedReminder] }))
          }
        } else savedQuest = await invoke<Quest | undefined>('create_quest', { quest })
        guard()
        if (!isDesktop() && savedQuest?.id === quest.id && savedQuest.vault_id === quest.vault_id && typeof savedQuest.hlc_timestamp === 'string') {
          const acknowledged = savedQuest
          set(state => {
            const current = state.quests.find(item => item.id === quest.id)
            if (current && current.hlc_timestamp !== quest.hlc_timestamp) return state
            const quests = [...state.quests.filter(item => item.id !== quest.id), acknowledged]
            return { quests, myDayIds: myDayIdsForQuests(quests) }
          })
        }
        owned.acknowledged = true
        return quest.id
      } catch (error) {
        try { guard() } catch { throw error }
        set(state => {
          const current = state.quests.find(item => item.id === quest.id)
          if (existing || current?.hlc_timestamp !== quest.hlc_timestamp) return state
          const quests = state.quests.filter(item => item.id !== quest.id)
          return {
            quests,
            myDayIds: myDayIdsForQuests(quests),
            activeQuestId: state.activeQuestId === quest.id ? previousState.activeQuestId : state.activeQuestId,
          }
        })
        throw error
      } finally { owned.running = null }
    }
    owned.running = save()
    return owned.running
  },

  updateQuest: async (quest: Quest, baseline?: Quest, sourceDraft?: RecoveryDraft) => {
    const guard = workspaceSessionGuard()
    const previousState = get()
    const currentQuest = previousState.quests.find((existingQuest) => existingQuest.id === quest.id)
    if (!currentQuest) {
      throw new Error(`Quest ${quest.id} not found`)
    }
    if (!isDesktop() && currentQuest.status === 'done' && quest.status !== 'done') {
      set({ undoQuestId: quest.id })
      throw new Error('Review Undo completion before reopening this task. Other edits were not saved.')
    }
    if (baseline && (baseline.id !== quest.id || baseline.vault_id !== quest.vault_id || baseline.is_deleted
      || currentQuest.is_deleted || baseline.status !== quest.status || baseline.status !== currentQuest.status)) {
      throw new Error('Reopen this task before saving its detail changes.')
    }

    if (quest.rrule !== null && quest.rrule !== currentQuest.rrule) questRecurrenceParts(quest.rrule)

    const updatedQuest: Quest = {
      ...quest,
      completed_at: currentQuest.status !== 'done' && quest.status === 'done' ? nowIso()
        : currentQuest.status === 'done' && quest.status !== 'done' ? null : quest.completed_at,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }
    const shouldCreateNextOccurrence = currentQuest.status !== 'done' && updatedQuest.status === 'done'
    // Validate the next occurrence before saving completion; malformed rules retain the task.
    if (shouldCreateNextOccurrence) getNextRecurringOccurrence(updatedQuest)

    if (shouldCreateNextOccurrence && !isDesktop()) {
      const result = await completeBrowserQuest(currentQuest, updatedQuest)
      guard()
      await get().loadQuests(currentQuest.vault_id)
      guard()
      if (result.cleanupWarning) throw new Error(result.cleanupWarning)
      return get().quests.find(item => item.id === quest.id) ?? updatedQuest
    }

    if (shouldCreateNextOccurrence) {
      await completeNativeQuest(currentQuest, updatedQuest, previousState.quests, guard)
      guard()
      await get().loadQuests(currentQuest.vault_id)
      guard()
      if (get().activeQuestId === currentQuest.id) await get().loadQuestDetails(currentQuest.id)
      return get().quests.find(item => item.id === quest.id) ?? updatedQuest
    }

    const nextQuests = previousState.quests.map((existingQuest) => (existingQuest.id === updatedQuest.id ? updatedQuest : existingQuest))

    set({
      quests: nextQuests,
      myDayIds: myDayIdsForQuests(nextQuests),
    })

    try {
      const saved = await invoke<Quest | undefined>('update_quest', { quest: updatedQuest,
        ...(!isDesktop() && baseline ? { baseline, ...(sourceDraft ? { sourceDraft } : {}) } : {}) })
      guard()
      const acknowledged = saved?.id === updatedQuest.id && saved.vault_id === updatedQuest.vault_id && typeof saved.hlc_timestamp === 'string'
        ? saved : updatedQuest
      set(state => {
        if (state.quests.find(item => item.id === updatedQuest.id)?.hlc_timestamp !== updatedQuest.hlc_timestamp) return state
        const quests = state.quests.map(item => item.id === acknowledged.id ? acknowledged : item)
        return { quests, myDayIds: myDayIdsForQuests(quests) }
      })
      return acknowledged
    } catch (error) {
      guard()
      set(state => {
        const failed = state.quests.find(existing => existing.id === updatedQuest.id)
        if (failed?.hlc_timestamp !== updatedQuest.hlc_timestamp) return state
        const quests = state.quests.map(existing => existing.id === currentQuest.id ? currentQuest : existing)
        return { quests, myDayIds: myDayIdsForQuests(quests) }
      })
      throw error
    }
  },

  deleteQuest: async (questId: string) => {
    const guard = workspaceSessionGuard()
    const previousState = get()
    const deletedQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!deletedQuest) return
    const hlc = generateHlc(deletedQuest.hlc_timestamp)
    const timestamp = nowIso()

    set({
      ...previousState,
      quests: previousState.quests.filter((quest) => quest.id !== questId),
      deletedQuests: deletedQuest
        ? [
            ...previousState.deletedQuests,
            {
              ...deletedQuest,
              is_deleted: true,
              hlc_timestamp: hlc,
              updated_at: timestamp,
            },
          ]
        : previousState.deletedQuests,
      subtasks: previousState.subtasks.filter((subtask) => subtask.quest_id !== questId),
      reminders: previousState.reminders.filter((reminder) => reminder.quest_id !== questId),
      attachments: previousState.attachments.filter((attachment) => attachment.quest_id !== questId),
      myDayIds: previousState.myDayIds.filter((id) => id !== questId),
      activeQuestId: previousState.activeQuestId === questId ? null : previousState.activeQuestId,
    })

    try {
      const saved = await invoke<Quest | undefined>('delete_quest', { questId: questId, hlc })
      guard()
      if (!isDesktop() && saved?.id === questId && saved.vault_id === deletedQuest.vault_id
        && saved.is_deleted && typeof saved.hlc_timestamp === 'string') {
        set(state => {
          if (state.deletedQuests.find(row => row.id === questId)?.hlc_timestamp !== hlc
            || state.quests.some(row => row.id === questId)) return state
          return { deletedQuests: state.deletedQuests.map(row => row.id === questId ? saved : row) }
        })
      }
      if (isDesktop()) await apiRequest<void>(
        `/quests/${questId}`,
        { method: 'DELETE' },
        'Quest delete request',
      ).catch(() => undefined)
      guard()
    } catch (error) {
      guard()
      set(state => {
        const tombstone = state.deletedQuests.find(item => item.id === questId)
        if (tombstone?.hlc_timestamp !== hlc || state.quests.some(item => item.id === questId)) return state
        const quests = [...state.quests, deletedQuest]
        const mergeChildren = <T extends { id: string; quest_id: string }>(current: T[], original: T[]) => [
          ...current,
          ...original.filter(item => item.quest_id === questId && !current.some(existing => existing.id === item.id)),
        ]
        return {
          quests,
          deletedQuests: state.deletedQuests.filter(item => item.id !== questId),
          subtasks: mergeChildren(state.subtasks, previousState.subtasks),
          reminders: mergeChildren(state.reminders, previousState.reminders),
          attachments: mergeChildren(state.attachments, previousState.attachments),
          myDayIds: myDayIdsForQuests(quests),
        }
      })
      throw error
    }
  },

  skipQuestOccurrence: async (questId: string) => {
    const currentQuest = get().quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const nextOccurrence = getNextRecurringOccurrence(currentQuest)
    if (!nextOccurrence) {
      throw new Error('Quest does not have a skippable recurring occurrence')
    }

    await get().updateQuest({
      ...currentQuest,
      due_date: nextOccurrence.dueDate,
      rrule: nextOccurrence.rrule,
      completed_at: null,
      status: currentQuest.status,
    })
  },

  restoreQuest: async (questId: string, attempt?: object) => {
    const previousState = get()
    const previous = attempt ? pendingQuestRestores.get(attempt) : undefined
    const currentQuest = previous?.baseline ?? previousState.deletedQuests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Deleted quest ${questId} not found`)
    }

    const restoredQuest: Quest = previous?.value ?? {
      ...currentQuest,
      collection_id: previousState.collections.some(row => row.id === currentQuest.collection_id
        && row.vault_id === currentQuest.vault_id && !row.is_deleted) ? currentQuest.collection_id : null,
      is_deleted: false,
      hlc_timestamp: generateHlc(currentQuest.hlc_timestamp),
      updated_at: nowIso(),
    }
    const owned = previous ?? { value: structuredClone(restoredQuest), baseline: structuredClone(currentQuest),
      guard: workspaceSessionGuard(), selectionVault: useWorkspaceStore.getState().activeVaultId, saved: null, running: null }
    owned.guard()
    if (owned.value.id !== questId) throw new Error('Retry the original task restoration unchanged.')
    if (attempt) pendingQuestRestores.set(attempt, owned)
    const running = owned.running ?? (owned.saved ? Promise.resolve(owned.saved)
      : invoke<Quest | undefined>('update_quest', { quest: owned.value, baseline: owned.baseline, restoring: true })
        .then(saved => { owned.guard(); owned.saved = saved ?? owned.value; return owned.saved }))
    owned.running = running
    try {
      const saved = await running
      owned.guard()
      if (useWorkspaceStore.getState().activeVaultId !== owned.selectionVault) return
      set(state => {
        if ([...state.quests, ...state.deletedQuests].some(row => row.id === questId && row.hlc_timestamp > saved.hlc_timestamp)) return state
        const quests = [...state.quests.filter(row => row.id !== questId), saved]
        return { quests, deletedQuests: state.deletedQuests.filter(row => row.id !== questId),
          myDayIds: myDayIdsForQuests(quests) }
      })
    } finally { if (owned.running === running) owned.running = null }
  },

  moveQuestToStatus: async (questId: string, newStatus: string, newOrderingIndex: string) => {
    const currentQuest = get().quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    await get().updateQuest({
      ...currentQuest,
      status: newStatus as Quest['status'],
      ordering_index: newOrderingIndex,
    })
  },

  addSubtask: async (questId: string, title: string, attempt?: object, identity?: QuestStepIdentity) => {
    title = title.trim()
    if (!title) throw new Error('Enter a step title.')
    const previousState = get()
    const timestamp = nowIso()
    const pending = attempt ? pendingSubtaskAttempts.get(attempt) : undefined
    const orderingIndex = pending?.value.ordering_index ?? identity?.orderingIndex ?? nextRank(
      previousState.subtasks
        .filter((subtask) => subtask.quest_id === questId)
        .map((subtask) => subtask.ordering_index),
    )

    const subtask: QuestSubtask = pending?.value ?? {
      id: identity?.id ?? crypto.randomUUID(),
      quest_id: questId,
      title,
      is_completed: false,
      ordering_index: identity?.orderingIndex ?? orderingIndex,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: identity?.createdAt ?? timestamp,
      updated_at: timestamp,
    }
    await saveStep(subtask, null, JSON.stringify(['create', questId, title, identity ?? null]), () => get().loadQuestDetails(questId), attempt)
  },

  reorderSubtask: async (subtaskId, updates, attempt) => {
    const previousState = get()
    const pending = attempt ? pendingSubtaskAttempts.get(attempt) : undefined
    const signature = JSON.stringify(['reorder', subtaskId, updates.beforeSubtaskId ?? null, updates.afterSubtaskId ?? null])
    if (pending) {
      await saveStep(pending.value, pending.baseline, signature, () => get().loadQuestDetails(pending.value.quest_id), attempt)
      return
    }
    const currentSubtask = previousState.subtasks.find((subtask) => subtask.id === subtaskId)
    if (!currentSubtask) {
      throw new Error(`Quest subtask ${subtaskId} not found`)
    }

    const beforeSubtask = updates.beforeSubtaskId
      ? previousState.subtasks.find((subtask) => subtask.id === updates.beforeSubtaskId)
      : null
    const afterSubtask = updates.afterSubtaskId
      ? previousState.subtasks.find((subtask) => subtask.id === updates.afterSubtaskId)
      : null
    if (updates.beforeSubtaskId && !beforeSubtask || updates.afterSubtaskId && !afterSubtask) {
      throw new Error('A neighboring step is unavailable. Refresh the task before reordering.')
    }
    if ([beforeSubtask, afterSubtask].some(row => row && (row.quest_id !== currentSubtask.quest_id || row.id === subtaskId))) {
      throw new Error('Reorder steps within the same task.')
    }
    const updatedSubtask: QuestSubtask = {
      ...currentSubtask,
      ordering_index: rankForNeighbors(beforeSubtask?.ordering_index ?? null, afterSubtask?.ordering_index ?? null),
      hlc_timestamp: generateHlc(currentSubtask.hlc_timestamp),
      updated_at: nowIso(),
    }

    await saveStep(updatedSubtask, currentSubtask, signature,
      () => get().loadQuestDetails(currentSubtask.quest_id), attempt)
  },

  toggleSubtask: async (subtaskId: string, attempt?: object) => {
    const previousState = get()
    const pending = attempt ? pendingSubtaskAttempts.get(attempt) : undefined
    const currentSubtask = pending?.baseline ?? previousState.subtasks.find((subtask) => subtask.id === subtaskId)
    if (!currentSubtask) {
      throw new Error(`Quest subtask ${subtaskId} not found`)
    }

    const updatedSubtask: QuestSubtask = {
      ...currentSubtask,
      is_completed: !currentSubtask.is_completed,
      hlc_timestamp: generateHlc(currentSubtask.hlc_timestamp),
      updated_at: nowIso(),
    }

    await saveStep(pending?.value ?? updatedSubtask, currentSubtask, JSON.stringify(['toggle', subtaskId]),
      () => get().loadQuestDetails(currentSubtask.quest_id), attempt)
  },

  deleteSubtask: async (subtaskId: string, attempt?: object) => {
    const pending = attempt ? pendingSubtaskAttempts.get(attempt) : undefined
    const current = pending?.baseline ?? get().subtasks.find(row => row.id === subtaskId)
    if (!current) throw new Error('This step is unavailable. Refresh the task.')
    const value = pending?.value ?? { ...current, is_deleted: true, updated_at: nowIso(), hlc_timestamp: generateHlc(current.hlc_timestamp) }
    await saveStep(value, current, JSON.stringify(['delete', subtaskId]), () => get().loadQuestDetails(current.quest_id), attempt, true)
  },

  addReminder: async (questId: string, remindAt: string, attempt?: object) => {
    const pending = attempt ? pendingReminderAttempts.get(attempt) : undefined
    if (pending) {
      pending.guard()
      if (pending.value.quest_id !== questId || pending.value.remind_at !== remindAt) throw new Error('Retry the original reminder unchanged, or review its recovery draft.')
      if (pending.acknowledged) return
      if (pending.running) return pending.running
    }
    const guard = pending?.guard ?? workspaceSessionGuard()
    guard()
    const previousState = get()
    if (!previousState.quests.some(row => row.id === questId && !row.is_deleted)) {
      throw new Error('This task is unavailable. Restore it through Trash first.')
    }
    const timestamp = nowIso()
    const reminder: QuestReminder = pending?.value ?? {
      id: crypto.randomUUID(),
      quest_id: questId,
      remind_at: remindAt,
      reminder_type: 'notification',
      is_triggered: false,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }
    const owned = pending ?? { value: reminder, guard, acknowledged: false, running: null }
    if (attempt) pendingReminderAttempts.set(attempt, owned)
    const existing = previousState.reminders.find(item => item.id === reminder.id)
    if (isDesktop() && existing && existing.hlc_timestamp !== reminder.hlc_timestamp) {
      throw new Error('The reminder changed after submission. Review its saved version instead of replaying creation.')
    }

    detailReadVersions.set(questId, (detailReadVersions.get(questId) ?? 0) + 1)
    set({
      reminders: existing ? previousState.reminders : [...previousState.reminders, reminder],
    })

    const save = async () => {
      try {
        guard()
        const saved = await invoke<QuestReminder | undefined>('upsert_quest_reminder', { reminder, creating: true })
        guard()
        detailReadVersions.set(questId, (detailReadVersions.get(questId) ?? 0) + 1)
        if (saved?.id === reminder.id && saved.quest_id === reminder.quest_id && typeof saved.hlc_timestamp === 'string') {
          set(state => {
            if (!state.quests.some(row => row.id === questId && !row.is_deleted)) return {}
            const current = state.reminders.find(row => row.id === reminder.id)
            if (current && current.hlc_timestamp !== reminder.hlc_timestamp) return {}
            return { reminders: current ? state.reminders.map(row => row.id === reminder.id ? saved : row) : [...state.reminders, saved] }
          })
        }
        owned.acknowledged = true
      } catch (error) {
        try { guard() } catch { throw error }
        if (!existing) set(state => ({ reminders: state.reminders.filter(item => item.id !== reminder.id || item.hlc_timestamp !== reminder.hlc_timestamp) }))
        throw error
      }
      await useNotificationStore.getState().fetchNotifications().catch(() => undefined)
    }
    owned.running = save().finally(() => { owned.running = null })
    return owned.running
  },

  deleteReminder: async (reminderId, attempt = {}) => {
    const previous = pendingReminderDeletes.get(attempt)
    const baseline = previous?.baseline ?? get().reminders.find(row => row.id === reminderId && !row.is_deleted)
    if (!baseline) throw new Error('This reminder is unavailable. Refresh the task.')
    const owned = previous ?? { baseline: structuredClone(baseline), hlc: generateHlc(baseline.hlc_timestamp),
      guard: workspaceSessionGuard(), acknowledged: false, running: null }
    owned.guard()
    if (owned.baseline.id !== reminderId) throw new Error('Retry the original reminder deletion unchanged.')
    if (owned.running) return owned.running
    pendingReminderDeletes.set(attempt, owned)
    const running = (async () => {
      if (!owned.acknowledged) {
        if (!get().quests.some(row => row.id === baseline.quest_id && !row.is_deleted)) throw new Error('This task is unavailable. Restore it through Trash first.')
        const current = get().reminders.find(row => row.id === reminderId)
        if (isDesktop() && current && current.hlc_timestamp !== owned.baseline.hlc_timestamp) {
          throw new Error('This reminder changed after submission. Review its saved version instead of replaying deletion.')
        }
        detailReadVersions.set(baseline.quest_id, (detailReadVersions.get(baseline.quest_id) ?? 0) + 1)
        await invoke('delete_quest_reminder', { reminderId, hlc: owned.hlc, baseline: owned.baseline })
        owned.guard(); owned.acknowledged = true
      }
      try {
        if (!isDesktop()) invalidateBrowserEntities()
        await get().loadQuestDetails(baseline.quest_id); owned.guard()
      } catch (error) {
        owned.guard()
        throw new ReminderRefreshRequiredError(error)
      }
      await useNotificationStore.getState().fetchNotifications().catch(() => undefined)
      owned.guard()
    })()
    owned.running = running
    try { await running } finally { if (owned.running === running) owned.running = null }
  },

  toggleMyDay: async (questId: string) => {
    const state = get()
    await get().setQuestMyDay(questId, !state.myDayIds.includes(questId))
  },

  reorderQuest: async (questId, updates) => {
    const destination = (value: string | null | undefined) => ({ provided: value !== undefined, value: value ?? null })
    await saveQuestRowAction(questId, JSON.stringify({ action: 'reorder', status: updates.status ?? null,
      collection: destination(updates.collectionId), before: destination(updates.beforeQuestId), after: destination(updates.afterQuestId) }), currentQuest => {
      const status = updates.status ?? currentQuest.status
      const collectionId = updates.collectionId !== undefined ? updates.collectionId : currentQuest.collection_id
      if (collectionId && !get().collections.some(row => row.id === collectionId && row.vault_id === currentQuest.vault_id && !row.is_deleted)) {
        throw new Error('This destination collection is unavailable. Refresh the original vault.')
      }
      const neighbor = (id: string | null | undefined) => {
        if (!id) return null
        const row = get().quests.find(item => item.id === id && item.id !== questId && !item.is_deleted
          && item.vault_id === currentQuest.vault_id && item.status === status && item.collection_id === collectionId)
        if (!row) throw new Error('The reorder destination changed. Review its saved order before moving the task.')
        return row
      }
      const before = neighbor(updates.beforeQuestId), after = neighbor(updates.afterQuestId)
      if (before && after && before.ordering_index >= after.ordering_index) throw new Error('The reorder destination changed. Refresh its order.')
      const value = { ...currentQuest, status, collection_id: collectionId,
        ordering_index: updates.beforeQuestId !== undefined || updates.afterQuestId !== undefined
          ? rankForNeighbors(before?.ordering_index ?? null, after?.ordering_index ?? null) : currentQuest.ordering_index,
        completed_at: status === 'done' ? currentQuest.completed_at ?? nowIso() : null,
        updated_at: nowIso(), hlc_timestamp: generateHlc(currentQuest.hlc_timestamp) }
      if (currentQuest.status !== 'done' && status === 'done') getNextRecurringOccurrence(value)
      return value
    })
  },

  linkQuestEntity: async (questId, targetType, targetId, title, attempt, linkRevisions, identity) => {
    const signature = JSON.stringify(['link', questId, targetType, targetId, title, linkRevisions ?? null, identity ?? null])
    const pending = attempt ? pendingAttachmentAttempts.get(attempt) : undefined
    if (pending) return saveAttachment(pending.value, pending.baseline, signature, () => get().loadQuestDetails(questId), attempt)
    workspaceSessionGuard()()
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId && !quest.is_deleted)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const storageKey = buildQuestLinkStorageKey(targetType, targetId)
    const existingAttachment = identity ? undefined : previousState.attachments.find(
      (attachment) => attachment.quest_id === questId && attachment.storage_key === storageKey && !attachment.is_deleted,
    )
    const timestamp = nowIso()
    const attachment: QuestAttachment = normalizeQuestAttachment({
      id: identity?.id ?? existingAttachment?.id ?? crypto.randomUUID(),
      quest_id: questId,
      user_id: resolveQuestAttachmentUserId(currentQuest.vault_id),
      filename: title.trim() || 'Untitled link',
      mime_type: QUEST_LINK_MIME_TYPE,
      size_bytes: 0,
      storage_key: storageKey,
      upload_status: QUEST_LINK_UPLOAD_STATUS,
      hlc_timestamp: generateHlc(existingAttachment?.hlc_timestamp),
      is_deleted: false,
      created_at: identity?.createdAt ?? existingAttachment?.created_at ?? timestamp,
      updated_at: timestamp,
      is_link: true,
      linked_entity_type: targetType,
      linked_entity_id: targetId,
      linked_entity_title: title.trim() || 'Untitled link',
    })

    await saveAttachment(attachment, existingAttachment ?? null, signature, () => get().loadQuestDetails(questId), attempt,
      false, existingAttachment ? undefined : linkRevisions)
  },

  uploadQuestAttachment: async (questId, file, signal) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest || currentQuest.is_deleted) {
      throw new Error(`Quest ${questId} not found`)
    }

    const vault = useWorkspaceStore.getState().vaults.find(item => item.id === currentQuest.vault_id)
    if (vault?.vault_type === 'local') throw new Error('Cloud file uploads are unavailable in local vaults.')
    let uploadedAttachment = normalizeQuestAttachment(await uploadQuestFile<QuestAttachment>(questId, file, fileMimeType(file), signal))
    if (!get().quests.some(item => item.id === questId && !item.is_deleted)) return
    if (isDesktop()) {
      await invoke('upsert_quest_attachment', { attachment: uploadedAttachment })
    } else {
      const acknowledged = acknowledgeBrowserAttachment(uploadedAttachment)
      if (!acknowledged) return
      uploadedAttachment = normalizeQuestAttachment(acknowledged as QuestAttachment)
    }
    set((state) => ({
      attachments: [...state.attachments.filter(item => item.id !== uploadedAttachment.id), uploadedAttachment],
    }))
  },

  openQuestAttachment: async (attachmentId) => {
    const attachment = get().attachments.find((item) => item.id === attachmentId)
    if (!attachment) {
      throw new Error(`Quest attachment ${attachmentId} not found`)
    }
    if (attachment.is_link) {
      return
    }
    if (attachment.upload_status !== 'cloud_r2') {
      throw new Error('Attachment is not uploaded yet')
    }

    const response = await apiRequest<DownloadUrlResponse>(
      `/attachments/${attachmentId}/download-url`,
      undefined,
      'Quest attachment download request',
    )
    const url = new URL(response.download_url)
    if (url.protocol !== 'https:') throw new Error('The server returned an invalid download address.')
    const link = document.createElement('a')
    link.href = url.href
    link.download = attachment.filename
    link.rel = 'noopener noreferrer'
    document.body.append(link)
    link.click()
    link.remove()
  },

  deleteQuestAttachment: async (attachmentId, attempt) => {
    const pending = attempt ? pendingAttachmentAttempts.get(attempt) : undefined
    const attachment = pending?.baseline ?? get().attachments.find(item => item.id === attachmentId && !item.is_deleted)
    if (!attachment) throw new Error('This attachment is unavailable. Refresh the task.')
    const value = pending?.value ?? { ...attachment, is_deleted: true, hlc_timestamp: generateHlc(attachment.hlc_timestamp), updated_at: nowIso() }
    await saveAttachment(value, attachment, JSON.stringify(['remove', attachmentId]), () => get().loadQuestDetails(attachment.quest_id), attempt, true)
  },

  toggleQuestStar: async (questId) => {
    await saveQuestRowAction(questId, 'star', currentQuest => ({ ...currentQuest, is_starred: !currentQuest.is_starred,
      updated_at: nowIso(), hlc_timestamp: generateHlc(currentQuest.hlc_timestamp) }))
  },

  setQuestMyDay: async (questId: string, isAssigned: boolean) => {
    await saveQuestRowAction(questId, isAssigned ? 'myday:add' : 'myday:remove', currentQuest => ({
      ...currentQuest, my_day_date: isAssigned ? localDateInput() : null,
      updated_at: nowIso(), hlc_timestamp: generateHlc(currentQuest.hlc_timestamp),
    }))
  },

  requestQuestAiProposals: async (request) => {
    const guard = workspaceSessionGuard()
    guard()
    const quest = request.questId ? get().quests.find(row => row.id === request.questId && !row.is_deleted) : null
    const vaultId = request.vaultId ?? quest?.vault_id
    const vault = useWorkspaceStore.getState().vaults.find(row => row.id === vaultId && !row.is_deleted)
    if (!vault || (request.questId && !quest)) throw new Error('This task or vault is unavailable. Refresh and try again.')
    if (quest && quest.vault_id !== vault.id) throw new Error('This task belongs to a different vault.')
    if (vault.vault_type === 'local' || quest?.exclude_from_ai) {
      return { summary: vault.vault_type === 'local' ? 'AI suggestions are disabled for local vaults.' : 'This quest is excluded from AI suggestions.', actions: [], source: 'none' }
    }
    if (request.mode === 'rules') {
      const proposals = buildLocalQuestAiProposals(get(), request)
      if (!proposals) throw new Error('Unsupported rule-based suggestion.')
      for (const action of proposals.actions) {
        const target = get().quests.find(row => row.id === payloadString(action.payload, 'quest_id'))
        if (target) action.payload.base_revision = target.hlc_timestamp
        proposalGuards.set(action, guard)
      }
      return proposals
    }
    const response = await apiRequest<QuestAiProposalResponse>(
        '/quests/ai/proposals',
        {
          method: 'POST',
          timeoutMs: AI_TIMEOUT_MS,
          body: JSON.stringify({
            intent: request.intent,
            vault_id: request.vaultId ?? null,
            quest_id: request.questId ?? null,
            text: request.text ?? null,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            mode: 'ai',
          }),
        },
        'Quest AI proposal request',
      )
    guard()
    if (useWorkspaceStore.getState().activeVaultId !== vault.id) throw new Error('The selected vault changed. Request fresh suggestions.')
    for (const action of response.actions) proposalGuards.set(action, guard)
    return response
  },

  acceptQuestAiProposal: async (action) => {
    proposalGuards.get(action)?.()
    if (approvedAiActions.has(action)) return
    const pending = pendingAiActions.get(action)
    if (pending) return pending
    const apply = async () => {
      workspaceSessionGuard()()
      const questId = payloadString(action.payload, 'quest_id')
      const currentQuest = get().quests.find(row => row.id === questId && !row.is_deleted)
      const vaultId = currentQuest?.vault_id ?? payloadString(action.payload, 'vault_id')
      const vault = useWorkspaceStore.getState().vaults.find(row => row.id === vaultId && !row.is_deleted)
      if (!vault || vault.vault_type !== 'cloud' || vault.id !== useWorkspaceStore.getState().activeVaultId || currentQuest?.exclude_from_ai) {
        throw new Error('This proposal is no longer eligible in the selected cloud vault.')
      }
      if (questId && !currentQuest) throw new Error('This task is unavailable. Restore it through Trash before editing it.')
      const revision = payloadString(action.payload, 'base_revision')
      const signature = JSON.stringify({ ai: action.type, payload: action.payload })
      const priorRowAction = questId ? pendingQuestRowActions.get(questId) : undefined
      const reviewedRevision = priorRowAction?.signature === signature ? priorRowAction.baseline.hlc_timestamp : currentQuest?.hlc_timestamp
      if (revision && reviewedRevision !== revision) throw new Error('This task changed after planning. Request fresh suggestions before applying this action.')
      if (action.type === 'add_my_day') {
        if (!questId) throw new Error('AI proposal is missing quest_id')
        const day = payloadString(action.payload, 'my_day_date')
        if (day && day !== localDateInput()) throw new Error('This plan is for an earlier day. Request fresh suggestions.')
        await saveQuestRowAction(questId, signature, row => ({ ...row, my_day_date: localDateInput(), updated_at: nowIso(), hlc_timestamp: generateHlc() }))
        return
      }

      if (action.type === 'create_subtask') {
        if (!questId) throw new Error('AI proposal is missing quest_id')
        const title = payloadString(action.payload, 'title')
        if (!title) throw new Error('AI proposal is missing subtask title')
        const normalized = (value: string) => value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
        if (!pendingSubtaskAttempts.has(action) && get().subtasks.some(row => row.quest_id === questId && !row.is_deleted && normalized(row.title) === normalized(title))) {
          throw new Error('This step already exists. Dismiss the duplicate suggestion.')
        }
        await get().addSubtask(questId, title, action)
        return
      }

      if (action.type === 'create_reminder') {
        if (!questId) throw new Error('AI proposal is missing quest_id')
        const remindAt = payloadString(action.payload, 'remind_at')
        if (!remindAt) throw new Error('AI proposal is missing reminder time')
        if (!pendingReminderAttempts.has(action)) {
          const time = Date.parse(remindAt)
          if (!Number.isFinite(time) || time <= Date.now()) throw new Error('This suggested reminder is no longer in the future. Request fresh suggestions.')
          if (get().reminders.some(row => row.quest_id === questId && !row.is_deleted && Date.parse(row.remind_at) === time)) {
            throw new Error('This reminder already exists. Dismiss the duplicate suggestion.')
          }
        }
        await get().addReminder(questId, remindAt, action)
        return
      }

      if (action.type === 'update_quest' || action.type === 'suggest_category') {
        if (!questId) throw new Error('AI proposal is missing quest_id')
        const currentQuest = get().quests.find((quest) => quest.id === questId)
        if (!currentQuest) throw new Error(`Quest ${questId} not found`)
        await saveQuestRowAction(questId, signature, row => ({ ...row, ...payloadQuestFields(action.payload), updated_at: nowIso(), hlc_timestamp: generateHlc() }))
        return
      }

      if (action.type === 'create_quest') {
        const vaultId = payloadString(action.payload, 'vault_id')
        const title = payloadString(action.payload, 'title')
        if (!vaultId || !title) throw new Error('AI proposal is missing quest draft fields')
        const status = payloadString(action.payload, 'status')
        const priority = payloadString(action.payload, 'priority')
        const collectionId = payloadString(action.payload, 'collection_id')
        await get().createQuest(
          vaultId,
          title,
          status && isQuestStatus(status) ? status : 'todo',
          collectionId,
          payloadString(action.payload, 'description'),
          {
            priority: priority && isQuestPriority(priority) ? priority : 'none',
            myDayDate: payloadString(action.payload, 'my_day_date'),
            dueDate: payloadString(action.payload, 'due_date'),
            category: payloadString(action.payload, 'category'),
            attempt: action,
            estimateMinutes: payloadNumber(action.payload, 'estimate_minutes'),
            energyLevel: (() => {
              const value = payloadString(action.payload, 'energy_level')
              return value && isQuestEnergy(value) ? value : null
            })(),
          },
        )
        return
      }
      throw new Error('This proposal action is not supported.')
    }
    const running = apply().then(() => { approvedAiActions.add(action) })
    pendingAiActions.set(action, running)
    try { await running } finally { if (pendingAiActions.get(action) === running) pendingAiActions.delete(action) }
  },

  completeQuest: async (questId: string) => {
    const guard = workspaceSessionGuard()
    const quest = get().quests.find((q) => q.id === questId)
    if (!quest || quest.status === 'done') return
    await get().moveQuestToStatus(questId, 'done', quest.ordering_index)
    guard()
    playSignature(2, 'quest_completed')
    set({ lastXpEvent: Date.now() })
  },
}))

/** One application-lifetime clock refreshes every My Day consumer without writes. */
export function initializeQuestDay(): () => void {
  const refresh = () => {
    const auth = useAuthStore.getState()
    if (!auth.isAuthenticated || auth.isLocked) return
    useQuestStore.setState(state => ({ myDayIds: myDayIdsForQuests(state.quests) }))
  }
  const disposeClock = observeLocalDay(refresh)
  const unsubscribe = useAuthStore.subscribe((state, previous) => {
    if (state.user?.id === previous.user?.id && state.isAuthenticated && !state.isLocked
      && previous.isLocked) refresh()
  })
  return () => { disposeClock(); unsubscribe() }
}

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId
  useQuestStore.setState({ undoQuestId: null })

  if (!nextVaultId) {
    pendingWorkspaceReads.clear(); questReads.clear(); collectionReads.clear(); trashReads.clear()
    useQuestStore.setState({
      workspaceLoads: {},
      savingQuestIds: [],
      collections: [],
      deletedCollections: [],
      quests: [],
      myDayIds: [],
      deletedQuests: [],
      subtasks: [],
      reminders: [],
      attachments: [],
      detailPublications: {},
      activeCollectionId: null,
      activeQuestId: null,
      statusFilter: null,
      lastXpEvent: 0,
    })
    return
  }

  void useQuestStore.getState().loadQuestWorkspace(nextVaultId)
})
