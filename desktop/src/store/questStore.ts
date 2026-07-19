import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { apiRequest } from '../api/client'
import { generateInitialRank, generateRankAfter, generateRankBetween } from '../utils/lexorank'
import type { Quest, QuestCollection, QuestReminder, QuestSubtask } from '../types/workspace'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { playSignature } from '../utils/soundEngine'
import { useNotificationStore } from './notificationStore'

const MY_DAY_STORAGE_KEY = 'synapse_quest_my_day_ids'
const QUEST_LINK_MIME_TYPE = 'application/x-synapse-link'
const QUEST_LINK_UPLOAD_STATUS = 'linked'
const QUEST_LINK_STORAGE_PREFIX = 'synapse-link://'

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
}

type CreateQuestAttachmentResponse = {
  id: string
  upload_url: string
  storage_key: string
  upload_status: string
  attachment: QuestAttachment
}

type UploadUrlResponse = {
  upload_url: string
  key: string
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
}

type CreateQuestOptions = {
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
}

type RRuleParts = {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY'
  interval: number
  hasInterval: boolean
  byday: string[]
  count: number | null
  until: Date | null
  untilRaw: string | null
}

type QuestState = {
  collections: QuestCollection[]
  deletedCollections: QuestCollection[]
  quests: Quest[]
  deletedQuests: Quest[]
  subtasks: QuestSubtask[]
  reminders: QuestReminder[]
  attachments: QuestAttachment[]

  activeCollectionId: string | null
  activeQuestId: string | null
  statusFilter: string | null

  myDayIds: string[]
  lastXpEvent: number

  loadCollections: (vaultId: string) => Promise<void>
  loadQuestTrash: (vaultId: string) => Promise<void>
  loadQuests: (vaultId: string) => Promise<void>
  loadQuestDetails: (questId: string) => Promise<void>

  setActiveCollectionId: (collectionId: string | null) => void
  setActiveQuestId: (questId: string | null) => void
  setStatusFilter: (status: string | null) => void
  toggleMyDay: (questId: string) => Promise<void>
  setQuestMyDay: (questId: string, isAssigned: boolean) => Promise<void>
  completeQuest: (questId: string) => Promise<void>
  requestQuestAiProposals: (request: { intent: string; vaultId?: string; questId?: string; text?: string }) => Promise<QuestAiProposalResponse>
  acceptQuestAiProposal: (action: QuestAiProposalAction) => Promise<void>

  createCollection: (vaultId: string, name: string) => Promise<string>
  renameCollection: (collectionId: string, name: string) => Promise<void>
  deleteCollection: (collectionId: string) => Promise<void>
  restoreCollection: (collectionId: string) => Promise<void>

  createQuest: (
    vaultId: string,
    title: string,
    status: string,
    collectionId: string | null,
    description?: string | null,
    options?: CreateQuestOptions,
  ) => Promise<string>
  updateQuest: (quest: Quest) => Promise<void>
  skipQuestOccurrence: (questId: string) => Promise<void>
  deleteQuest: (questId: string) => Promise<void>
  restoreQuest: (questId: string) => Promise<void>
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

  addSubtask: (questId: string, title: string) => Promise<void>
  reorderSubtask: (
    subtaskId: string,
    updates: {
      beforeSubtaskId?: string | null
      afterSubtaskId?: string | null
    },
  ) => Promise<void>
  toggleSubtask: (subtaskId: string) => Promise<void>
  deleteSubtask: (subtaskId: string) => Promise<void>

  addReminder: (questId: string, remindAt: string) => Promise<void>
  deleteReminder: (reminderId: string) => Promise<void>
  uploadQuestAttachment: (questId: string, file: File) => Promise<void>
  openQuestAttachment: (attachmentId: string) => Promise<void>
  linkQuestEntity: (questId: string, targetType: QuestLinkedEntityType, targetId: string, title: string) => Promise<void>
  deleteQuestAttachment: (attachmentId: string) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function localDateInput(value: Date = new Date()): string {
  const month = `${value.getMonth() + 1}`.padStart(2, '0')
  const day = `${value.getDate()}`.padStart(2, '0')
  return `${value.getFullYear()}-${month}-${day}`
}

function myDayIdsForQuests(quests: Quest[], fallbackIds: string[] = []): string[] {
  const today = localDateInput()
  const fallback = new Set(fallbackIds)
  return quests
    .filter((quest) => quest.status !== 'done' && (quest.my_day_date === today || fallback.has(quest.id)))
    .map((quest) => quest.id)
}

function readStoredMyDayIds(): string[] {
  if (typeof window === 'undefined') {
    return []
  }

  const stored = window.localStorage.getItem(MY_DAY_STORAGE_KEY)
  if (!stored) {
    return []
  }

  try {
    const parsed: unknown = JSON.parse(stored)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function storeMyDayIds(ids: string[]): void {
  if (typeof window === 'undefined') {
    return
  }
  window.localStorage.setItem(MY_DAY_STORAGE_KEY, JSON.stringify(ids))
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

function resolveQuestAttachmentUserId(): string {
  const state = useWorkspaceStore.getState()
  const activeVault = state.vaults.find((vault) => vault.id === state.activeVaultId)
  const fallbackUserId = activeVault?.user_id ?? state.vaults[0]?.user_id
  if (!fallbackUserId) {
    throw new Error('Cannot link a quest entity without a resolved user id')
  }
  return fallbackUserId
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
  }
}

function parseRRule(rrule: string): RRuleParts | null {
  const rawParts = new Map<string, string>()
  for (const segment of rrule.split(';')) {
    if (!segment) {
      continue
    }
    const [rawKey, rawValue] = segment.split('=')
    if (!rawKey || !rawValue) {
      return null
    }
    rawParts.set(rawKey.toUpperCase(), rawValue.toUpperCase())
  }

  const freq = rawParts.get('FREQ')
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY') {
    return null
  }

  const intervalValue = rawParts.get('INTERVAL')
  const interval = intervalValue ? Number.parseInt(intervalValue, 10) : 1
  if (!Number.isInteger(interval) || interval < 1) {
    return null
  }

  const countValue = rawParts.get('COUNT')
  const count = countValue ? Number.parseInt(countValue, 10) : null
  if (count !== null && (!Number.isInteger(count) || count < 1)) {
    return null
  }

  const byday = rawParts.get('BYDAY')?.split(',').filter(Boolean) ?? []
  const validWeekdays = new Set(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])
  if (byday.some((day) => !validWeekdays.has(day))) {
    return null
  }

  const untilRaw = rawParts.get('UNTIL') ?? null
  const until = untilRaw
    ? new Date(`${untilRaw.slice(0, 4)}-${untilRaw.slice(4, 6)}-${untilRaw.slice(6, 8)}T${untilRaw.slice(9, 11)}:${untilRaw.slice(11, 13)}:${untilRaw.slice(13, 15)}Z`)
    : null
  if (untilRaw && Number.isNaN(until?.getTime())) {
    return null
  }

  return {
    freq,
    interval,
    hasInterval: rawParts.has('INTERVAL'),
    byday,
    count,
    until,
    untilRaw,
  }
}

function serializeNextRRule(parts: RRuleParts): string | null {
  if (parts.count !== null && parts.count <= 1) {
    return null
  }

  const segments = [`FREQ=${parts.freq}`]
  if (parts.hasInterval) {
    segments.push(`INTERVAL=${parts.interval}`)
  }
  if (parts.byday.length > 0) {
    segments.push(`BYDAY=${parts.byday.join(',')}`)
  }
  if (parts.count !== null) {
    segments.push(`COUNT=${parts.count - 1}`)
  }
  if (parts.untilRaw) {
    segments.push(`UNTIL=${parts.untilRaw}`)
  }
  return segments.join(';')
}

function addMonths(value: Date, months: number): Date {
  const next = new Date(value)
  const targetMonth = next.getUTCMonth() + months
  next.setUTCMonth(targetMonth, 1)
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()
  next.setUTCDate(Math.min(value.getUTCDate(), lastDay))
  return next
}

function getNextRecurringOccurrence(quest: Quest): { dueDate: string; rrule: string } | null {
  if (!quest.rrule || !quest.due_date) {
    return null
  }

  const parts = parseRRule(quest.rrule)
  if (!parts) {
    return null
  }

  const currentDueDate = new Date(quest.due_date)
  if (Number.isNaN(currentDueDate.getTime())) {
    return null
  }

  let nextDueDate: Date
  if (parts.freq === 'DAILY') {
    nextDueDate = new Date(currentDueDate.getTime() + parts.interval * 24 * 60 * 60 * 1000)
  } else if (parts.freq === 'MONTHLY') {
    nextDueDate = addMonths(currentDueDate, parts.interval)
  } else if (parts.byday.length === 0) {
    nextDueDate = new Date(currentDueDate.getTime() + parts.interval * 7 * 24 * 60 * 60 * 1000)
  } else {
    const weekdayIndex: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 0 }
    const candidates: Date[] = []
    for (let weekOffset = 0; weekOffset < Math.max(parts.interval, 1) + 2; weekOffset += 1) {
      const base = new Date(currentDueDate.getTime() + weekOffset * 7 * 24 * 60 * 60 * 1000)
      const weekStart = new Date(base)
      weekStart.setUTCDate(base.getUTCDate() - ((base.getUTCDay() + 6) % 7))
      for (const day of parts.byday) {
        const candidate = new Date(weekStart)
        candidate.setUTCDate(weekStart.getUTCDate() + (weekdayIndex[day] ?? 1) - 1)
        candidates.push(candidate)
      }
    }
    const future = candidates.filter((candidate) => candidate.getTime() > currentDueDate.getTime()).sort((a, b) => a.getTime() - b.getTime())
    nextDueDate = future[0] ?? new Date(currentDueDate.getTime() + parts.interval * 7 * 24 * 60 * 60 * 1000)
  }

  if (parts.until && nextDueDate.getTime() > parts.until.getTime()) {
    return null
  }

  const nextRRule = serializeNextRRule(parts)
  return nextRRule ? { dueDate: nextDueDate.toISOString(), rrule: nextRRule } : null
}

