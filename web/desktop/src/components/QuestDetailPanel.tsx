import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import KnowledgeGraphPanel from './KnowledgeGraphPanel'
import { DirectFilingSource } from './DatabankProvenance'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { ReminderRefreshRequiredError, questProposalSource, useQuestStore, type QuestAiProposalAction, type QuestAttachment, type QuestLinkedEntityType } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { FileUpload } from './ui/FileUpload'
import Select from './ui/Select'
import Switch from './ui/Switch'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { InspectorFrame } from './ui/InspectorFrame'
import { ArrowDown, ArrowUp, CalendarDays, Check, Focus, Link2, ListChecks, LoaderCircle, Plus, Trash2, X } from './ui/icons'
import QuestSchedulePopover from './QuestSchedulePopover'
import QuestAiProposalDetails from './QuestAiProposalDetails'
import { questScheduleLabel } from '../utils/questSchedule'
import { questDueDay } from '../utils/questDay'
import { localDateInput } from '../utils/localDay'
import { useQuestTextEditor } from '../platform/useQuestTextEditor'
import { useNavigationWork } from '../platform/navigationContext'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { isDesktop } from '../platform/runtime'
import { invoke } from '../platform/invoke'
import { useAuthStore } from '../store/authStore'
import { newQuestStepIdentity, type QuestStepIdentity } from '../platform/questStepFormRecovery'
import { useQuestStepFormCheckpoint } from '../platform/useQuestStepFormCheckpoint'
import { newQuestLinkIdentity, type QuestLinkForm, type QuestLinkIdentity } from '../platform/questLinkFormRecovery'
import { useQuestLinkFormCheckpoint } from '../platform/useQuestLinkFormCheckpoint'

type LinkTargetOption = {
  id: string
  title: string
  subtitle: string
  revision: string
}

type PendingQuestDelete = (
  | { type: 'subtask'; id: string; title: string }
  | { type: 'reminder'; id: string; title: string }
  | { type: 'attachment'; id: string; title: string }
  | { type: 'quest'; id: string; title: string }
) & { returnFocus?: HTMLElement }

const LINK_TYPE_LABELS: Record<QuestLinkedEntityType, string> = {
  page: 'Page',
  q_card: 'Q Card',
  calendar_event: 'Calendar',
  canvas: 'Canvas',
}

const QUEST_CATEGORY_OPTIONS = ['Main Quest', 'Side Quest', 'Routine', 'Event']

function statusLabel(status: string): string {
  if (status === 'backlog' || status === 'todo') return 'Not Started'
  if (status === 'in_progress') return 'In Progress'
  return 'Completed'
}

function progressForQuest(status: string, completedSubtasks: number, totalSubtasks: number): number {
  if (totalSubtasks > 0) {
    return Math.round((completedSubtasks / totalSubtasks) * 100)
  }
  if (status === 'done') return 100
  if (status === 'in_progress') return 50
  return 0
}

