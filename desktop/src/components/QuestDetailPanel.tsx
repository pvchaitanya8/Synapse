import { useEffect, useMemo, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import KnowledgeGraphPanel from './KnowledgeGraphPanel'
import { useCalendarStore } from '../store/calendarStore'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore, type QuestAiProposalAction, type QuestAttachment, type QuestLinkedEntityType } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'

type LinkTargetOption = {
  id: string
  title: string
  subtitle: string
}

type PendingQuestDelete =
  | { type: 'subtask'; id: string; title: string }
  | { type: 'reminder'; id: string; title: string }
  | { type: 'attachment'; id: string; title: string }
  | { type: 'quest'; id: string; title: string }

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

function toDateInputValue(value: string | null): string {
  if (!value) {
    return ''
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return date.toISOString().slice(0, 10)
}

function localDateInputFromDate(value: Date): string {
  const month = `${value.getMonth() + 1}`.padStart(2, '0')
  const day = `${value.getDate()}`.padStart(2, '0')
  return `${value.getFullYear()}-${month}-${day}`
}

function todayDateInput(): string {
  return localDateInputFromDate(new Date())
}

function tomorrowDateInput(): string {
  const now = new Date()
  return localDateInputFromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))
}

function nextWeekDateInput(): string {
  const now = new Date()
  return localDateInputFromDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7))
}

function reminderLaterTodayIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.max(now.getHours() + 2, 17), 0, 0).toISOString()
}

function reminderTomorrowMorningIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0).toISOString()
}

function reminderThisWeekendIso(): string {
  const now = new Date()
  const daysUntilSaturday = (6 - now.getDay() + 7) % 7 || 7
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilSaturday, 10, 0, 0).toISOString()
}

function thisWeekendDateInput(): string {
  return localDateInputFromDate(new Date(reminderThisWeekendIso()))
}

function dateInputToIso(value: string): string {
  return new Date(`${value}T00:00:00`).toISOString()
}

function dateTimeInputToIso(value: string): string {
  return new Date(value).toISOString()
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
  if (rrule.startsWith('FREQ=WEEKLY;BYDAY=')) {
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

function DetailDueDatePopover({ onApply }: { onApply: (value: string | null) => void }) {
  return (
    <div data-quest-detail-floating="true" className="quest-floating absolute right-0 top-8 z-30 w-64 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] p-3 shadow-[var(--shadow-card)]">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(todayDateInput()))}>
          Today
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(tomorrowDateInput()))}>
          Tomorrow
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(thisWeekendDateInput()))}>
          Weekend
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(nextWeekDateInput()))}>
          Next week
        </button>
      </div>
      <label className="mt-2 block text-xs text-[var(--text-muted)]">
        Pick date
        <input
          type="date"
          className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
          onChange={(event) => {
            if (event.target.value) onApply(dateInputToIso(event.target.value))
          }}
        />
      </label>
      <label className="mt-2 block text-xs text-[var(--text-muted)]">
        Pick date & time
        <input
          type="datetime-local"
          className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
          onChange={(event) => {
            if (event.target.value) onApply(dateTimeInputToIso(event.target.value))
          }}
        />
      </label>
      <button type="button" className="mt-2 w-full rounded-[var(--radius-sm)] px-2 py-1.5 text-xs text-[var(--text-muted)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={() => onApply(null)}>
        Clear
      </button>
    </div>
  )
}

function DetailReminderPopover({ onApply }: { onApply: (value: string | null) => void }) {
  return (
    <div data-quest-detail-floating="true" className="quest-floating absolute right-0 top-9 z-30 w-64 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] p-3 shadow-[var(--shadow-card)]">
      <div className="grid gap-2">
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(reminderLaterTodayIso())}>
          Later today
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(reminderTomorrowMorningIso())}>
          Tomorrow morning
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--surface-1)] px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(reminderThisWeekendIso())}>
          This weekend
        </button>
      </div>
      <label className="mt-2 block text-xs text-[var(--text-muted)]">
        Custom
        <input
          type="datetime-local"
          className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
          onChange={(event) => {
            if (event.target.value) onApply(dateTimeInputToIso(event.target.value))
          }}
        />
      </label>
    </div>
  )
}