async function createNextRecurringQuest(quest: Quest, createQuest: QuestState['createQuest']): Promise<void> {
  const nextOccurrence = getNextRecurringOccurrence(quest)
  if (!nextOccurrence) {
    return
  }

  await createQuest(quest.vault_id, quest.title, 'todo', quest.collection_id, quest.description, {
    priority: quest.priority,
    startDate: null,
    dueDate: nextOccurrence.dueDate,
    category: quest.category,
    iconEmoji: quest.icon_emoji,
    myDayDate: null,
    estimateMinutes: quest.estimate_minutes,
    energyLevel: quest.energy_level,
    isStarred: quest.is_starred,
    rrule: nextOccurrence.rrule,
  })
}

export const useQuestStore = create<QuestState>((set, get) => ({
  collections: [],
  deletedCollections: [],
  quests: [],
  deletedQuests: [],
  subtasks: [],
  reminders: [],
  attachments: [],
  activeCollectionId: null,
  activeQuestId: null,
  statusFilter: null,
  myDayIds: readStoredMyDayIds(),
  lastXpEvent: 0,

  loadCollections: async (vaultId: string) => {
    const collections = (await invoke('get_quest_collections', {
      vaultId: vaultId,
    })) as QuestCollection[]

    set((state) => {
      const collectionsFromOtherVaults = state.collections.filter((collection) => collection.vault_id !== vaultId)
      const nextCollections = [...collectionsFromOtherVaults, ...collections]
      const activeCollectionStillExists = nextCollections.some((collection) => collection.id === state.activeCollectionId)

      return {
        collections: nextCollections,
        activeCollectionId: activeCollectionStillExists ? state.activeCollectionId : null,
      }
    })
  },

  loadQuests: async (vaultId: string) => {
    const quests = (await invoke('get_quests', {
      vaultId: vaultId,
    })) as Quest[]

    set((state) => {
      const questsFromOtherVaults = state.quests.filter((quest) => quest.vault_id !== vaultId)
      const nextQuests = [...questsFromOtherVaults, ...quests]
      const activeQuestStillExists = nextQuests.some((quest) => quest.id === state.activeQuestId)

      return {
        quests: nextQuests,
        myDayIds: myDayIdsForQuests(nextQuests, state.myDayIds),
        activeQuestId: activeQuestStillExists ? state.activeQuestId : null,
      }
    })
  },

  loadQuestTrash: async (vaultId: string) => {
    const [deletedCollections, deletedQuests] = (await Promise.all([
      invoke('get_deleted_quest_collections', { vaultId: vaultId }),
      invoke('get_deleted_quests', { vaultId: vaultId }),
    ])) as [QuestCollection[], Quest[]]

    set((state) => {
      const deletedCollectionsFromOtherVaults = state.deletedCollections.filter((collection) => collection.vault_id !== vaultId)
      const deletedQuestsFromOtherVaults = state.deletedQuests.filter((quest) => quest.vault_id !== vaultId)
      return {
        deletedCollections: [...deletedCollectionsFromOtherVaults, ...deletedCollections],
        deletedQuests: [...deletedQuestsFromOtherVaults, ...deletedQuests],
      }
    })
  },

  loadQuestDetails: async (questId: string) => {
    const [subtasks, reminders, attachments] = (await Promise.all([
      invoke('get_quest_subtasks', { questId: questId }),
      invoke('get_quest_reminders', { questId: questId }),
      invoke('get_quest_attachments', { questId: questId }),
    ])) as [QuestSubtask[], QuestReminder[], QuestAttachment[]]

    set((state) => {
      const subtasksForOtherQuests = state.subtasks.filter((subtask) => subtask.quest_id !== questId)
      const remindersForOtherQuests = state.reminders.filter((reminder) => reminder.quest_id !== questId)
      const attachmentsForOtherQuests = state.attachments.filter((attachment) => attachment.quest_id !== questId)

      return {
        subtasks: [...subtasksForOtherQuests, ...subtasks],
        reminders: [...remindersForOtherQuests, ...reminders],
        attachments: [...attachmentsForOtherQuests, ...attachments.map(normalizeQuestAttachment)],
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

  createCollection: async (vaultId: string, name: string) => {
    const previousState = get()
    const timestamp = nowIso()
    const orderingIndex = nextRank(
      previousState.collections
        .filter((collection) => collection.vault_id === vaultId)
        .map((collection) => collection.ordering_index),
    )

    const collection: QuestCollection = {
      id: crypto.randomUUID(),
      vault_id: vaultId,
      name,
      icon_emoji: null,
      color: null,
      ordering_index: orderingIndex,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    set({
      ...previousState,
      collections: [...previousState.collections, collection],
    })

    try {
      await invoke('create_quest_collection', { collection })
      return collection.id
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  renameCollection: async (collectionId: string, name: string) => {
    const previousState = get()
    const currentCollection = previousState.collections.find((collection) => collection.id === collectionId)
    if (!currentCollection) {
      throw new Error(`Quest collection ${collectionId} not found`)
    }

    const updatedCollection: QuestCollection = {
      ...currentCollection,
      name,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      collections: previousState.collections.map((collection) =>
        collection.id === collectionId ? updatedCollection : collection,
      ),
    })

    try {
      await invoke('update_quest_collection', { collection: updatedCollection })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteCollection: async (collectionId: string) => {
    const previousState = get()
    const hlc = generateHlc()
    const timestamp = nowIso()
    const deletedCollection = previousState.collections.find((collection) => collection.id === collectionId)
    const affectedQuests = previousState.quests
      .filter((quest) => quest.collection_id === collectionId)
      .map((quest) => ({
        ...quest,
        collection_id: null,
        hlc_timestamp: generateHlc(),
        updated_at: timestamp,
      }))
    const affectedQuestIds = new Set(affectedQuests.map((quest) => quest.id))

    set({
      ...previousState,
      collections: previousState.collections.filter((collection) => collection.id !== collectionId),
      deletedCollections: deletedCollection
        ? [
            ...previousState.deletedCollections,
            {
              ...deletedCollection,
              is_deleted: true,
              hlc_timestamp: hlc,
              updated_at: timestamp,
            },
          ]
        : previousState.deletedCollections,
      quests: previousState.quests.map((quest) =>
        affectedQuestIds.has(quest.id)
          ? affectedQuests.find((updatedQuest) => updatedQuest.id === quest.id) ?? quest
          : quest,
      ),
      activeCollectionId: previousState.activeCollectionId === collectionId ? null : previousState.activeCollectionId,
    })

    try {
      await invoke('delete_quest_collection', { collectionId: collectionId, hlc })
      await Promise.all(affectedQuests.map((quest) => invoke('update_quest', { quest })))
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  restoreCollection: async (collectionId: string) => {
    const previousState = get()
    const currentCollection = previousState.deletedCollections.find((collection) => collection.id === collectionId)
    if (!currentCollection) {
      throw new Error(`Deleted quest collection ${collectionId} not found`)
    }

    const restoredCollection: QuestCollection = {
      ...currentCollection,
      is_deleted: false,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      deletedCollections: previousState.deletedCollections.filter((collection) => collection.id !== collectionId),
      collections: [...previousState.collections, restoredCollection],
    })

    try {
      await invoke('update_quest_collection', { collection: restoredCollection })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  createQuest: async (
    vaultId: string,
    title: string,
    status: string,
    collectionId: string | null,
    description: string | null = null,
    options: CreateQuestOptions = {},
  ) => {
    const previousState = get()
    const timestamp = nowIso()
    const orderingIndex = nextRank(
      previousState.quests
        .filter((quest) => quest.vault_id === vaultId && quest.status === status && quest.collection_id === collectionId)
        .map((quest) => quest.ordering_index),
    )

    const quest: Quest = {
      id: crypto.randomUUID(),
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
      created_at: timestamp,
      updated_at: timestamp,
    }
    const nextMyDayIds = myDayIdsForQuests([...previousState.quests, quest], previousState.myDayIds)

    set({
      ...previousState,
      quests: [...previousState.quests, quest],
      myDayIds: nextMyDayIds,
      activeQuestId: quest.id,
    })
    if (options.addToMyDay) {
      storeMyDayIds(nextMyDayIds)
    }

    try {
      await invoke('create_quest', { quest })
      return quest.id
    } catch (error) {
      set(previousState)
      if (options.addToMyDay) {
        storeMyDayIds(previousState.myDayIds)
      }
      throw error
    }
  },

  updateQuest: async (quest: Quest) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((existingQuest) => existingQuest.id === quest.id)
    if (!currentQuest) {
      throw new Error(`Quest ${quest.id} not found`)
    }

    const updatedQuest: Quest = {
      ...quest,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }
    const shouldCreateNextOccurrence = currentQuest.status !== 'done' && updatedQuest.status === 'done'

    const nextQuests = previousState.quests.map((existingQuest) => (existingQuest.id === updatedQuest.id ? updatedQuest : existingQuest))

    set({
      ...previousState,
      quests: nextQuests,
      myDayIds: myDayIdsForQuests(nextQuests, previousState.myDayIds),
    })

    try {
      await invoke('update_quest', { quest: updatedQuest })
      if (shouldCreateNextOccurrence) {
        await createNextRecurringQuest(updatedQuest, get().createQuest)
      }
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteQuest: async (questId: string) => {
    const previousState = get()
    const hlc = generateHlc()
    const timestamp = nowIso()
    const deletedQuest = previousState.quests.find((quest) => quest.id === questId)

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
    storeMyDayIds(previousState.myDayIds.filter((id) => id !== questId))

    try {
      await invoke('delete_quest', { questId: questId, hlc })
      await apiRequest<void>(
        `/quests/${questId}`,
        { method: 'DELETE' },
        'Quest delete request',
      ).catch(() => undefined)
    } catch (error) {
      set(previousState)
      storeMyDayIds(previousState.myDayIds)
      throw error
    }
  },

  skipQuestOccurrence: async (questId: string) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const nextOccurrence = getNextRecurringOccurrence(currentQuest)
    if (!nextOccurrence) {
      throw new Error('Quest does not have a skippable recurring occurrence')
    }

    const updatedQuest: Quest = {
      ...currentQuest,
      due_date: nextOccurrence.dueDate,
      rrule: nextOccurrence.rrule,
      completed_at: null,
      status: currentQuest.status === 'done' ? 'todo' : currentQuest.status,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    const nextQuests = previousState.quests.map((quest) => (quest.id === questId ? updatedQuest : quest))

    set({
      ...previousState,
      quests: nextQuests,
      myDayIds: myDayIdsForQuests(nextQuests, previousState.myDayIds),
    })

    try {
      await invoke('update_quest', { quest: updatedQuest })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  restoreQuest: async (questId: string) => {
    const previousState = get()
    const currentQuest = previousState.deletedQuests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Deleted quest ${questId} not found`)
    }

    const restoredQuest: Quest = {
      ...currentQuest,
      collection_id: null,
      is_deleted: false,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      deletedQuests: previousState.deletedQuests.filter((quest) => quest.id !== questId),
      quests: [...previousState.quests, restoredQuest],
      activeQuestId: restoredQuest.id,
    })

    try {
      await invoke('update_quest', { quest: restoredQuest })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  moveQuestToStatus: async (questId: string, newStatus: string, newOrderingIndex: string) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const isMovingToDone = currentQuest.status !== 'done' && newStatus === 'done'
    const isMovingAwayFromDone = currentQuest.status === 'done' && newStatus !== 'done'
    const updatedQuest: Quest = {
      ...currentQuest,
      status: newStatus as Quest['status'],
      ordering_index: newOrderingIndex,
      completed_at: isMovingToDone ? nowIso() : isMovingAwayFromDone ? null : currentQuest.completed_at,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    set({
      ...previousState,
      quests: previousState.quests.map((quest) => (quest.id === questId ? updatedQuest : quest)),
    })

    try {
      await invoke('update_quest', { quest: updatedQuest })
      if (isMovingToDone) {
        await createNextRecurringQuest(updatedQuest, get().createQuest)
      }
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  addSubtask: async (questId: string, title: string) => {
    const previousState = get()
    const timestamp = nowIso()
    const orderingIndex = nextRank(
      previousState.subtasks
        .filter((subtask) => subtask.quest_id === questId)
        .map((subtask) => subtask.ordering_index),
    )

    const subtask: QuestSubtask = {
      id: crypto.randomUUID(),
      quest_id: questId,
      title,
      is_completed: false,
      ordering_index: orderingIndex,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    }

    set({
      ...previousState,
      subtasks: [...previousState.subtasks, subtask],
    })

    try {
      await invoke('upsert_quest_subtask', { subtask })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  reorderSubtask: async (subtaskId, updates) => {
    const previousState = get()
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
    const updatedSubtask: QuestSubtask = {
      ...currentSubtask,
      ordering_index: rankForNeighbors(beforeSubtask?.ordering_index ?? null, afterSubtask?.ordering_index ?? null),
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      subtasks: previousState.subtasks.map((subtask) => (subtask.id === subtaskId ? updatedSubtask : subtask)),
    })

    try {
      await invoke('upsert_quest_subtask', { subtask: updatedSubtask })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  toggleSubtask: async (subtaskId: string) => {
    const previousState = get()
    const currentSubtask = previousState.subtasks.find((subtask) => subtask.id === subtaskId)
    if (!currentSubtask) {
      throw new Error(`Quest subtask ${subtaskId} not found`)
    }

    const updatedSubtask: QuestSubtask = {
      ...currentSubtask,
      is_completed: !currentSubtask.is_completed,
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    }

    set({
      ...previousState,
      subtasks: previousState.subtasks.map((subtask) => (subtask.id === subtaskId ? updatedSubtask : subtask)),
    })

    try {
      await invoke('upsert_quest_subtask', { subtask: updatedSubtask })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteSubtask: async (subtaskId: string) => {
    const previousState = get()
    const hlc = generateHlc()

    set({
      ...previousState,
      subtasks: previousState.subtasks.filter((subtask) => subtask.id !== subtaskId),
    })

    try {
      await invoke('delete_quest_subtask', { subtaskId: subtaskId, hlc })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  addReminder: async (questId: string, remindAt: string) => {
    const previousState = get()
    const timestamp = nowIso()
    const reminder: QuestReminder = {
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

    set({
      ...previousState,
      reminders: [...previousState.reminders, reminder],
    })

    try {
      await invoke('upsert_quest_reminder', { reminder })
      await useNotificationStore.getState().fetchNotifications()
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteReminder: async (reminderId: string) => {
    const previousState = get()
    const hlc = generateHlc()

    set({
      ...previousState,
      reminders: previousState.reminders.filter((reminder) => reminder.id !== reminderId),
    })

    try {
      await invoke('delete_quest_reminder', { reminderId: reminderId, hlc })
      await useNotificationStore.getState().fetchNotifications()
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  toggleMyDay: async (questId: string) => {
    const state = get()
    await get().setQuestMyDay(questId, !state.myDayIds.includes(questId))
  },

  reorderQuest: async (questId, updates) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const beforeQuest = updates.beforeQuestId
      ? previousState.quests.find((quest) => quest.id === updates.beforeQuestId)
      : null
    const afterQuest = updates.afterQuestId
      ? previousState.quests.find((quest) => quest.id === updates.afterQuestId)
      : null
    const status = updates.status ?? currentQuest.status
    const collectionId = updates.collectionId !== undefined ? updates.collectionId : currentQuest.collection_id
    const orderingIndex = rankForNeighbors(beforeQuest?.ordering_index ?? null, afterQuest?.ordering_index ?? null)

    const isMovingToDone = currentQuest.status !== 'done' && status === 'done'
    const isMovingAwayFromDone = currentQuest.status === 'done' && status !== 'done'
    const updatedQuest: Quest = {
      ...currentQuest,
      status,
      collection_id: collectionId,
      ordering_index: orderingIndex,
      completed_at: isMovingToDone ? nowIso() : isMovingAwayFromDone ? null : currentQuest.completed_at,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    const nextQuests = previousState.quests.map((quest) => (quest.id === questId ? updatedQuest : quest))

    set({
      ...previousState,
      quests: nextQuests,
      myDayIds: myDayIdsForQuests(nextQuests, previousState.myDayIds),
    })

    try {
      await invoke('update_quest', { quest: updatedQuest })
      if (isMovingToDone) {
        await createNextRecurringQuest(updatedQuest, get().createQuest)
      }
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  linkQuestEntity: async (questId, targetType, targetId, title) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const storageKey = buildQuestLinkStorageKey(targetType, targetId)
    const existingAttachment = previousState.attachments.find(
      (attachment) => attachment.quest_id === questId && attachment.storage_key === storageKey && !attachment.is_deleted,
    )
    const timestamp = nowIso()
    const attachment: QuestAttachment = normalizeQuestAttachment({
      id: existingAttachment?.id ?? crypto.randomUUID(),
      quest_id: questId,
      user_id: existingAttachment?.user_id ?? resolveQuestAttachmentUserId(),
      filename: title.trim() || 'Untitled link',
      mime_type: QUEST_LINK_MIME_TYPE,
      size_bytes: 0,
      storage_key: storageKey,
      upload_status: QUEST_LINK_UPLOAD_STATUS,
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: existingAttachment?.created_at ?? timestamp,
      updated_at: timestamp,
      is_link: true,
      linked_entity_type: targetType,
      linked_entity_id: targetId,
      linked_entity_title: title.trim() || 'Untitled link',
    })

    set({
      ...previousState,
      attachments: existingAttachment
        ? previousState.attachments.map((item) => (item.id === existingAttachment.id ? attachment : item))
        : [...previousState.attachments, attachment],
    })

    try {
      await invoke('upsert_quest_attachment', { attachment })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  uploadQuestAttachment: async (questId, file) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const createResponse = await apiRequest<CreateQuestAttachmentResponse>(
      `/quests/${questId}/attachments`,
      {
        method: 'POST',
        body: JSON.stringify({
          filename: file.name,
          mime_type: fileMimeType(file),
          size_bytes: file.size,
        }),
      },
      'Quest attachment request',
    )

    const pendingAttachment = normalizeQuestAttachment(createResponse.attachment)
    set((state) => ({
      attachments: [
        ...state.attachments.filter((attachment) => attachment.id !== pendingAttachment.id),
        pendingAttachment,
      ],
    }))
    await invoke('upsert_quest_attachment', { attachment: pendingAttachment })

    const uploadTarget = await apiRequest<UploadUrlResponse>(
      createResponse.upload_url,
      { method: 'POST' },
      'Quest attachment upload URL request',
    )
    const uploadResponse = await fetch(uploadTarget.upload_url, {
      method: 'PUT',
      headers: {
        'Content-Type': pendingAttachment.mime_type,
      },
      body: file,
    })

    if (!uploadResponse.ok) {
      throw new Error(`Quest attachment upload failed with ${uploadResponse.status}`)
    }

    const uploadedAttachment = normalizeQuestAttachment(
      await apiRequest<QuestAttachment>(
        `/quests/${questId}/attachments/${pendingAttachment.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ upload_status: 'cloud_r2' }),
        },
        'Quest attachment status request',
      ),
    )

    set((state) => ({
      attachments: state.attachments.map((attachment) =>
        attachment.id === uploadedAttachment.id ? uploadedAttachment : attachment,
      ),
    }))
    await invoke('upsert_quest_attachment', { attachment: uploadedAttachment })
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
    window.open(response.download_url, '_blank', 'noopener,noreferrer')
  },

  deleteQuestAttachment: async (attachmentId) => {
    const previousState = get()
    const hlc = generateHlc()

    set({
      ...previousState,
      attachments: previousState.attachments.filter((attachment) => attachment.id !== attachmentId),
    })

    try {
      await invoke('delete_quest_attachment', { attachmentId: attachmentId, hlc })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  toggleQuestStar: async (questId) => {
    const previousState = get()
    const currentQuest = previousState.quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }

    const updatedQuest: Quest = {
      ...currentQuest,
      is_starred: !currentQuest.is_starred,
      updated_at: nowIso(),
      hlc_timestamp: generateHlc(),
    }

    set({
      ...previousState,
      quests: previousState.quests.map((quest) => (quest.id === questId ? updatedQuest : quest)),
    })

    try {
      await invoke('update_quest', { quest: updatedQuest })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  setQuestMyDay: async (questId: string, isAssigned: boolean) => {
    const currentQuest = get().quests.find((quest) => quest.id === questId)
    if (!currentQuest) {
      throw new Error(`Quest ${questId} not found`)
    }
    await get().updateQuest({
      ...currentQuest,
      my_day_date: isAssigned ? localDateInput() : null,
    })
  },

  requestQuestAiProposals: async (request) => {
    const localProposals = buildLocalQuestAiProposals(get(), request)
    if (localProposals) {
      return localProposals
    }

    try {
      return await apiRequest<QuestAiProposalResponse>(
        '/quests/ai/proposals',
        {
          method: 'POST',
          body: JSON.stringify({
            intent: request.intent,
            vault_id: request.vaultId ?? null,
            quest_id: request.questId ?? null,
            text: request.text ?? null,
          }),
        },
        'Quest AI proposal request',
      )
    } catch {
      return {
        summary: 'AI proposals are unavailable for this request.',
        actions: [],
      }
    }
  },

  acceptQuestAiProposal: async (action) => {
    const questId = payloadString(action.payload, 'quest_id')
    if (action.type === 'add_my_day') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      await get().setQuestMyDay(questId, true)
      return
    }

    if (action.type === 'create_subtask') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      const title = payloadString(action.payload, 'title')
      if (!title) throw new Error('AI proposal is missing subtask title')
      await get().addSubtask(questId, title)
      return
    }

    if (action.type === 'create_reminder') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      const remindAt = payloadString(action.payload, 'remind_at')
      if (!remindAt) throw new Error('AI proposal is missing reminder time')
      await get().addReminder(questId, remindAt)
      return
    }

    if (action.type === 'update_quest' || action.type === 'suggest_category') {
      if (!questId) throw new Error('AI proposal is missing quest_id')
      const currentQuest = get().quests.find((quest) => quest.id === questId)
      if (!currentQuest) throw new Error(`Quest ${questId} not found`)
      await get().updateQuest({ ...currentQuest, ...payloadQuestFields(action.payload) })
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
          estimateMinutes: payloadNumber(action.payload, 'estimate_minutes'),
          energyLevel: (() => {
            const value = payloadString(action.payload, 'energy_level')
            return value && isQuestEnergy(value) ? value : null
          })(),
        },
      )
    }
  },

  completeQuest: async (questId: string) => {
    const quest = get().quests.find((q) => q.id === questId)
    if (!quest || quest.status === 'done') return
    await get().moveQuestToStatus(questId, 'done', quest.ordering_index)
    playSignature(2, 'quest_completed')
    set({ lastXpEvent: Date.now() })
  },
}))

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId

  if (!nextVaultId) {
    useQuestStore.setState({
      collections: [],
      deletedCollections: [],
      quests: [],
      deletedQuests: [],
      subtasks: [],
      reminders: [],
      attachments: [],
      activeCollectionId: null,
      activeQuestId: null,
      statusFilter: null,
      lastXpEvent: 0,
    })
    return
  }

  void Promise.all([
    useQuestStore.getState().loadCollections(nextVaultId),
    useQuestStore.getState().loadQuestTrash(nextVaultId),
    useQuestStore.getState().loadQuests(nextVaultId),
  ])
})