function formatReminder(remindAt: string): string {
  const date = new Date(remindAt)
  if (Number.isNaN(date.getTime())) {
    return remindAt
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`
  }
  if (sizeBytes < 1024 * 1024) {
    return `${Math.round(sizeBytes / 1024)} KB`
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
}

function attachmentStatusLabel(status: string): string {
  if (status === 'cloud_r2') return 'Uploaded'
  if (status === 'local') return 'Local'
  if (status === 'linked') return 'Linked'
  return 'Pending'
}

function weekdayCodeFromDate(value: string | null): string {
  if (!value) {
    return 'MO'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return 'MO'
  }
  return ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][date.getUTCDay()] ?? 'MO'
}

function recurrenceRuleForOption(option: string, dueDate: string | null): string | null {
  if (!option) {
    return null
  }
  if (option === 'daily') {
    return 'FREQ=DAILY;INTERVAL=1'
  }
  if (option === 'weekly') {
    return `FREQ=WEEKLY;BYDAY=${weekdayCodeFromDate(dueDate)}`
  }
  if (option === 'monthly') {
    return 'FREQ=MONTHLY;INTERVAL=1'
  }
  return option
}

function recurrenceOptionFromRule(rrule: string | null): string {
  if (!rrule) {
    return ''
  }
  if (rrule === 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR') {
    return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'
  }
  if (rrule === 'FREQ=DAILY;INTERVAL=1') {
    return 'daily'
  }
  if (/^FREQ=WEEKLY;BYDAY=(SU|MO|TU|WE|TH|FR|SA)$/.test(rrule)) {
    return 'weekly'
  }
  if (rrule === 'FREQ=MONTHLY;INTERVAL=1') {
    return 'monthly'
  }
  return rrule
}

function formatCalendarWindow(startTime: string): string {
  const date = new Date(startTime)
  if (Number.isNaN(date.getTime())) {
    return 'Calendar event'
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export default function QuestDetailPanel({ onClosed }: { onClosed?: (questId: string) => void }) {
  const id = useQuestStore(state => state.activeQuestId)
  const vaultId = useQuestStore(state => state.quests.find(quest => quest.id === id)?.vault_id)
  const userId = useAuthStore(state => state.user?.id)
  return id ? <QuestDetailContent key={`${userId}:${vaultId}:${id}`} onClosed={onClosed} /> : null
}

function QuestDetailContent({ onClosed }: { onClosed?: (questId: string) => void }) {
  const quests = useQuestStore((state) => state.quests)
  const collections = useQuestStore((state) => state.collections)
  const subtasks = useQuestStore((state) => state.subtasks)
  const reminders = useQuestStore((state) => state.reminders)
  const attachments = useQuestStore((state) => state.attachments)
  const activeQuestId = useQuestStore((state) => state.activeQuestId)
  const myDayIds = useQuestStore((state) => state.myDayIds)
  const savingQuestIds = useQuestStore((state) => state.savingQuestIds)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const setQuestMyDay = useQuestStore((state) => state.setQuestMyDay)
  const loadQuestDetails = useQuestStore((state) => state.loadQuestDetails)
  const updateQuest = useQuestStore((state) => state.updateQuest)
  const skipQuestOccurrence = useQuestStore((state) => state.skipQuestOccurrence)
  const addSubtask = useQuestStore((state) => state.addSubtask)
  const reorderSubtask = useQuestStore((state) => state.reorderSubtask)
  const toggleSubtask = useQuestStore((state) => state.toggleSubtask)
  const deleteSubtask = useQuestStore((state) => state.deleteSubtask)
  const addReminder = useQuestStore((state) => state.addReminder)
  const deleteReminder = useQuestStore((state) => state.deleteReminder)
  const uploadQuestAttachment = useQuestStore((state) => state.uploadQuestAttachment)
  const openQuestAttachment = useQuestStore((state) => state.openQuestAttachment)
  const linkQuestEntity = useQuestStore((state) => state.linkQuestEntity)
  const deleteQuestAttachment = useQuestStore((state) => state.deleteQuestAttachment)
  const deleteQuest = useQuestStore((state) => state.deleteQuest)
  const requestQuestAiProposals = useQuestStore((state) => state.requestQuestAiProposals)
  const acceptQuestAiProposal = useQuestStore((state) => state.acceptQuestAiProposal)
  const pages = useWorkspaceStore((state) => state.pages)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const userId = useAuthStore((state) => state.user?.id)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore((state) => state.setActiveCanvas)
  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const calendarEvents = useCalendarStore((state) => state.events)
  const setSelectedDate = useCalendarStore((state) => state.setSelectedDate)
  const setActiveEventId = useCalendarStore((state) => state.setActiveEventId)
  const setCalendarView = useCalendarStore((state) => state.setActiveView)

  const [subtaskDraft, setSubtaskDraft] = useState('')
  const [stepIdentity, setStepIdentity] = useState<QuestStepIdentity | null>(null)
  const [stepComposing, setStepComposing] = useState(false)
  const [stepSubmitted, setStepSubmitted] = useState(false)
  const [linkTargetType, setLinkTargetType] = useState<QuestLinkedEntityType>('page')
  const [linkTargetId, setLinkTargetId] = useState('')
  const [linkForm, setLinkForm] = useState<QuestLinkForm | null>(null)
  const [pendingDelete, setPendingDelete] = useState<PendingQuestDelete | null>(null)
  const [reminderRefreshRequest, setReminderRefreshRequest] = useState<PendingQuestDelete | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [isLinking, setIsLinking] = useState(false)
  const [openingLink, setOpeningLink] = useState(false)
  const openingLinkRequest = useRef(false)
  const [linkRetry, setLinkRetry] = useState(false)
  const [operationError, setOperationError] = useState<string | null>(null)
  const [addingSubtask, setAddingSubtask] = useState(false)
  const [addingReminder, setAddingReminder] = useState(false)
  const [privacySaving, setPrivacySaving] = useState(false)
  const [stepChange, setStepChange] = useState<{ id: string; busy: boolean } | null>(null)
  const pendingStepChange = useRef<{ id: string; token: object; run: (token: object) => Promise<void> } | null>(null)
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const creationLocks = useRef(new Set<string>())
  const closing = useRef(false)
  const subtaskAttempt = useRef<{ title: string; token: object } | null>(null)
  const reminderAttempt = useRef<{ value: string; token: object } | null>(null)
  const linkAttempt = useRef<{ type: QuestLinkedEntityType; id: string; title: string; token: object;
    revisions?: { quest_hlc: string; target_hlc: string }; identity?: QuestLinkIdentity; retained: boolean } | null>(null)
  const [aiSummary, setAiSummary] = useState<string | null>(null)
  const aiGeneration = useRef(0)
  const [aiActions, setAiActions] = useState<QuestAiProposalAction[]>([])
  const [aiBusyIntent, setAiBusyIntent] = useState<string | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const applyingActionsRef = useRef(new Set<QuestAiProposalAction>())
  const [applyingActions, setApplyingActions] = useState<QuestAiProposalAction[]>([])
  const captureLinkLoadVaultIdRef = useRef<string | null>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const detailBody = useRef<HTMLDivElement>(null)

  const activeQuest = useMemo(() => quests.find((quest) => quest.id === activeQuestId) ?? null, [quests, activeQuestId])
  const textEditor = useQuestTextEditor(activeQuest)
  const navigation = useNavigationWork()
  const native = isDesktop()
  const aiUnavailableReason = vaults.find(vault => vault.id === activeQuest?.vault_id)?.vault_type !== 'cloud'
    ? 'AI suggestions are unavailable in local or unavailable vaults.'
    : activeQuest?.exclude_from_ai
      ? !native && !textEditor.values.exclude_from_ai
        ? 'This saved quest is excluded from AI. Inclusion is not saved yet.'
        : 'This quest is excluded from AI.'
      : textEditor.values.exclude_from_ai
        ? 'AI exclusion is not saved yet. Save details to apply it.'
      : textEditor.dirty || textEditor.saving || textEditor.paused || privacySaving
        ? 'Save task details before requesting or accepting AI suggestions.'
        : null
  const aiAllowed = useRef(false)
  useLayoutEffect(() => { aiAllowed.current = aiUnavailableReason === null }, [aiUnavailableReason])
  useEffect(() => {
    if (!aiUnavailableReason) return
    aiGeneration.current++
    setAiSummary(null)
    setAiActions([])
    setAiError(null)
    setAiBusyIntent(null)
  }, [aiUnavailableReason])
  const isInMyDay = activeQuest ? myDayIds.includes(activeQuest.id) : false
  const isDueToday = Boolean(activeQuest && activeQuest.status !== 'done'
    && questDueDay(activeQuest.due_date) === localDateInput())
  const stepValues = useMemo(() => activeQuest && stepIdentity
    ? { title: subtaskDraft, questId: activeQuest.id, identity: stepIdentity } : null, [activeQuest, stepIdentity, subtaskDraft])
  const leaveStepForm = useCallback(() => {
    setSubtaskDraft(''); setStepIdentity(null); setStepSubmitted(false); subtaskAttempt.current = null
  }, [])
  const stepCheckpoint = useQuestStepFormCheckpoint(activeQuest?.vault_id ?? null, stepValues,
    stepComposing, addingSubtask, subtaskDraft.length > 0, leaveStepForm)
  const leaveLinkForm = useCallback(() => {
    setLinkForm(null); setLinkTargetId(''); setLinkRetry(false); linkAttempt.current = null
  }, [])
  const linkCheckpoint = useQuestLinkFormCheckpoint(activeQuest?.vault_id ?? null, linkForm, isLinking || linkRetry, leaveLinkForm)

  useEffect(() => {
    if (textEditor.errorField) detailBody.current?.querySelector<HTMLElement>(`[data-detail-field="${textEditor.errorField}"]`)?.focus()
  }, [textEditor.errorField, textEditor.error])

  const questSubtasks = useMemo(
    () =>
      subtasks
        .filter((subtask) => subtask.quest_id === activeQuestId)
        .slice()
        .sort((a, b) => a.ordering_index.localeCompare(b.ordering_index)),
    [subtasks, activeQuestId],
  )

  const progress = progressForQuest(
    activeQuest?.status ?? 'todo',
    questSubtasks.filter((subtask) => subtask.is_completed).length,
    questSubtasks.length,
  )

  const questReminders = useMemo(
    () =>
      reminders
        .filter((reminder) => reminder.quest_id === activeQuestId)
        .slice()
        .sort((a, b) => a.remind_at.localeCompare(b.remind_at)),
    [reminders, activeQuestId],
  )

  const publication = useQuestStore(state => activeQuestId ? state.detailPublications?.[activeQuestId] ?? 0 : 0)
  const [openingPublication] = useState(publication)
  const linksVerified = native || publication > openingPublication
  const questLinks = useMemo(
    () =>
      attachments
        .filter((attachment) => linksVerified && attachment.quest_id === activeQuestId && attachment.is_link && !attachment.is_deleted)
        .slice()
        .sort((a, b) => a.filename.localeCompare(b.filename)),
    [attachments, activeQuestId, linksVerified],
  )

  const questFiles = useMemo(
    () =>
      attachments
        .filter((attachment) => attachment.quest_id === activeQuestId && !attachment.is_link && !attachment.is_deleted)
        .slice()
        .sort((a, b) => a.filename.localeCompare(b.filename)),
    [attachments, activeQuestId],
  )

  const questCollections = useMemo(
    () =>
      collections
        .filter((collection) => collection.vault_id === activeQuest?.vault_id)
        .slice()
        .sort((a, b) => a.ordering_index.localeCompare(b.ordering_index)),
    [collections, activeQuest?.vault_id],
  )

  useEffect(() => {
    if (!activeQuestId) {
      return
    }
    void loadQuestDetails(activeQuestId).catch(error => {
      if (useQuestStore.getState().activeQuestId === activeQuestId) {
        setOperationError(error instanceof Error ? error.message : 'Could not load quest details. Reopen this task to retry.')
      }
    })
  }, [activeQuestId, loadQuestDetails])

  useEffect(() => {
    if (
      !activeQuest?.vault_id ||
      captureLinkLoadVaultIdRef.current === activeQuest.vault_id ||
      captures.some((capture) => capture.vault_id === activeQuest.vault_id)
    ) {
      return
    }
    captureLinkLoadVaultIdRef.current = activeQuest.vault_id
    void loadCaptures().catch(error => {
      if (useQuestStore.getState().activeQuestId === activeQuestId) {
        setAttachmentError(error instanceof Error ? error.message : 'Could not load Q Cards for linking.')
      }
    })
  }, [activeQuest?.vault_id, activeQuestId, captures, loadCaptures])

  useEffect(() => {
    setAiSummary(null)
    aiGeneration.current++
    setAiActions([])
    setAiError(null)
    setApplyingActions([])
    setAiBusyIntent(null)
    setAttachmentError(null)
    setOperationError(null)
    setPendingDelete(null)
    setSubtaskDraft('')
    setStepIdentity(null)
    setStepSubmitted(false)
    setAddingSubtask(false)
    setAddingReminder(false)
    setStepChange(null)
    pendingStepChange.current = null
    subtaskAttempt.current = null
    reminderAttempt.current = null
    linkAttempt.current = null
    setLinkRetry(false)
    setIsLinking(false)
    setLinkTargetId('')
    setLinkForm(null)
  }, [activeQuestId])

  if (!activeQuest) {
    return null
  }

  const persistQuest = async (updates: Partial<typeof activeQuest>, propagateError = false) => {
    return performAction(async () => {
      if (!native && textEditor.dirty && updates.status !== undefined) {
        throw new Error('Save details before changing task status, or close and keep the draft for later.')
      }
      const current = useQuestStore.getState().quests.find(quest => quest.id === activeQuest.id)
      if (!current || current.is_deleted) throw new Error('This task is no longer available.')
      await updateQuest({ ...current, ...updates })
    }, propagateError)
  }

  const performAction = async (action: () => Promise<unknown>, propagateError = false): Promise<boolean> => {
    const questId = activeQuest.id
    const guard = workspaceSessionGuard()
    setOperationError(null)
    try {
      await action()
      guard()
      return true
    } catch (error) {
      let current = true
      try { guard() } catch { current = false }
      if (current && mounted.current && useQuestStore.getState().activeQuestId === questId) {
        setOperationError(error instanceof Error ? error.message : 'Could not save this change. Please retry.')
      }
      if (propagateError) throw error
      return false
    }
  }

  const changeStep = async (id: string, run: (token: object) => Promise<void>, retry = false) => {
    const key = `step-change:${activeQuest.id}`
    if (creationLocks.current.has(key) || (pendingStepChange.current && !retry)) return
    const owned = pendingStepChange.current ?? { id, run, token: {} }
    pendingStepChange.current = owned
    creationLocks.current.add(key)
    setStepChange({ id: owned.id, busy: true })
    const saved = await performAction(() => owned.run(owned.token))
    creationLocks.current.delete(key)
    if (!mounted.current || useQuestStore.getState().activeQuestId !== activeQuest.id) return
    if (saved) { pendingStepChange.current = null; setStepChange(null) }
    else setStepChange({ id: owned.id, busy: false })
  }

  const createSubtask = async () => {
    const title = subtaskDraft.trim()
    const questId = activeQuest.id
    const key = `subtask:${questId}`
    if (!title || stepComposing || stepCheckpoint.paused || creationLocks.current.has(key)) return
    creationLocks.current.add(key)
    setAddingSubtask(true)
    if (subtaskAttempt.current?.title !== title) subtaskAttempt.current = { title, token: {} }
    const attempt = subtaskAttempt.current.token
    try {
      const saved = await performAction(async () => {
        const form = native ? null : await stepCheckpoint.beforeSubmit()
        if (!native && !form) throw new Error('Keep this step form before adding it.')
        if (!native) setStepSubmitted(true)
        await addSubtask(questId, title, attempt, form?.identity)
        if (!native) await stepCheckpoint.acknowledge()
      })
      if (saved && mounted.current && useQuestStore.getState().activeQuestId === questId) {
        subtaskAttempt.current = null
        setStepIdentity(null); setStepSubmitted(false); stepCheckpoint.reset()
        setSubtaskDraft(current => current.trim() === title ? '' : current)
      }
    } finally {
      creationLocks.current.delete(key)
      if (useQuestStore.getState().activeQuestId === questId) setAddingSubtask(false)
    }
  }

  const createReminder = async (value: string): Promise<boolean> => {
    const questId = activeQuest.id
    const key = `reminder:${questId}`
    if (!value || creationLocks.current.has(key)) return false
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) { setOperationError('Choose a valid reminder date and time.'); return false }
    creationLocks.current.add(key)
    setAddingReminder(true)
    const iso = date.toISOString()
    if (reminderAttempt.current?.value !== iso) reminderAttempt.current = { value: iso, token: {} }
    const attempt = reminderAttempt.current.token
    try {
      const saved = await performAction(() => addReminder(questId, iso, attempt), true)
      return saved
    } finally {
      creationLocks.current.delete(key)
      if (useQuestStore.getState().activeQuestId === questId) setAddingReminder(false)
    }
  }

  const requestAiActions = async (intent: string) => {
    if (!aiAllowed.current) return
    const questId = activeQuest.id
    const guard = workspaceSessionGuard()
    const generation = ++aiGeneration.current
    const current = () => {
      try { guard() } catch { return false }
      return mounted.current && aiAllowed.current && generation === aiGeneration.current && useQuestStore.getState().activeQuestId === questId
    }
    setAiBusyIntent(intent)
    setAiError(null)
    setAiSummary(null)
    setAiActions([])
    try {
      const response = await requestQuestAiProposals({ intent, questId })
      if (!current()) return
      setAiSummary(`${questProposalSource(response)}: ${response.summary}`)
      setAiActions(response.actions)
    } catch (error) {
      if (current()) setAiError(error instanceof Error ? error.message : 'AI proposals are unavailable.')
    } finally {
      if (current()) setAiBusyIntent(null)
    }
  }

  const acceptAiAction = async (action: QuestAiProposalAction) => {
    if (!aiAllowed.current || applyingActionsRef.current.has(action)) return
    const questId = activeQuest.id
    applyingActionsRef.current.add(action)
    setApplyingActions(current => [...current, action])
    setAiError(null)
    try {
      await acceptQuestAiProposal(action)
      if (useQuestStore.getState().activeQuestId === questId) setAiActions((actions) => actions.filter((candidate) => candidate !== action))
    } catch (error) {
      if (useQuestStore.getState().activeQuestId === questId) setAiError(error instanceof Error ? error.message : 'Could not apply proposal.')
    } finally {
      applyingActionsRef.current.delete(action)
      if (useQuestStore.getState().activeQuestId === questId) setApplyingActions(current => current.filter(candidate => candidate !== action))
    }
  }

  const linkTargetOptions: LinkTargetOption[] = (() => {
    if (linkTargetType === 'page') {
      return pages
        .filter((page) => page.vault_id === activeQuest.vault_id && !page.is_deleted)
        .map((page) => ({ id: page.id, title: page.title || 'Untitled page', subtitle: 'Page', revision: page.hlc_timestamp }))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
    if (linkTargetType === 'canvas') {
      return canvases
        .filter((canvas) => canvas.vault_id === activeQuest.vault_id && !canvas.is_deleted)
        .map((canvas) => ({ id: canvas.id, title: canvas.title || 'Untitled canvas', subtitle: 'Canvas', revision: canvas.hlc_timestamp }))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
    if (linkTargetType === 'q_card') {
      return captures
        .filter((capture) => capture.vault_id === activeQuest.vault_id && !capture.is_deleted)
        .map((capture) => ({ id: capture.id, title: capture.title || 'Untitled Q Card', subtitle: capture.body.slice(0, 80) || 'Q Card', revision: capture.hlc_timestamp }))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
    return calendarEvents
      .filter((event) => event.vault_id === activeQuest.vault_id && !event.is_deleted)
      .map((event) => ({ id: event.id, title: event.title || 'Untitled event', subtitle: formatCalendarWindow(event.start_time), revision: event.hlc_timestamp }))
      .sort((a, b) => a.title.localeCompare(b.title))
  })()

  const openQuestLink = async (attachment: QuestAttachment) => {
    if (openingLinkRequest.current) return
    if (attachment.link_available === false) {
      setAttachmentError('This linked item is unavailable. Refresh the original vault or remove the link.')
      return
    }
    const targetType = attachment.linked_entity_type
    const targetId = attachment.linked_entity_id
    if (!targetType || !targetId) {
      setAttachmentError('This link has an invalid reference. Remove it and add the item again.')
      return
    }
    const eligible = (item: { id: string; vault_id: string | null; is_deleted: boolean }) =>
      item.id === targetId && item.vault_id === activeQuest.vault_id && !item.is_deleted
    const target = targetType === 'page' ? pages.find(eligible) : targetType === 'canvas' ? canvases.find(eligible)
      : targetType === 'calendar_event' ? calendarEvents.find(eligible) : captures.find(eligible)
    if (!target) {
      setAttachmentError('This linked item is unavailable. Refresh the original vault or remove the link.')
      return
    }
    setAttachmentError(null)

    if (!native) {
      const guard = workspaceSessionGuard(), questId = activeQuest.id, vaultId = activeQuest.vault_id
      const current = () => {
        try { guard(); return mounted.current && useQuestStore.getState().activeQuestId === questId
          && useWorkspaceStore.getState().activeVaultId === vaultId } catch { return false }
      }
      const publish = (filename: string, available: boolean) => useQuestStore.setState(state => ({
        attachments: state.attachments.map(item => item.id === attachment.id && item.quest_id === questId
          ? { ...item, filename, linked_entity_title: filename, link_available: available } : item),
      }))
      openingLinkRequest.current = true; setOpeningLink(true)
      try {
        const rows = await invoke<QuestAttachment[]>('get_quest_attachments', { questId })
        if (!current()) return
        const fresh = rows.find(item => item.id === attachment.id && item.quest_id === questId && !item.is_deleted)
        if (!fresh || fresh.link_available !== true || fresh.storage_key !== attachment.storage_key
          || fresh.mime_type !== attachment.mime_type || typeof fresh.filename !== 'string') {
          publish('Linked item unavailable', false)
          throw new Error('This linked item is unavailable. Reopen the task to check its current access.')
        }
        publish(fresh.filename, true)
        if (targetType === 'calendar_event') {
          const event = calendarEvents.find(candidate => candidate.id === targetId)!
          setSelectedDate(event.start_time.split('T')[0]); setActiveEventId(targetId); setCalendarView('day')
        }
        const route = targetType === 'page' ? `page/${encodeURIComponent(targetId)}`
          : targetType === 'canvas' ? `canvas/${encodeURIComponent(targetId)}`
          : targetType === 'q_card' ? `inbox?capture=${encodeURIComponent(targetId)}` : 'calendar'
        window.dispatchEvent(new CustomEvent('synapse-open-entity', { detail: { route } }))
      } catch (failure) {
        if (current()) {
          publish('Linked item unavailable', false)
          setAttachmentError(failure instanceof Error ? failure.message : 'The source could not be checked. Reopen the task to retry.')
        }
      } finally { openingLinkRequest.current = false; if (current()) setOpeningLink(false) }
      return
    }

    if (targetType === 'page') {
      setActivePage(targetId)
      return
    }
    if (targetType === 'canvas') {
      setActiveCanvas(targetId)
      return
    }
    if (targetType === 'calendar_event') {
      const event = calendarEvents.find((candidate) => candidate.id === targetId)
      if (event) {
        setSelectedDate(event.start_time.split('T')[0] ?? new Date().toISOString().split('T')[0] ?? '')
      }
      setActiveEventId(targetId)
      setCalendarView('day')
      setActiveView('calendar')
      return
    }
    setActiveView('inbox')
  }

  const confirmPendingDelete = async () => {
    if (!pendingDelete || creationLocks.current.has('delete')) return
    const guard = workspaceSessionGuard()
    creationLocks.current.add('delete')
    setIsDeleting(true)
    try {
      if (pendingDelete.type === 'subtask') {
        await deleteSubtask(pendingDelete.id, pendingDelete)
      } else if (pendingDelete.type === 'reminder') {
        await deleteReminder(pendingDelete.id, pendingDelete)
      } else if (pendingDelete.type === 'attachment') {
        await deleteQuestAttachment(pendingDelete.id, pendingDelete)
      } else {
        if (textEditor.dirty) await textEditor.keep()
        if (!native && subtaskDraft.length) await stepCheckpoint.keep()
        await deleteQuest(pendingDelete.id)
        setActiveQuestId(null)
      }
      guard()
      if (mounted.current) setPendingDelete(null)
    } catch (error) {
      let current = true
      try { guard() } catch { current = false }
      if (current && mounted.current) {
        if (error instanceof ReminderRefreshRequiredError) setReminderRefreshRequest(pendingDelete)
        setOperationError(error instanceof Error ? error.message : 'Could not delete this item. Please retry.')
      }
    } finally {
      creationLocks.current.delete('delete')
      if (mounted.current) setIsDeleting(false)
    }
  }

  const pendingDeleteTitle =
    pendingDelete?.type === 'subtask'
      ? `Delete subtask "${pendingDelete.title}"?`
      : pendingDelete?.type === 'reminder'
        ? 'Delete quest reminder?'
        : pendingDelete?.type === 'attachment'
          ? `Remove "${pendingDelete.title}" from this quest?`
          : pendingDelete
            ? `Delete "${pendingDelete.title}"?`
            : ''
  const pendingDeleteBody =
    pendingDelete?.type === 'subtask'
      ? 'This subtask will be removed from the quest.'
      : pendingDelete?.type === 'reminder'
        ? 'This reminder will be removed from the quest.'
      : pendingDelete?.type === 'attachment'
        ? 'This attachment will be removed from the quest.'
          : 'This quest will be removed from your active quest list.'

  const detailBusy = textEditor.saving || addingSubtask || addingReminder || isLinking || isDeleting || privacySaving
    || !!stepChange?.busy || applyingActions.length > 0
  const closeDetails = async (origin: HTMLElement) => {
    if (closing.current || detailBusy || navigation?.blocked) return
    closing.current = true
    const guard = workspaceSessionGuard()
    try {
      if (navigation && !await navigation.requestLeave(origin)) return
      guard()
      if (!mounted.current || useQuestStore.getState().activeQuestId !== activeQuest.id) return
      setActiveQuestId(null); onClosed?.(activeQuest.id)
    } catch (error) {
      try { guard() } catch { return }
      if (mounted.current && useQuestStore.getState().activeQuestId === activeQuest.id) {
        setOperationError(error instanceof Error ? error.message : 'Could not close task details. Keep this task open and retry.')
      }
    } finally { closing.current = false }
  }

  return (
    <>
      <InspectorFrame bodyRef={detailBody} bodyClassName="quest-detail-body" className="quest-detail-frame" heading={<>
        <div className="quest-detail-heading">
          <h2 className="quest-detail-heading-title">Quest details</h2>
          <div className="quest-detail-heading-actions">
            <IconButton icon={X} label="Close quest details" className="quest-detail-close" disabled={detailBusy} autoFocus
              onClick={event => { void closeDetails(event.currentTarget) }} />
          </div>
        </div>
        {!native && <div className="quest-detail-save-status">
          <Button size="sm" aria-busy={textEditor.saving} disabled={!textEditor.dirty || textEditor.paused || textEditor.saving}
            onClick={() => { void textEditor.save(); if (!textEditor.values.title.trim()) titleInput.current?.focus() }}>Save details</Button>
          <span role="status">{textEditor.saving ? 'Saving details...' : textEditor.saved ? 'Details saved'
            : textEditor.dirty ? textEditor.state.status === 'kept' ? 'Unsaved details kept on this device' : 'Unsaved details' : ''}</span>
          {textEditor.state.status === 'error' && <Button size="sm" variant="ghost" onClick={() => void textEditor.retryStorage()}>Retry device draft</Button>}
        </div>}
      </>}>
        <input
          key={`quest-title-${activeQuest.id}`}
          ref={titleInput}
          data-detail-field="title"
          aria-label="Quest title"
          className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-base font-semibold text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
          value={native ? undefined : textEditor.values.title}
          defaultValue={native ? activeQuest.title : undefined}
          disabled={textEditor.paused}
          aria-invalid={textEditor.errorField === 'title'}
          aria-describedby={textEditor.error ? `quest-text-error-${activeQuest.id}` : undefined}
          onChange={event => { if (!native) textEditor.change('title', event.currentTarget.value) }}
          onBlur={native ? event => {
            const title = event.currentTarget.value.trim()
            if (!title) event.currentTarget.value = activeQuest.title
            else if (title !== activeQuest.title) void persistQuest({ title })
          } : undefined}
          onCompositionStart={textEditor.beginComposition}
          onCompositionEnd={textEditor.finishComposition}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (native) event.currentTarget.blur()
              else void textEditor.save()
            }
          }}
        />

        {(textEditor.error || textEditor.state.error) && <p id={`quest-text-error-${activeQuest.id}`} role="alert" className="mt-2 text-sm text-[var(--color-danger)]">{textEditor.error ?? textEditor.state.error}</p>}

        {operationError && !pendingDelete && <p role="alert" className="mt-3 text-sm text-[var(--color-danger)]">{operationError}</p>}

        <div className="quest-ai-card mt-3 rounded-[var(--radius-sm)] px-3 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Quest Progress</span>
            <span className="text-sm font-semibold text-[var(--accent)]">{progress}%</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--surface-1)]">
            <span className="quest-progress-fill block h-full rounded-[var(--radius-pill)] bg-[var(--accent)]" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-2 text-xs text-[var(--text-secondary)]">{statusLabel(activeQuest.status)}</div>
        </div>

        <label className="mt-3 flex items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={isInMyDay}
            aria-describedby={isDueToday ? 'quest-daily-pin-help' : undefined}
            disabled={savingQuestIds.includes(activeQuest.id) || (!native && (textEditor.dirty || textEditor.saving || textEditor.paused))}
            onChange={(event) => { const checked = event.target.checked; void performAction(() => setQuestMyDay(activeQuest.id, checked)) }}
            className="accent-[var(--accent)]"
          />
          My Day
        </label>

        {isDueToday && <p id="quest-daily-pin-help" className="mt-1 text-xs text-[var(--text-secondary)]">Due today, so this Quest appears automatically. My Day controls your daily pin.</p>}

        <div className="mt-4 grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Icon
            <input
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={native ? activeQuest.icon_emoji ?? '' : textEditor.values.icon_emoji}
              disabled={textEditor.paused}
              onChange={(event) => { if (native) void persistQuest({ icon_emoji: event.target.value.trim() || null }); else textEditor.change('icon_emoji', event.target.value) }}
              onCompositionStart={textEditor.beginComposition}
              onCompositionEnd={textEditor.finishComposition}
              placeholder="Q"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Category
            <input
              list="quest-category-options"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={native ? activeQuest.category ?? '' : textEditor.values.category}
              disabled={textEditor.paused}
              onChange={(event) => { if (native) void persistQuest({ category: event.target.value.trim() || null }); else textEditor.change('category', event.target.value) }}
              onCompositionStart={textEditor.beginComposition}
              onCompositionEnd={textEditor.finishComposition}
              placeholder="Main Quest"
            />
            <datalist id="quest-category-options">
              {QUEST_CATEGORY_OPTIONS.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </label>
          <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>Status</span>
            <Select<NonNullable<typeof activeQuest>['status']>
              layer="sheet"
              ariaLabel="Status"
              value={activeQuest.status}
              disabled={!native && (textEditor.dirty || textEditor.saving || textEditor.paused)}
              onValueChange={(status) => void persistQuest({ status })}
              options={[
                { value: 'backlog', label: 'Backlog' },
                { value: 'todo', label: 'Not Started' },
                { value: 'in_progress', label: 'In Progress' },
                { value: 'done', label: 'Completed' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>Priority</span>
            <Select<NonNullable<typeof activeQuest>['priority']>
              layer="sheet"
              ariaLabel="Priority"
              value={native ? activeQuest.priority : textEditor.values.priority}
              disabled={textEditor.paused}
              onValueChange={(priority) => { if (native) void persistQuest({ priority }); else textEditor.change('priority', priority) }}
              options={[
                { value: 'none', label: 'None' }, { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' },
                { value: 'urgent', label: 'Urgent' },
              ]}
            />
          </div>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Estimate
            <input
              type={native ? 'number' : 'text'}
              inputMode="numeric"
              min={native ? 0 : undefined}
              max={native ? 1440 : undefined}
              data-detail-field="estimate_minutes"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={native ? activeQuest.estimate_minutes ?? '' : textEditor.values.estimate_minutes}
              disabled={textEditor.paused}
              aria-invalid={textEditor.errorField === 'estimate_minutes'}
              aria-describedby={textEditor.errorField === 'estimate_minutes' ? `quest-text-error-${activeQuest.id}` : undefined}
              onChange={(event) => {
                const value = event.target.value
                if (native) void persistQuest({ estimate_minutes: value ? Number(value) : null })
                else textEditor.change('estimate_minutes', value)
              }}
              placeholder="Minutes"
            />
          </label>
          <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>Energy</span>
            <Select<NonNullable<NonNullable<typeof activeQuest>['energy_level']> | '__unspecified'>
              layer="sheet"
              ariaLabel="Energy"
              value={(native ? activeQuest.energy_level : textEditor.values.energy_level) ?? '__unspecified'}
              disabled={textEditor.paused}
              onValueChange={(energy) => { const value = energy === '__unspecified' ? null : energy;
                if (native) void persistQuest({ energy_level: value }); else textEditor.change('energy_level', value) }}
              options={[
                { value: '__unspecified', label: 'Unspecified' }, { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>Collection</span>
            <Select
              layer="sheet"
              ariaLabel="Collection"
              value={(native ? activeQuest.collection_id : textEditor.values.collection_id) ?? '__tasks'}
              disabled={textEditor.paused}
              onValueChange={(collectionId) => { const value = collectionId === '__tasks' ? null : collectionId;
                if (native) void persistQuest({ collection_id: value }); else textEditor.change('collection_id', value) }}
              options={[{ value: '__tasks', label: 'Tasks' }, ...questCollections.map(collection => ({ value: collection.id, label: collection.name }))]}
            />
          </div>
          <div className="quest-schedule-property">
            <span>Start date</span>
            <QuestSchedulePopover key={`start-${activeQuest.id}`} kind="start" label="Start date" value={native ? activeQuest.start_date : textEditor.values.start_date}
              disabled={textEditor.paused}
              onApply={async value => { if (native) return persistQuest({ start_date: value }, true);
                textEditor.change('start_date', value); await textEditor.keep(); return true }}>
              {questScheduleLabel(native ? activeQuest.start_date : textEditor.values.start_date)}</QuestSchedulePopover>
          </div>
          <div className="quest-schedule-property">
            <span>Due date</span>
            <QuestSchedulePopover key={`due-${activeQuest.id}`} kind="due" label="Due date" value={native ? activeQuest.due_date : textEditor.values.due_date}
              disabled={textEditor.paused}
              onApply={async value => { if (native) return persistQuest({ due_date: value }, true);
                textEditor.change('due_date', value); await textEditor.keep(); return true }}>
              {questScheduleLabel(native ? activeQuest.due_date : textEditor.values.due_date)}</QuestSchedulePopover>
          </div>
          <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <span>Recurrence</span>
            <Select
              layer="sheet"
              ariaLabel="Recurrence"
              value={recurrenceOptionFromRule(native ? activeQuest.rrule : textEditor.values.rrule) || '__none'}
              disabled={textEditor.paused}
              onValueChange={(option) => { const rrule = recurrenceRuleForOption(option === '__none' ? '' : option, native ? activeQuest.due_date : textEditor.values.due_date);
                if (native) void persistQuest({ rrule }); else textEditor.change('rrule', rrule) }}
              options={[
                { value: '__none', label: 'None' }, { value: 'daily', label: 'Daily' },
                { value: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', label: 'Weekdays' },
                { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' },
                ...((native ? activeQuest.rrule : textEditor.values.rrule) && !['daily', 'weekly', 'monthly', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'].includes(recurrenceOptionFromRule(native ? activeQuest.rrule : textEditor.values.rrule))
                  ? [{ value: (native ? activeQuest.rrule : textEditor.values.rrule) ?? '__none', label: 'Custom' }] : []),
              ]}
            />
          </div>
        </div>

        {activeQuest.rrule && activeQuest.due_date ? (
          <button
            type="button"
            disabled={!native && (textEditor.dirty || textEditor.saving || textEditor.paused)}
            className="mt-3 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-left text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
            onClick={() => void performAction(() => skipQuestOccurrence(activeQuest.id))}
          >
            Skip current recurrence
          </button>
        ) : null}

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Description
          <textarea
            key={`quest-notes-${activeQuest.id}`}
            className="min-h-28 resize-none rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
            value={native ? undefined : textEditor.values.description}
            defaultValue={native ? activeQuest.description ?? '' : undefined}
            disabled={textEditor.paused}
            onChange={event => { if (!native) textEditor.change('description', event.currentTarget.value) }}
            onBlur={native ? event => {
              const description = event.currentTarget.value.trim() || null
              if (description !== activeQuest.description) void persistQuest({ description })
            } : undefined}
            onCompositionStart={textEditor.beginComposition}
            onCompositionEnd={textEditor.finishComposition}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (native) event.currentTarget.blur()
                else void textEditor.save()
              }
            }}
          />
        </label>

        <section className="mt-5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Subtasks</h3>
          <div className="flex flex-col gap-2">
            {questSubtasks.map((subtask, index) => (
              <div
                key={subtask.id}
                className="quest-interactive flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)]"
              >
                <label className="flex min-w-0 flex-1 items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-[var(--accent)]"
                    checked={subtask.is_completed}
                    disabled={!!stepChange || addingSubtask || isDeleting}
                    onChange={() => void changeStep(subtask.id, token => toggleSubtask(subtask.id, token))}
                  />
                  <span className={`truncate text-[var(--text-primary)]${subtask.is_completed ? ' line-through' : ''}`}>
                    {subtask.title}
                  </span>
                </label>
                <IconButton icon={ArrowUp} label={`Move ${subtask.title} up`}
                  disabled={index === 0 || !!stepChange || addingSubtask || isDeleting}
                  onClick={() => {
                    const beforeSubtask = questSubtasks[index - 2] ?? null
                    const afterSubtask = questSubtasks[index - 1] ?? null
                    void changeStep(subtask.id, token => reorderSubtask(subtask.id, {
                      beforeSubtaskId: beforeSubtask?.id ?? null,
                      afterSubtaskId: afterSubtask?.id ?? null,
                    }, token))
                  }}
                />
                <IconButton icon={ArrowDown} label={`Move ${subtask.title} down`}
                  disabled={index === questSubtasks.length - 1 || !!stepChange || addingSubtask || isDeleting}
                  onClick={() => {
                    const beforeSubtask = questSubtasks[index + 1] ?? null
                    const afterSubtask = questSubtasks[index + 2] ?? null
                    void changeStep(subtask.id, token => reorderSubtask(subtask.id, {
                      beforeSubtaskId: beforeSubtask?.id ?? null,
                      afterSubtaskId: afterSubtask?.id ?? null,
                    }, token))
                  }}
                />
                <IconButton icon={Trash2} label={`Delete ${subtask.title}`}
                  disabled={!!stepChange || addingSubtask || isDeleting}
                  onClick={event => setPendingDelete({ type: 'subtask', id: subtask.id, title: subtask.title, returnFocus: event.currentTarget })}
                />
              </div>
            ))}
            {stepChange && <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--text-secondary)]">
              <span>{stepChange.busy ? 'Saving step...' : 'Step change needs attention.'}</span>
              {!stepChange.busy && <Button variant="ghost" size="sm" onClick={() => {
                const pending = pendingStepChange.current
                if (pending) void changeStep(pending.id, pending.run, true)
              }}>Retry step change</Button>}
            </div>}
            <div className="flex items-center gap-2">
            <input
              disabled={addingSubtask || !!stepChange || isDeleting || stepCheckpoint.paused || (!native && stepSubmitted)}
              aria-label="New subtask"
              aria-busy={addingSubtask}
              value={subtaskDraft}
              onChange={(event) => {
                setSubtaskDraft(event.target.value)
                if (!native && !stepIdentity) {
                  try { setStepIdentity(newQuestStepIdentity(questSubtasks.at(-1)?.ordering_index)) }
                  catch { setOperationError('The saved step order needs repair. Keep this tab open and refresh the task before adding a step.') }
                }
              }}
              onCompositionStart={() => setStepComposing(true)}
              onCompositionEnd={() => setStepComposing(false)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  void createSubtask()
                }
              }}
              placeholder="+ Add subtask"
              className="min-w-0 flex-1 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            <IconButton icon={Plus} label="Add subtask" aria-busy={addingSubtask}
              disabled={addingSubtask || !subtaskDraft.trim() || stepComposing || stepCheckpoint.paused || !!stepChange || isDeleting} onClick={() => void createSubtask()} />
            </div>
            {!native && stepValues && <div className="text-xs text-[var(--text-secondary)]" aria-live="polite">
              {stepCheckpoint.state.status === 'error' ? <><p role="alert">{stepCheckpoint.state.error}</p><Button type="button" variant="ghost" disabled={addingSubtask} onClick={() => void performAction(stepCheckpoint.keep)}>Retry keeping step draft</Button></>
                : stepCheckpoint.state.status === 'pending' ? <p>Keeping step draft on this device...</p>
                  : stepCheckpoint.state.status === 'kept' ? <p>{stepSubmitted ? 'Submitted step retained for unchanged retry.' : 'Step draft kept on this device.'}</p> : null}
            </div>}
          </div>
        </section>

        <section className="mt-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Reminders</h3>
            <QuestSchedulePopover key={`reminder-${activeQuest.id}`} kind="reminder" label="Add reminder" value={null}
              allowClear={false} disabled={addingReminder} onApply={value => value ? createReminder(value) : false} />
          </div>
          <div className="flex flex-col gap-2">
            {questReminders.map((reminder) => (
              <div
                key={reminder.id}
                className="quest-interactive flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)]"
              >
                <span className="text-[var(--text-primary)]">Reminder: {formatReminder(reminder.remind_at)}</span>
                <IconButton icon={Trash2} label={`Delete reminder for ${formatReminder(reminder.remind_at)}`}
                  disabled={isDeleting || addingReminder}
                  onClick={event => setPendingDelete({ type: 'reminder', id: reminder.id, title: activeQuest.title, returnFocus: event.currentTarget })} />
              </div>
            ))}
          </div>
        </section>

        <section className="mt-5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Attachments & Links</h3>
          <div className="flex flex-col gap-2">
            {!native && activeQuest.vault_id === activeVaultId && vaults.some(vault => vault.id === activeVaultId
              && vault.user_id === userId && vault.vault_type === 'cloud' && !vault.is_deleted)
              && <DirectFilingSource vaultId={activeQuest.vault_id} targetId={activeQuest.id} kind="quest" />}
            {questFiles.length === 0 && questLinks.length === 0 ? (
              <p className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] px-2 py-2 text-sm text-[var(--text-muted)]">
                No attached files or links.
              </p>
            ) : null}

            {questFiles.map((attachment) => (
              <div
                key={attachment.id}
                className="quest-interactive flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-1.5 text-sm"
              >
                <button
                  className="min-w-0 flex-1 text-left text-[var(--text-primary)] transition-colors hover:text-[var(--accent)] disabled:text-[var(--text-muted)]"
                  disabled={attachment.upload_status !== 'cloud_r2'}
                  aria-label={`Download ${attachment.filename}`}
                  onClick={() => {
                    setAttachmentError(null)
                    const questId = activeQuest.id
                    void openQuestAttachment(attachment.id).catch(error => {
                      if (useQuestStore.getState().activeQuestId === questId) setAttachmentError(error instanceof Error ? error.message : 'Download failed. Retry this file.')
                    })
                  }}
                >
                  <span className="block truncate">{attachment.filename}</span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    {formatAttachmentSize(attachment.size_bytes)} - {attachmentStatusLabel(attachment.upload_status)}
                  </span>
                </button>
                <IconButton icon={Trash2} label={`Remove ${attachment.filename}`} className="text-[var(--danger)]"
                  onClick={event =>
                    setPendingDelete({
                      type: 'attachment',
                      id: attachment.id,
                      title: attachment.filename,
                      returnFocus: event.currentTarget,
                    })
                  }
                />
              </div>
            ))}

            {questLinks.map((attachment) => (
              <div
                key={attachment.id}
                className="quest-interactive flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-1.5 text-sm"
              >
                <button
                  className="min-w-0 flex-1 text-left text-[var(--text-primary)] transition-colors hover:text-[var(--accent)]"
                  aria-label={`Open ${attachment.linked_entity_title ?? attachment.filename}`}
                  disabled={attachment.link_available === false || openingLink}
                  aria-busy={openingLink}
                  onClick={() => { void openQuestLink(attachment) }}
                >
                  <span className="block truncate">{attachment.linked_entity_title ?? attachment.filename}</span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    {attachment.linked_entity_type ? LINK_TYPE_LABELS[attachment.linked_entity_type] : 'Linked entity'}
                  </span>
                </button>
                <IconButton icon={Trash2} label={`Remove link to ${attachment.linked_entity_title ?? attachment.filename}`} className="text-[var(--danger)]"
                  onClick={event =>
                    setPendingDelete({
                      type: 'attachment',
                      id: attachment.id,
                      title: attachment.linked_entity_title ?? attachment.filename,
                      returnFocus: event.currentTarget,
                    })
                  }
                />
              </div>
            ))}

            {attachmentError && attachmentError !== linkCheckpoint.state.error ? (
              <p role="alert" className="rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-surface)] px-2 py-1.5 text-xs text-[var(--danger)]">
                {attachmentError}
              </p>
            ) : null}

            {vaults.find(vault => vault.id === activeQuest.vault_id)?.vault_type === 'local'
              ? <p className="text-xs text-[var(--text-muted)]">Cloud file uploads are unavailable in local vaults.</p>
              : <FileUpload key={activeQuest.id} upload={(file, signal) => uploadQuestAttachment(activeQuest.id, file, signal)} />}

            <div className="quest-link-controls">
              <Select layer="sheet" value={linkTargetType} ariaLabel="Linked item type" disabled={isLinking || linkRetry || linkCheckpoint.paused}
                options={(Object.keys(LINK_TYPE_LABELS) as QuestLinkedEntityType[]).map(value => ({ value, label: LINK_TYPE_LABELS[value] }))}
                onValueChange={value => {
                  if (value === linkTargetType) return
                  const guard = workspaceSessionGuard(), questId = activeQuest.id
                  setIsLinking(true)
                  void linkCheckpoint.close().then(() => {
                    guard()
                    if (mounted.current && useQuestStore.getState().activeQuestId === questId) setLinkTargetType(value)
                  }).catch(error => { try { guard() } catch { return }
                    if (mounted.current) setAttachmentError(error instanceof Error ? error.message : 'Keep the current selection before choosing another type.') })
                    .finally(() => { try { guard() } catch { return }; if (mounted.current) setIsLinking(false) })
                }} />
              <Select layer="sheet" value={linkTargetId} ariaLabel="Linked item" placeholder="Select target" disabled={isLinking || linkRetry || linkCheckpoint.paused}
                options={linkTargetOptions.map(option => ({ value: option.id, label: `${option.title} - ${option.subtitle}` }))}
                onValueChange={value => {
                  const target = linkTargetOptions.find(option => option.id === value)
                  if (!target) return
                  setLinkTargetId(value)
                  if (!native) setLinkForm(previous => ({ questId: activeQuest.id,
                    identity: previous?.identity ?? newQuestLinkIdentity(),
                    parent: previous?.parent ?? { title: activeQuest.title, revision: activeQuest.hlc_timestamp },
                    target: { type: linkTargetType, id: target.id, title: target.title, revision: target.revision } }))
                }} />
              <Button type="button" variant="ghost" size="sm" className="inline-flex w-24 shrink-0 items-center justify-center gap-1 whitespace-nowrap" style={{ padding: '0 8px' }} aria-busy={isLinking}
                disabled={!linkTargetId || isLinking || linkCheckpoint.paused}
                onClick={() => {
                  const key = `link:${activeQuest.id}`
                  if (creationLocks.current.has(key)) return
                  const selectedTarget = linkTargetOptions.find((option) => option.id === linkTargetId)
                  if (!linkAttempt.current && !selectedTarget) {
                    setAttachmentError('This target is unavailable. Refresh and choose an active item in this vault.')
                    return
                  }
                  if (!linkAttempt.current && selectedTarget) {
                    if (!native && (!linkForm || linkForm.target.id !== linkTargetId || linkForm.target.type !== linkTargetType)) {
                      setAttachmentError('Choose the source again before linking it.'); return
                    }
                    linkAttempt.current = { type: linkTargetType, id: selectedTarget.id, title: linkForm?.target.title ?? selectedTarget.title,
                      token: {}, retained: false, revisions: !native && linkForm ? { quest_hlc: linkForm.parent.revision, target_hlc: linkForm.target.revision } : undefined,
                      identity: !native && linkForm ? linkForm.identity : undefined }
                  }
                  const attempt = linkAttempt.current
                  if (!attempt) return
                  const questId = activeQuest.id
                  const guard = workspaceSessionGuard()
                  const current = () => {
                    try { guard() } catch { return false }
                    return mounted.current && useQuestStore.getState().activeQuestId === questId
                  }
                  creationLocks.current.add(key)
                  setIsLinking(true)
                  setAttachmentError(null)
                  void (async () => {
                    if (!native && !attempt.retained) { await linkCheckpoint.beforeSubmit(); attempt.retained = true }
                    guard()
                    await linkQuestEntity(questId, attempt.type, attempt.id, attempt.title, attempt.token, attempt.revisions, attempt.identity)
                    guard()
                    if (!native) await linkCheckpoint.acknowledge()
                    if (current()) { linkCheckpoint.reset(); leaveLinkForm() }
                  })()
                    .catch(error => { if (current()) {
                      if (!native && !attempt.retained) { linkAttempt.current = null; setLinkRetry(false) }
                      else setLinkRetry(true)
                      setAttachmentError(error instanceof Error ? error.message : 'Link save was not confirmed. Retry the same change.')
                    } })
                    .finally(() => { creationLocks.current.delete(key); if (current()) setIsLinking(false) })
                }}
              >
                <Link2 size={14} className="shrink-0" aria-hidden="true" /> <span>{linkRetry ? 'Retry link' : 'Link'}</span>
              </Button>
            </div>
            {!native && linkCheckpoint.state.error && <p role="alert" className="research-error">{linkCheckpoint.state.error} <Button type="button" variant="ghost" size="sm" disabled={isLinking || linkRetry} onClick={() => {
              const guard = workspaceSessionGuard(), questId = activeQuest.id, message = linkCheckpoint.state.error
              const current = () => { try { guard(); return mounted.current && useQuestStore.getState().activeQuestId === questId } catch { return false } }
              void linkCheckpoint.keep().then(() => { if (current()) setAttachmentError(value => value === message ? null : value) })
                .catch(error => { if (current()) setAttachmentError(error instanceof Error ? error.message : 'Could not keep the selection.') })
            }}>Retry keeping selection</Button></p>}
            {!native && linkForm && !linkRetry && linkCheckpoint.state.status === 'kept' && <p role="status" className="text-xs text-[var(--text-secondary)]">Link selection kept on this device. Not linked yet.</p>}
            {linkRetry && <p role="status" className="text-xs text-[var(--text-muted)]">Retry retains the original item. In the browser, close and review Recovery to resolve a rejected change.</p>}
          </div>
        </section>

        <section aria-labelledby={`quest-ai-heading-${activeQuest.id}`} className="mt-5 [border-top:var(--border-subtle)] pt-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 id={`quest-ai-heading-${activeQuest.id}`} className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">AI Suggestions</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">Review proposals before anything changes.</p>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-sm text-[var(--text-primary)]">Exclude from AI</span>
            <Switch label="Exclude quest from AI" checked={native ? activeQuest.exclude_from_ai : textEditor.values.exclude_from_ai}
              describedBy={`quest-ai-privacy-${activeQuest.id}`} disabled={detailBusy || textEditor.paused || !!navigation?.blocked}
              onCheckedChange={checked => {
                aiAllowed.current = false
                aiGeneration.current++
                setAiActions([]); setAiSummary(null); setAiError(null); setAiBusyIntent(null)
                if (!native) { textEditor.change('exclude_from_ai', checked); return }
                const key = `privacy:${activeQuest.id}`
                if (creationLocks.current.has(key)) return
                const guard = workspaceSessionGuard(), questId = activeQuest.id
                creationLocks.current.add(key); setPrivacySaving(true)
                void persistQuest({ exclude_from_ai: checked }).finally(() => {
                  creationLocks.current.delete(key)
                  try { guard() } catch { return }
                  if (mounted.current && useQuestStore.getState().activeQuestId === questId) setPrivacySaving(false)
                })
              }} />
          </div>
          <p id={`quest-ai-privacy-${activeQuest.id}`} className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">
            Excluded quests are not used in future AI requests. Previous conversations and proposals are not erased.
          </p>
          {aiUnavailableReason && <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">{aiUnavailableReason}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="ghost"
              disabled={aiBusyIntent !== null || aiUnavailableReason !== null}
              onClick={() => void requestAiActions('break_into_subtasks')}
            >
              {aiBusyIntent === 'break_into_subtasks' ? <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <ListChecks size={16} aria-hidden="true" />}
              Break into steps
            </Button>
            <Button size="sm" variant="ghost"
              disabled={aiBusyIntent !== null || aiUnavailableReason !== null}
              onClick={() => void requestAiActions('suggest_schedule')}
            >
              {aiBusyIntent === 'suggest_schedule' ? <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <CalendarDays size={16} aria-hidden="true" />}
              Suggest schedule
            </Button>
            <Button size="sm" variant="ghost"
              disabled={aiBusyIntent !== null || aiUnavailableReason !== null}
              onClick={() => void requestAiActions('plan_my_day')}
            >
              {aiBusyIntent === 'plan_my_day' ? <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Focus size={16} aria-hidden="true" />}
              Add focus suggestion
            </Button>
          </div>
          {aiSummary ? <p className="mt-3 text-xs text-[var(--text-muted)]">{aiSummary}</p> : null}
          {aiError ? (
            <p role="alert" className="mt-3 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-surface)] px-2 py-1.5 text-xs text-[var(--danger)]">
              {aiError}
            </p>
          ) : null}
          {aiActions.length > 0 ? (
            <div className="mt-3 space-y-2">
              {aiActions.map((action) => (
                <article aria-label={action.label} aria-busy={applyingActions.includes(action)} key={`${action.type}-${action.label}`} className="quest-ai-review quest-interactive rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-1)] p-3">
                  <div className="flex flex-col gap-3">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-semibold text-[var(--text-primary)]">{action.label}</p>
                      <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">{action.rationale}</p>
                      <QuestAiProposalDetails action={action} />
                      <p title="Self-reported model or rule estimate, not a measured probability." className="mt-1 text-[11px] text-[var(--text-muted)]">{Math.round(action.confidence * 100)}% suggested confidence</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm"
                        disabled={applyingActions.includes(action) || aiUnavailableReason !== null}
                        onClick={() => void acceptAiAction(action)}
                      >
                        {applyingActions.includes(action) ? <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Check size={16} aria-hidden="true" />}
                        Accept
                      </Button>
                      <Button size="sm" variant="ghost"
                        disabled={applyingActions.includes(action)}
                        onClick={() => setAiActions((actions) => actions.filter((candidate) => candidate !== action))}
                      >
                        <X size={16} aria-hidden="true" />
                        Dismiss
                      </Button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : null}
        </section>

        <KnowledgeGraphPanel entityType="quest" entityId={activeQuest.id} vaultId={activeQuest.vault_id} />

        <button
          className="mt-6 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-surface)] px-3 py-2 text-sm text-[var(--danger)] transition-colors hover:bg-[var(--surface-2)]"
          onClick={event => setPendingDelete({ type: 'quest', id: activeQuest.id, title: activeQuest.title, returnFocus: event.currentTarget })}
        >
          Delete Quest
        </button>
      </InspectorFrame>

      {pendingDelete && (
        <ConfirmDialog
          returnFocus={pendingDelete.returnFocus}
          title={pendingDeleteTitle}
          body={pendingDeleteBody}
          confirmLabel={pendingDelete === reminderRefreshRequest ? 'Refresh' : pendingDelete.type === 'attachment' ? 'Remove' : 'Delete'}
          isDanger={pendingDelete !== reminderRefreshRequest}
          isBusy={isDeleting}
          error={operationError}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmPendingDelete()}
        />
      )}
    </>
  )
}