export default function QuestDetailPanel() {
  const quests = useQuestStore((state) => state.quests)
  const collections = useQuestStore((state) => state.collections)
  const subtasks = useQuestStore((state) => state.subtasks)
  const reminders = useQuestStore((state) => state.reminders)
  const attachments = useQuestStore((state) => state.attachments)
  const activeQuestId = useQuestStore((state) => state.activeQuestId)
  const myDayIds = useQuestStore((state) => state.myDayIds)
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
  const [reminderDraft, setReminderDraft] = useState('')
  const [linkTargetType, setLinkTargetType] = useState<QuestLinkedEntityType>('page')
  const [linkTargetId, setLinkTargetId] = useState('')
  const [pendingDelete, setPendingDelete] = useState<PendingQuestDelete | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [aiSummary, setAiSummary] = useState<string | null>(null)
  const [aiActions, setAiActions] = useState<QuestAiProposalAction[]>([])
  const [aiBusyIntent, setAiBusyIntent] = useState<string | null>(null)
  const [aiError, setAiError] = useState<string | null>(null)
  const [openScheduleMenu, setOpenScheduleMenu] = useState<'due' | 'reminder' | null>(null)
  const captureLinkLoadVaultIdRef = useRef<string | null>(null)
  const attachmentInputRef = useRef<HTMLInputElement | null>(null)

  const activeQuest = useMemo(() => quests.find((quest) => quest.id === activeQuestId) ?? null, [quests, activeQuestId])
  const isInMyDay = activeQuest ? myDayIds.includes(activeQuest.id) : false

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

  const questLinks = useMemo(
    () =>
      attachments
        .filter((attachment) => attachment.quest_id === activeQuestId && attachment.is_link && !attachment.is_deleted)
        .slice()
        .sort((a, b) => a.filename.localeCompare(b.filename)),
    [attachments, activeQuestId],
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
    void loadQuestDetails(activeQuestId)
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
    void loadCaptures()
  }, [activeQuest?.vault_id, captures, loadCaptures])

  useEffect(() => {
    setAiSummary(null)
    setAiActions([])
    setAiError(null)
    setAiBusyIntent(null)
    setOpenScheduleMenu(null)
  }, [activeQuestId])

  useEffect(() => {
    const closeFloatingUi = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-quest-detail-floating="true"]')) {
        return
      }
      setOpenScheduleMenu(null)
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenScheduleMenu(null)
      }
    }

    document.addEventListener('pointerdown', closeFloatingUi)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeFloatingUi)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  if (!activeQuest) {
    return null
  }

  const persistQuest = async (updates: Partial<typeof activeQuest>) => {
    await updateQuest({
      ...activeQuest,
      ...updates,
    })
  }

  const persistTitle = async (value: string) => {
    const title = value.trim()
    if (!title) {
      return
    }
    if (title !== activeQuest.title) {
      await persistQuest({ title })
    }
  }

  const persistNotes = async (value: string) => {
    const description = value.trim() || null
    if (description !== activeQuest.description) {
      await persistQuest({ description })
    }
  }

  const persistDate = async (field: 'start_date' | 'due_date', value: string) => {
    const nextValue = value ? new Date(`${value}T00:00:00`).toISOString() : null
    if (field === 'start_date') {
      await persistQuest({ start_date: nextValue })
      return
    }
    await persistQuest({ due_date: nextValue })
  }

  const reminderPresetIso = (preset: 'later_today' | 'tomorrow' | 'weekend'): string => {
    if (preset === 'later_today') {
      return reminderLaterTodayIso()
    }
    if (preset === 'tomorrow') {
      return reminderTomorrowMorningIso()
    }
    return reminderThisWeekendIso()
  }

  const requestAiActions = async (intent: string) => {
    setAiBusyIntent(intent)
    setAiError(null)
    try {
      const response = await requestQuestAiProposals({ intent, questId: activeQuest.id })
      setAiSummary(response.summary)
      setAiActions(response.actions)
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'AI proposals are unavailable.')
    } finally {
      setAiBusyIntent(null)
    }
  }

  const acceptAiAction = async (action: QuestAiProposalAction) => {
    setAiError(null)
    try {
      await acceptQuestAiProposal(action)
      setAiActions((actions) => actions.filter((candidate) => candidate !== action))
    } catch (error) {
      setAiError(error instanceof Error ? error.message : 'Could not apply proposal.')
    }
  }

  const linkTargetOptions: LinkTargetOption[] = (() => {
    if (linkTargetType === 'page') {
      return pages
        .filter((page) => page.vault_id === activeQuest.vault_id && !page.is_deleted)
        .map((page) => ({ id: page.id, title: page.title || 'Untitled page', subtitle: 'Page' }))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
    if (linkTargetType === 'canvas') {
      return canvases
        .filter((canvas) => canvas.vault_id === activeQuest.vault_id && !canvas.is_deleted)
        .map((canvas) => ({ id: canvas.id, title: canvas.title || 'Untitled canvas', subtitle: 'Canvas' }))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
    if (linkTargetType === 'q_card') {
      return captures
        .filter((capture) => capture.vault_id === activeQuest.vault_id && !capture.is_deleted)
        .map((capture) => ({ id: capture.id, title: capture.title || 'Untitled Q Card', subtitle: capture.body.slice(0, 80) || 'Q Card' }))
        .sort((a, b) => a.title.localeCompare(b.title))
    }
    return calendarEvents
      .filter((event) => event.vault_id === activeQuest.vault_id && !event.is_deleted)
      .map((event) => ({ id: event.id, title: event.title || 'Untitled event', subtitle: formatCalendarWindow(event.start_time) }))
      .sort((a, b) => a.title.localeCompare(b.title))
  })()

  const openQuestLink = (attachment: QuestAttachment) => {
    const targetType = attachment.linked_entity_type
    const targetId = attachment.linked_entity_id
    if (!targetType || !targetId) {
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

  const uploadSelectedAttachments = async (fileList: FileList | null) => {
    const files = Array.from(fileList ?? [])
    if (files.length === 0) {
      return
    }

    setIsUploadingAttachment(true)
    setAttachmentError(null)
    try {
      for (const file of files) {
        await uploadQuestAttachment(activeQuest.id, file)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Attachment upload failed'
      setAttachmentError(message)
    } finally {
      setIsUploadingAttachment(false)
    }
  }

  const confirmPendingDelete = async () => {
    if (!pendingDelete) return
    setIsDeleting(true)
    try {
      if (pendingDelete.type === 'subtask') {
        await deleteSubtask(pendingDelete.id)
      } else if (pendingDelete.type === 'reminder') {
        await deleteReminder(pendingDelete.id)
      } else if (pendingDelete.type === 'attachment') {
        await deleteQuestAttachment(pendingDelete.id)
      } else {
        await deleteQuest(pendingDelete.id)
        setActiveQuestId(null)
      }
      setPendingDelete(null)
    } finally {
      setIsDeleting(false)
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

  return (
    <aside className="h-full w-full translate-x-0 border-l border-[var(--border-subtle)] bg-[var(--surface-1)] transition-transform duration-200">
      <div className="flex h-full flex-col overflow-y-auto p-4">
        <button
          className="mb-3 self-start rounded-[var(--radius-sm)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text-primary)]"
          onClick={() => setActiveQuestId(null)}
        >
          x Close
        </button>

        <input
          key={`quest-title-${activeQuest.id}`}
          className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-base font-semibold text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
          defaultValue={activeQuest.title}
          onBlur={(event) => {
            const title = event.currentTarget.value.trim()
            if (!title) {
              event.currentTarget.value = activeQuest.title
              return
            }
            void persistTitle(title)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }}
        />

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
            onChange={(event) => void setQuestMyDay(activeQuest.id, event.target.checked)}
            className="accent-[var(--accent)]"
          />
          My Day
        </label>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Icon
            <input
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={activeQuest.icon_emoji ?? ''}
              onChange={(event) => void persistQuest({ icon_emoji: event.target.value.trim() || null })}
              placeholder="Q"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Category
            <input
              list="quest-category-options"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={activeQuest.category ?? ''}
              onChange={(event) => void persistQuest({ category: event.target.value.trim() || null })}
              placeholder="Main Quest"
            />
            <datalist id="quest-category-options">
              {QUEST_CATEGORY_OPTIONS.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Status
            <select
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
              value={activeQuest.status}
              onChange={(event) => void persistQuest({ status: event.target.value as typeof activeQuest.status })}
            >
              <option value="backlog">Backlog</option>
              <option value="todo">Not Started</option>
              <option value="in_progress">In Progress</option>
              <option value="done">Completed</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Priority
            <select
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
              value={activeQuest.priority}
              onChange={(event) => void persistQuest({ priority: event.target.value as typeof activeQuest.priority })}
            >
              <option value="none">None</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Estimate
            <input
              type="number"
              min={0}
              max={1440}
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={activeQuest.estimate_minutes ?? ''}
              onChange={(event) => {
                const value = event.target.value
                void persistQuest({ estimate_minutes: value ? Number(value) : null })
              }}
              placeholder="Minutes"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Energy
            <select
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
              value={activeQuest.energy_level ?? ''}
              onChange={(event) => {
                const energy = event.target.value as NonNullable<typeof activeQuest.energy_level> | ''
                void persistQuest({ energy_level: energy || null })
              }}
            >
              <option value="">Unspecified</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Collection
            <select
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
              value={activeQuest.collection_id ?? ''}
              onChange={(event) => void persistQuest({ collection_id: event.target.value || null })}
            >
              <option value="">Tasks</option>
              {questCollections.map((collection) => (
                <option key={collection.id} value={collection.id}>
                  {collection.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Start Date
            <input
              type="date"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={toDateInputValue(activeQuest.start_date)}
              onChange={(event) => void persistDate('start_date', event.target.value)}
            />
          </label>
          <div className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            <div className="flex items-center justify-between gap-2">
              <span>Due Date</span>
              <div data-quest-detail-floating="true" className="relative">
                <button
                  type="button"
                  className="rounded-[var(--radius-pill)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
                  onClick={() => setOpenScheduleMenu(openScheduleMenu === 'due' ? null : 'due')}
                >
                  Presets
                </button>
                {openScheduleMenu === 'due' ? (
                  <DetailDueDatePopover
                    onApply={(value) => {
                      void persistQuest({ due_date: value })
                      setOpenScheduleMenu(null)
                    }}
                  />
                ) : null}
              </div>
            </div>
            <input
              type="date"
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              value={toDateInputValue(activeQuest.due_date)}
              onChange={(event) => void persistDate('due_date', event.target.value)}
            />
          </div>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Recurrence
            <select
              className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
              value={recurrenceOptionFromRule(activeQuest.rrule)}
              onChange={(event) => {
                void persistQuest({
                  rrule: recurrenceRuleForOption(event.target.value, activeQuest.due_date),
                })
              }}
            >
              <option value="">None</option>
              <option value="daily">Daily</option>
              <option value="FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR">Weekdays</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              {activeQuest.rrule && !['daily', 'weekly', 'monthly'].includes(recurrenceOptionFromRule(activeQuest.rrule)) ? (
                <option value={activeQuest.rrule}>Custom</option>
              ) : null}
            </select>
          </label>
        </div>

        {activeQuest.rrule && activeQuest.due_date ? (
          <button
            type="button"
            className="mt-3 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-left text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
            onClick={() => void skipQuestOccurrence(activeQuest.id)}
          >
            Skip current recurrence
          </button>
        ) : null}

        <label className="mt-4 flex flex-col gap-1 text-xs text-[var(--text-muted)]">
          Description
          <textarea
            key={`quest-notes-${activeQuest.id}`}
            className="min-h-28 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
            defaultValue={activeQuest.description ?? ''}
            onBlur={(event) => void persistNotes(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                event.currentTarget.blur()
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
                    onChange={() => void toggleSubtask(subtask.id)}
                  />
                  <span className={subtask.is_completed ? 'truncate line-through text-[var(--text-muted)]' : 'truncate text-[var(--text-primary)]'}>
                    {subtask.title}
                  </span>
                </label>
                <button
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-1)] hover:text-[var(--accent)] disabled:opacity-40"
                  disabled={index === 0}
                  onClick={() => {
                    const beforeSubtask = questSubtasks[index - 2] ?? null
                    const afterSubtask = questSubtasks[index - 1] ?? null
                    void reorderSubtask(subtask.id, {
                      beforeSubtaskId: beforeSubtask?.id ?? null,
                      afterSubtaskId: afterSubtask?.id ?? null,
                    })
                  }}
                >
                  Up
                </button>
                <button
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-1)] hover:text-[var(--accent)] disabled:opacity-40"
                  disabled={index === questSubtasks.length - 1}
                  onClick={() => {
                    const beforeSubtask = questSubtasks[index + 1] ?? null
                    const afterSubtask = questSubtasks[index + 2] ?? null
                    void reorderSubtask(subtask.id, {
                      beforeSubtaskId: beforeSubtask?.id ?? null,
                      afterSubtaskId: afterSubtask?.id ?? null,
                    })
                  }}
                >
                  Down
                </button>
                <button
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-1)] hover:text-[var(--danger)]"
                  onClick={() => setPendingDelete({ type: 'subtask', id: subtask.id, title: subtask.title })}
                >
                  Delete
                </button>
              </div>
            ))}
            <input
              value={subtaskDraft}
              onChange={(event) => setSubtaskDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  const title = subtaskDraft.trim()
                  if (!title) {
                    return
                  }
                  void addSubtask(activeQuest.id, title)
                  setSubtaskDraft('')
                }
              }}
              placeholder="+ Add subtask"
              className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        </section>

        <section className="mt-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Reminders</h3>
            <div data-quest-detail-floating="true" className="relative">
              <button
                type="button"
                className="rounded-[var(--radius-pill)] px-2.5 py-1 text-xs text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
                onClick={() => setOpenScheduleMenu(openScheduleMenu === 'reminder' ? null : 'reminder')}
              >
                Add reminder
              </button>
              {openScheduleMenu === 'reminder' ? (
                <DetailReminderPopover
                  onApply={(value) => {
                    if (value) {
                      void addReminder(activeQuest.id, value)
                    }
                    setOpenScheduleMenu(null)
                  }}
                />
              ) : null}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            {questReminders.map((reminder) => (
              <div
                key={reminder.id}
                className="quest-interactive flex items-center justify-between rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)]"
              >
                <span className="text-[var(--text-primary)]">Reminder: {formatReminder(reminder.remind_at)}</span>
                <button
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-1)] hover:text-[var(--danger)]"
                  onClick={() => setPendingDelete({ type: 'reminder', id: reminder.id, title: activeQuest.title })}
                >
                  Delete
                </button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button
                className="rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                onClick={() => void addReminder(activeQuest.id, reminderPresetIso('later_today'))}
              >
                Later today
              </button>
              <button
                className="rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                onClick={() => void addReminder(activeQuest.id, reminderPresetIso('tomorrow'))}
              >
                Tomorrow 9 AM
              </button>
              <button
                className="rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                onClick={() => void addReminder(activeQuest.id, reminderPresetIso('weekend'))}
              >
                This weekend
              </button>
            </div>
            <div className="flex gap-2">
              <input
                type="datetime-local"
                value={reminderDraft}
                onChange={(event) => setReminderDraft(event.target.value)}
                className="flex-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)] focus:outline-none"
              />
              <button
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                onClick={() => {
                  if (!reminderDraft) {
                    return
                  }
                  const iso = new Date(reminderDraft).toISOString()
                  void addReminder(activeQuest.id, iso)
                  setReminderDraft('')
                }}
              >
                Add
              </button>
            </div>
          </div>
        </section>

        <section className="mt-5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Attachments & Links</h3>
          <div className="flex flex-col gap-2">
            {questFiles.length === 0 && questLinks.length === 0 ? (
              <p className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] px-2 py-2 text-sm text-[var(--text-muted)]">
                No attached source material.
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
                  onClick={() => void openQuestAttachment(attachment.id)}
                >
                  <span className="block truncate">{attachment.filename}</span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    {formatAttachmentSize(attachment.size_bytes)} - {attachmentStatusLabel(attachment.upload_status)}
                  </span>
                </button>
                <button
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-1)] hover:text-[var(--danger)]"
                  onClick={() =>
                    setPendingDelete({
                      type: 'attachment',
                      id: attachment.id,
                      title: attachment.filename,
                    })
                  }
                >
                  Remove
                </button>
              </div>
            ))}

            {questLinks.map((attachment) => (
              <div
                key={attachment.id}
                className="quest-interactive flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] px-2 py-1.5 text-sm"
              >
                <button
                  className="min-w-0 flex-1 text-left text-[var(--text-primary)] transition-colors hover:text-[var(--accent)]"
                  onClick={() => openQuestLink(attachment)}
                >
                  <span className="block truncate">{attachment.linked_entity_title ?? attachment.filename}</span>
                  <span className="block text-xs text-[var(--text-muted)]">
                    {attachment.linked_entity_type ? LINK_TYPE_LABELS[attachment.linked_entity_type] : 'Linked entity'}
                  </span>
                </button>
                <button
                  className="rounded-[var(--radius-sm)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-1)] hover:text-[var(--danger)]"
                  onClick={() =>
                    setPendingDelete({
                      type: 'attachment',
                      id: attachment.id,
                      title: attachment.linked_entity_title ?? attachment.filename,
                    })
                  }
                >
                  Remove
                </button>
              </div>
            ))}

            {attachmentError ? (
              <p className="rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-surface)] px-2 py-1.5 text-xs text-[var(--danger)]">
                {attachmentError}
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <input
                ref={attachmentInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                  void uploadSelectedAttachments(event.currentTarget.files)
                  event.currentTarget.value = ''
                }}
              />
              <button
                type="button"
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40"
                disabled={isUploadingAttachment}
                onClick={() => attachmentInputRef.current?.click()}
              >
                {isUploadingAttachment ? 'Uploading...' : 'Attach file'}
              </button>
            </div>

            <div className="grid grid-cols-[0.9fr_1.4fr_auto] gap-2">
              <select
                className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
                value={linkTargetType}
                onChange={(event) => {
                  setLinkTargetType(event.target.value as QuestLinkedEntityType)
                  setLinkTargetId('')
                }}
              >
                <option value="page">Page</option>
                <option value="q_card">Q Card</option>
                <option value="calendar_event">Calendar</option>
                <option value="canvas">Canvas</option>
              </select>
              <select
                className="min-w-0 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--border-focus)]"
                value={linkTargetId}
                onChange={(event) => setLinkTargetId(event.target.value)}
              >
                <option value="">Select target</option>
                {linkTargetOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.title} - {option.subtitle}
                  </option>
                ))}
              </select>
              <button
                className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40"
                disabled={!linkTargetId}
                onClick={() => {
                  const selectedTarget = linkTargetOptions.find((option) => option.id === linkTargetId)
                  if (!selectedTarget) {
                    return
                  }
                  void linkQuestEntity(activeQuest.id, linkTargetType, selectedTarget.id, selectedTarget.title)
                  setLinkTargetId('')
                }}
              >
                Link
              </button>
            </div>
          </div>
        </section>

        <section className="quest-ai-card mt-5 rounded-[var(--radius-sm)] p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">AI Suggestions</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">Review proposals before anything changes.</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              className="rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40"
              disabled={aiBusyIntent !== null}
              onClick={() => void requestAiActions('break_into_subtasks')}
            >
              {aiBusyIntent === 'break_into_subtasks' ? 'Drafting...' : 'Break into steps'}
            </button>
            <button
              className="rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40"
              disabled={aiBusyIntent !== null}
              onClick={() => void requestAiActions('suggest_schedule')}
            >
              {aiBusyIntent === 'suggest_schedule' ? 'Drafting...' : 'Suggest schedule'}
            </button>
            <button
              className="rounded-[var(--radius-pill)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40"
              disabled={aiBusyIntent !== null}
              onClick={() => void requestAiActions('plan_my_day')}
            >
              {aiBusyIntent === 'plan_my_day' ? 'Drafting...' : 'Add focus suggestion'}
            </button>
          </div>
          {aiSummary ? <p className="mt-3 text-xs text-[var(--text-muted)]">{aiSummary}</p> : null}
          {aiError ? (
            <p className="mt-3 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-surface)] px-2 py-1.5 text-xs text-[var(--danger)]">
              {aiError}
            </p>
          ) : null}
          {aiActions.length > 0 ? (
            <div className="mt-3 space-y-2">
              {aiActions.map((action) => (
                <div key={`${action.type}-${action.label}`} className="quest-interactive rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-1)] p-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{action.label}</p>
                      <p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">{action.rationale}</p>
                      <p className="mt-1 text-[11px] text-[var(--text-muted)]">{Math.round(action.confidence * 100)}% confidence</p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        className="rounded-[var(--radius-pill)] bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--text-on-accent)]"
                        onClick={() => void acceptAiAction(action)}
                      >
                        Accept
                      </button>
                      <button
                        className="rounded-[var(--radius-pill)] border border-[var(--border-default)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        onClick={() => setAiActions((actions) => actions.filter((candidate) => candidate !== action))}
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <KnowledgeGraphPanel entityType="quest" entityId={activeQuest.id} vaultId={activeQuest.vault_id} />

        <button
          className="mt-6 rounded-[var(--radius-sm)] border border-[var(--danger)] bg-[var(--danger-surface)] px-3 py-2 text-sm text-[var(--danger)] transition-colors hover:bg-[var(--surface-2)]"
          onClick={() => setPendingDelete({ type: 'quest', id: activeQuest.id, title: activeQuest.title })}
        >
          Delete Quest
        </button>
      </div>

      {pendingDelete && (
        <ConfirmDialog
          title={pendingDeleteTitle}
          body={pendingDeleteBody}
          confirmLabel={pendingDelete.type === 'attachment' ? 'Remove' : 'Delete'}
          isDanger
          isBusy={isDeleting}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmPendingDelete()}
        />
      )}
    </aside>
  )
}
