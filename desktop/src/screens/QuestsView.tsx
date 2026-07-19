import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import AirGapBlocker from '../components/AirGapBlocker'
import ConfirmDialog from '../components/ConfirmDialog'
import HabitsPanel from '../components/HabitsPanel'
import QuestDetailPanel from '../components/QuestDetailPanel'
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  ListIcon,
  PlusIcon,
  StarIcon,
  TrashIcon,
} from '../components/icons'
import { useToast } from '../components/ui/toastContext'
import { useQuestStore, type QuestAiProposalAction } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Quest, QuestCollection, QuestSubtask } from '../types/workspace'
import { parseQuestSmartCapture, type QuestSmartSuggestion } from '../utils/questSmartCapture'

type QuestScope = 'myday' | 'all' | 'active' | 'completed' | 'planned' | 'collection' | 'manage_collections' | 'trash' | 'habits'
type FilterScope = Extract<QuestScope, 'all' | 'active' | 'completed' | 'planned'>
type OpenMenu = 'filters' | 'collections' | 'create_due' | 'create_reminder' | null
type QuestSortMode = 'manual' | 'due' | 'priority' | 'created' | 'updated'
type DeleteRequest = { type: 'collection'; id: string }
type ConfirmDeleteRequest = DeleteRequest | null
type QuestDeleteRequest = { questIds: string[]; title: string } | null
type ContextMenuState =
  | { type: 'quest'; questId: string; x: number; y: number }
  | { type: 'collection'; collectionId: string; x: number; y: number }
  | null
type ContextMenuPayload =
  | { type: 'quest'; questId: string }
  | { type: 'collection'; collectionId: string }

type DueDateMeta = {
  label: string
  tone: 'danger' | 'warning' | 'muted'
  sortValue: number
}

const FILTERS: Array<{ id: FilterScope; label: string; description: string }> = [
  { id: 'all', label: 'All', description: 'Every task' },
  { id: 'active', label: 'Active', description: 'Open tasks' },
  { id: 'completed', label: 'Completed', description: 'Finished work' },
  { id: 'planned', label: 'Planned', description: 'Scheduled tasks' },
]

const SORT_OPTIONS: Array<{ id: QuestSortMode; label: string }> = [
  { id: 'manual', label: 'Manual' },
  { id: 'due', label: 'Due date' },
  { id: 'priority', label: 'Priority' },
  { id: 'created', label: 'Created' },
  { id: 'updated', label: 'Updated' },
]

const DEFAULT_COLLECTION_LABEL = 'Tasks'
const SUGGESTED_CATEGORIES = ['Main Quest', 'Side Quest', 'Routine', 'Event']

const PRIORITY_WEIGHT: Record<Quest['priority'], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
}

type ManualDateOverride = { value: string | null }

function localDateInputFromDate(value: Date): string {
  const month = `${value.getMonth() + 1}`.padStart(2, '0')
  const day = `${value.getDate()}`.padStart(2, '0')
  return `${value.getFullYear()}-${month}-${day}`
}

function todayDateInput(): string {
  const now = new Date()
  return localDateInputFromDate(now)
}

function friendlyToday(): string {
  return new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
}

function tomorrowDateInput(): string {
  const now = new Date()
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  return localDateInputFromDate(tomorrow)
}

function nextWeekDateInput(): string {
  const now = new Date()
  const nextWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7)
  return localDateInputFromDate(nextWeek)
}

function dateInputToIso(value: string): string {
  return new Date(`${value}T00:00:00`).toISOString()
}

function dateTimeInputToIso(value: string): string {
  return new Date(value).toISOString()
}

function reminderTomorrowMorningIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0).toISOString()
}

function reminderLaterTodayIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.max(now.getHours() + 2, 17), 0, 0).toISOString()
}

function reminderThisWeekendIso(): string {
  const now = new Date()
  const daysUntilSaturday = (6 - now.getDay() + 7) % 7 || 7
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysUntilSaturday, 10, 0, 0).toISOString()
}

function thisWeekendDateInput(): string {
  return localDateInputFromDate(new Date(reminderThisWeekendIso()))
}

function formatDateTimeChip(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function dueDateMeta(dueDate: string | null): DueDateMeta | null {
  if (!dueDate) return null
  const target = new Date(dueDate)
  if (Number.isNaN(target.getTime())) {
    return { label: dueDate, tone: 'muted', sortValue: Number.MAX_SAFE_INTEGER - 1 }
  }

  const now = new Date()
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate())
  const dayDiff = Math.round((startOfTarget.getTime() - startOfNow.getTime()) / 86_400_000)

  if (dayDiff < 0) return { label: 'Overdue', tone: 'danger', sortValue: -1 }
  if (dayDiff === 0) return { label: 'Today', tone: 'warning', sortValue: 0 }
  if (dayDiff === 1) return { label: 'Tomorrow', tone: 'muted', sortValue: 1 }

  return {
    label: target.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
    tone: 'muted',
    sortValue: startOfTarget.getTime(),
  }
}

function dueToneClass(tone: DueDateMeta['tone']): string {
  if (tone === 'danger') return 'text-[var(--color-danger)]'
  if (tone === 'warning') return 'text-[var(--color-warning)]'
  return 'text-[var(--text-secondary)]'
}

function statusLabel(status: Quest['status']): string {
  if (status === 'backlog' || status === 'todo') return 'Not Started'
  if (status === 'in_progress') return 'In Progress'
  return 'Completed'
}

function questIconLabel(quest: Quest): string {
  const icon = quest.icon_emoji?.trim()
  if (icon) return icon
  if (quest.category) return quest.category.slice(0, 2).toUpperCase()
  if (quest.is_starred) return 'IQ'
  return 'Q'
}

function questProgress(quest: Quest, subtasks: QuestSubtask[]): number {
  const questSubtasks = subtasks.filter((subtask) => subtask.quest_id === quest.id && !subtask.is_deleted)
  if (questSubtasks.length > 0) {
    const completed = questSubtasks.filter((subtask) => subtask.is_completed).length
    return Math.round((completed / questSubtasks.length) * 100)
  }
  if (quest.status === 'done') return 100
  if (quest.status === 'in_progress') return 50
  return 0
}

function sortQuests(a: Quest, b: Quest): number {
  if (a.status === 'done' && b.status !== 'done') return 1
  if (a.status !== 'done' && b.status === 'done') return -1

  const aDueSort = dueDateMeta(a.due_date)?.sortValue ?? Number.MAX_SAFE_INTEGER
  const bDueSort = dueDateMeta(b.due_date)?.sortValue ?? Number.MAX_SAFE_INTEGER
  if (aDueSort !== bDueSort) return aDueSort - bDueSort

  const priorityDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
  if (priorityDiff !== 0) return priorityDiff

  const rankCompare = a.ordering_index.localeCompare(b.ordering_index)
  return rankCompare === 0 ? b.updated_at.localeCompare(a.updated_at) : rankCompare
}

function sortQuestsForMode(mode: QuestSortMode): (a: Quest, b: Quest) => number {
  if (mode === 'due') {
    return (a, b) => {
      const aDueSort = dueDateMeta(a.due_date)?.sortValue ?? Number.MAX_SAFE_INTEGER
      const bDueSort = dueDateMeta(b.due_date)?.sortValue ?? Number.MAX_SAFE_INTEGER
      return aDueSort === bDueSort ? sortQuests(a, b) : aDueSort - bDueSort
    }
  }
  if (mode === 'priority') {
    return (a, b) => {
      const priorityDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
      return priorityDiff === 0 ? sortQuests(a, b) : priorityDiff
    }
  }
  if (mode === 'created') {
    return (a, b) => b.created_at.localeCompare(a.created_at)
  }
  if (mode === 'updated') {
    return (a, b) => b.updated_at.localeCompare(a.updated_at)
  }
  return sortQuests
}

function collectionName(collections: QuestCollection[], collectionId: string | null): string {
  if (!collectionId) return DEFAULT_COLLECTION_LABEL
  return collections.find((collection) => collection.id === collectionId)?.name ?? 'Collection'
}

function matchesQuestSearch(quest: Quest, collections: QuestCollection[], query: string): boolean {
  if (!query) return true
  const haystack = [
    quest.title,
    quest.description ?? '',
    quest.status,
    quest.priority,
    quest.category ?? '',
    collectionName(collections, quest.collection_id),
  ].join(' ').toLowerCase()
  return haystack.includes(query)
}

function suggestionReason(quest: Quest): string {
  const due = dueDateMeta(quest.due_date)
  if (due?.tone === 'danger') return 'Overdue'
  if (due?.label === 'Today') return 'Due today'
  if (quest.is_starred) return 'Important'
  if (due?.label === 'Tomorrow') return 'Due tomorrow'
  return 'Recently updated'
}

export default function QuestsView() {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const activeVault = useWorkspaceStore((state) => state.vaults.find((v) => v.id === state.activeVaultId))
  const isLocalVaultActive = activeVault?.vault_type === 'local'

  const collections = useQuestStore((state) => state.collections)
  const deletedCollections = useQuestStore((state) => state.deletedCollections)
  const quests = useQuestStore((state) => state.quests)
  const deletedQuests = useQuestStore((state) => state.deletedQuests)
  const subtasks = useQuestStore((state) => state.subtasks)
  const myDayIds = useQuestStore((state) => state.myDayIds)
  const activeQuestId = useQuestStore((state) => state.activeQuestId)
  const lastXpEvent = useQuestStore((state) => state.lastXpEvent)

  const loadCollections = useQuestStore((state) => state.loadCollections)
  const loadQuestTrash = useQuestStore((state) => state.loadQuestTrash)
  const loadQuests = useQuestStore((state) => state.loadQuests)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const createCollection = useQuestStore((state) => state.createCollection)
  const renameCollection = useQuestStore((state) => state.renameCollection)
  const deleteCollection = useQuestStore((state) => state.deleteCollection)
  const restoreCollection = useQuestStore((state) => state.restoreCollection)
  const createQuest = useQuestStore((state) => state.createQuest)
  const updateQuest = useQuestStore((state) => state.updateQuest)
  const completeQuest = useQuestStore((state) => state.completeQuest)
  const deleteQuest = useQuestStore((state) => state.deleteQuest)
  const setQuestMyDay = useQuestStore((state) => state.setQuestMyDay)
  const addReminder = useQuestStore((state) => state.addReminder)
  const restoreQuest = useQuestStore((state) => state.restoreQuest)
  const toggleQuestStar = useQuestStore((state) => state.toggleQuestStar)
  const requestQuestAiProposals = useQuestStore((state) => state.requestQuestAiProposals)
  const acceptQuestAiProposal = useQuestStore((state) => state.acceptQuestAiProposal)
  const { toast } = useToast()
  const shellRef = useRef<HTMLDivElement | null>(null)

  const [activeScope, setActiveScope] = useState<QuestScope>('myday')
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null)
  const [sortMode, setSortMode] = useState<QuestSortMode>('manual')
  const [selectedQuestIds, setSelectedQuestIds] = useState<string[]>([])
  const [bulkCollectionId, setBulkCollectionId] = useState<string>('')
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [disabledSmartSuggestionIds, setDisabledSmartSuggestionIds] = useState<string[]>([])
  const [manualDueDate, setManualDueDate] = useState<ManualDateOverride | null>(null)
  const [manualReminderAt, setManualReminderAt] = useState<ManualDateOverride | null>(null)
  const [newCollectionName, setNewCollectionName] = useState('')
  const [editingCollectionId, setEditingCollectionId] = useState<string | null>(null)
  const [editingCollectionName, setEditingCollectionName] = useState('')
  const [pendingDelete, setPendingDelete] = useState<DeleteRequest | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteRequest>(null)
  const [questDeleteRequest, setQuestDeleteRequest] = useState<QuestDeleteRequest>(null)
  const [isDeletingCollectionEntity, setIsDeletingCollectionEntity] = useState(false)
  const [isDeletingQuestEntity, setIsDeletingQuestEntity] = useState(false)
  const [myDayAiSummary, setMyDayAiSummary] = useState<string | null>(null)
  const [myDayAiActions, setMyDayAiActions] = useState<QuestAiProposalAction[]>([])
  const [isPlanningMyDay, setIsPlanningMyDay] = useState(false)
  const [myDayAiError, setMyDayAiError] = useState<string | null>(null)

  useEffect(() => {
    if (!activeVaultId || isLocalVaultActive) return
    void Promise.all([
      loadCollections(activeVaultId),
      loadQuestTrash(activeVaultId),
      loadQuests(activeVaultId),
    ])
  }, [activeVaultId, isLocalVaultActive, loadCollections, loadQuestTrash, loadQuests])

  useEffect(() => {
    if (lastXpEvent > 0) {
      toast('XP +10', 'success')
    }
  }, [lastXpEvent, toast])

  useEffect(() => {
    const closeFloatingUi = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-quest-floating="true"]')) {
        return
      }
      setOpenMenu(null)
      setContextMenu(null)
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu(null)
        setContextMenu(null)
        setPendingDelete(null)
        setConfirmDelete(null)
        setQuestDeleteRequest(null)
      }
    }

    document.addEventListener('pointerdown', closeFloatingUi)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeFloatingUi)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  const vaultCollections = useMemo(
    () =>
      collections
        .filter((collection) => collection.vault_id === activeVaultId && !collection.is_deleted)
        .slice()
        .sort((a, b) => a.ordering_index.localeCompare(b.ordering_index)),
    [activeVaultId, collections],
  )

  const vaultQuests = useMemo(
    () => quests.filter((quest) => quest.vault_id === activeVaultId && !quest.is_deleted),
    [activeVaultId, quests],
  )

  const selectedCollection = selectedCollectionId
    ? vaultCollections.find((collection) => collection.id === selectedCollectionId) ?? null
    : null

  const normalizedSearchQuery = searchQuery.trim().toLowerCase()

  const visibleQuests = useMemo(() => {
    const filtered = vaultQuests.filter((quest) => {
      if (activeScope === 'myday') return myDayIds.includes(quest.id) && quest.status !== 'done'
      if (activeScope === 'all') return true
      if (activeScope === 'active') return quest.status !== 'done'
      if (activeScope === 'completed') return quest.status === 'done'
      if (activeScope === 'planned') return Boolean(quest.due_date) && quest.status !== 'done'
      if (activeScope === 'collection') return quest.collection_id === selectedCollectionId
      return false
    })
    return filtered
      .filter((quest) => (selectedCategory ? quest.category === selectedCategory : true))
      .filter((quest) => matchesQuestSearch(quest, vaultCollections, normalizedSearchQuery))
      .slice()
      .sort(sortQuestsForMode(sortMode))
  }, [activeScope, myDayIds, normalizedSearchQuery, selectedCategory, selectedCollectionId, sortMode, vaultCollections, vaultQuests])

  const categoryOptions = useMemo(() => {
    const categories = new Set(SUGGESTED_CATEGORIES)
    for (const quest of vaultQuests) {
      const category = quest.category?.trim()
      if (category) {
        categories.add(category)
      }
    }
    return [...categories].sort((a, b) => a.localeCompare(b))
  }, [vaultQuests])

  const myDaySuggestions = useMemo(
    () =>
      vaultQuests
        .filter((quest) => quest.status !== 'done' && !myDayIds.includes(quest.id))
        .filter((quest) => matchesQuestSearch(quest, vaultCollections, normalizedSearchQuery))
        .slice()
        .sort((a, b) => {
          const aDue = dueDateMeta(a.due_date)
          const bDue = dueDateMeta(b.due_date)
          const aScore = (aDue?.tone === 'danger' ? 0 : aDue?.label === 'Today' ? 1 : a.is_starred ? 2 : aDue?.label === 'Tomorrow' ? 3 : 4)
          const bScore = (bDue?.tone === 'danger' ? 0 : bDue?.label === 'Today' ? 1 : b.is_starred ? 2 : bDue?.label === 'Tomorrow' ? 3 : 4)
          return aScore === bScore ? b.updated_at.localeCompare(a.updated_at) : aScore - bScore
        })
        .slice(0, 5),
    [myDayIds, normalizedSearchQuery, vaultCollections, vaultQuests],
  )

  const stats = useMemo(
    () => ({
      myday: vaultQuests.filter((quest) => myDayIds.includes(quest.id) && quest.status !== 'done').length,
      active: vaultQuests.filter((quest) => quest.status !== 'done').length,
      completed: vaultQuests.filter((quest) => quest.status === 'done').length,
      planned: vaultQuests.filter((quest) => quest.due_date && quest.status !== 'done').length,
      all: vaultQuests.length,
      trash: deletedQuests.length + deletedCollections.length,
    }),
    [deletedCollections.length, deletedQuests.length, myDayIds, vaultQuests],
  )

  const activeTitle =
    activeScope === 'myday'
      ? 'My Day'
      : activeScope === 'collection'
        ? selectedCollection?.name ?? DEFAULT_COLLECTION_LABEL
        : activeScope === 'manage_collections'
          ? 'Collection Management'
        : activeScope === 'trash'
          ? 'Trash'
          : activeScope === 'habits'
            ? 'Habits'
            : FILTERS.find((filter) => filter.id === activeScope)?.label ?? 'Quests'

  const smartCapture = useMemo(() => parseQuestSmartCapture(draftTitle), [draftTitle])
  const activeSmartSuggestions = useMemo(
    () => smartCapture.suggestions.filter((suggestion) => !disabledSmartSuggestionIds.includes(suggestion.id)),
    [disabledSmartSuggestionIds, smartCapture.suggestions],
  )

  useEffect(() => {
    if (!draftTitle.trim()) {
      setDisabledSmartSuggestionIds([])
      setManualDueDate(null)
      setManualReminderAt(null)
    }
  }, [draftTitle])

  const submitQuest = useCallback(async () => {
    if (!activeVaultId) return
    const title = (smartCapture.cleanTitle || draftTitle).trim()
    if (!title) return

    const collectionId = activeScope === 'collection' ? selectedCollectionId : null
    const options: {
      priority: Quest['priority']
      dueDate: string | null
      category: string | null
      rrule: string | null
      myDayDate: string | null
    } = {
      priority: 'none',
      dueDate: activeScope === 'planned' ? new Date(`${todayDateInput()}T00:00:00`).toISOString() : null,
      category: selectedCategory,
      rrule: null,
      myDayDate: null,
    }

    for (const suggestion of activeSmartSuggestions) {
      if (suggestion.type === 'due_date') options.dueDate = suggestion.payload.dueDate
      if (suggestion.type === 'priority') options.priority = suggestion.payload.priority
      if (suggestion.type === 'category') options.category = suggestion.payload.category
      if (suggestion.type === 'rrule') options.rrule = suggestion.payload.rrule
      if (suggestion.type === 'my_day') options.myDayDate = suggestion.payload.myDayDate
    }
    if (manualDueDate) options.dueDate = manualDueDate.value

    const questId = await createQuest(activeVaultId, title, 'todo', collectionId, null, {
      priority: options.priority,
      addToMyDay: activeScope === 'myday' || Boolean(options.myDayDate),
      myDayDate: options.myDayDate,
      dueDate: options.dueDate,
      category: options.category,
      rrule: options.rrule,
    })

    const parsedReminder = activeSmartSuggestions.find((suggestion) => suggestion.type === 'reminder')
    const reminderAt = manualReminderAt ? manualReminderAt.value : (parsedReminder?.type === 'reminder' ? parsedReminder.payload.remindAt : null)
    if (reminderAt) {
      await addReminder(questId, reminderAt)
    }

    setDraftTitle('')
    setDisabledSmartSuggestionIds([])
    setManualDueDate(null)
    setManualReminderAt(null)
  }, [activeScope, activeSmartSuggestions, activeVaultId, addReminder, createQuest, draftTitle, manualDueDate, manualReminderAt, selectedCategory, selectedCollectionId, smartCapture.cleanTitle])

  useEffect(() => {
    if (activeQuestId && !visibleQuests.some((quest) => quest.id === activeQuestId)) {
      setActiveQuestId(null)
    }
  }, [activeQuestId, setActiveQuestId, visibleQuests])

  useEffect(() => {
    const visibleIds = new Set(visibleQuests.map((quest) => quest.id))
    setSelectedQuestIds((ids) => ids.filter((id) => visibleIds.has(id)))
  }, [visibleQuests])

  const openContextMenu = (
    event: MouseEvent,
    menu: ContextMenuPayload,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    setOpenMenu(null)
    setContextMenu({
      ...menu,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 300)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 360)),
    })
  }

  const closeContextMenu = () => setContextMenu(null)

  const duplicateQuest = async (quest: Quest) => {
    if (!activeVaultId) return
    await createQuest(activeVaultId, quest.title, quest.status, quest.collection_id, quest.description, {
      priority: quest.priority,
      startDate: quest.start_date,
      dueDate: quest.due_date,
      category: quest.category,
      iconEmoji: quest.icon_emoji,
      estimateMinutes: quest.estimate_minutes,
      energyLevel: quest.energy_level,
      isStarred: quest.is_starred,
      rrule: quest.rrule,
      addToMyDay: myDayIds.includes(quest.id),
    })
  }

  const updateQuestDueDate = async (quest: Quest, dateValue: string | null) => {
    await updateQuest({ ...quest, due_date: dateValue ? dateInputToIso(dateValue) : null })
  }

  const selectedQuests = visibleQuests.filter((quest) => selectedQuestIds.includes(quest.id))

  const toggleQuestSelection = (questId: string, selected: boolean) => {
    setSelectedQuestIds((ids) =>
      selected ? Array.from(new Set([...ids, questId])) : ids.filter((id) => id !== questId),
    )
  }

  const runBulkAction = async (action: 'complete' | 'star' | 'myday' | 'delete' | 'move') => {
    const targets = selectedQuests
    if (targets.length === 0) return
    if (action === 'complete') {
      await Promise.all(targets.map((quest) => quest.status === 'done' ? Promise.resolve() : completeQuest(quest.id)))
    } else if (action === 'star') {
      await Promise.all(targets.map((quest) => quest.is_starred ? Promise.resolve() : toggleQuestStar(quest.id)))
    } else if (action === 'myday') {
      await Promise.all(targets.map((quest) => setQuestMyDay(quest.id, true)))
    } else if (action === 'delete') {
      await Promise.all(targets.map((quest) => deleteQuest(quest.id)))
    } else if (bulkCollectionId || bulkCollectionId === '__tasks') {
      const collectionId = bulkCollectionId === '__tasks' ? null : bulkCollectionId
      await Promise.all(targets.map((quest) => updateQuest({ ...quest, collection_id: collectionId })))
      setBulkCollectionId('')
    }
    setSelectedQuestIds([])
  }

  const confirmQuestEntityDelete = async () => {
    if (!questDeleteRequest) return
    setIsDeletingQuestEntity(true)
    try {
      await Promise.all(questDeleteRequest.questIds.map((questId) => deleteQuest(questId)))
      setSelectedQuestIds((ids) => ids.filter((id) => !questDeleteRequest.questIds.includes(id)))
      setQuestDeleteRequest(null)
    } finally {
      setIsDeletingQuestEntity(false)
    }
  }

  const planMyDayWithAi = async () => {
    if (!activeVaultId) return
    setIsPlanningMyDay(true)
    setMyDayAiError(null)
    try {
      const response = await requestQuestAiProposals({ intent: 'plan_my_day', vaultId: activeVaultId })
      setMyDayAiSummary(response.summary)
      setMyDayAiActions(response.actions)
    } catch (error) {
      setMyDayAiError(error instanceof Error ? error.message : 'Could not plan My Day.')
    } finally {
      setIsPlanningMyDay(false)
    }
  }

  const acceptMyDayAiAction = async (action: QuestAiProposalAction) => {
    setMyDayAiError(null)
    try {
      await acceptQuestAiProposal(action)
      setMyDayAiActions((actions) => actions.filter((candidate) => candidate !== action))
    } catch (error) {
      setMyDayAiError(error instanceof Error ? error.message : 'Could not apply proposal.')
    }
  }

  const completeOrReopenQuest = async (quest: Quest) => {
    if (quest.status === 'done') {
      await updateQuest({ ...quest, status: 'todo', completed_at: null })
      return
    }
    await completeQuest(quest.id)
  }

  const selectScope = (scope: QuestScope) => {
    setActiveScope(scope)
    setOpenMenu(null)
    setContextMenu(null)
    setSearchQuery('')
    setSelectedCategory(null)
    if (scope !== 'collection') {
      setSelectedCollectionId(null)
    }
  }

  const submitCollection = async () => {
    if (!activeVaultId) return
    const name = newCollectionName.trim()
    if (!name) return
    const collectionId = await createCollection(activeVaultId, name)
    setSelectedCollectionId(collectionId)
    setActiveScope('collection')
    setNewCollectionName('')
  }

  const submitCollectionRename = async () => {
    if (!editingCollectionId) return
    const name = editingCollectionName.trim()
    if (!name) return
    await renameCollection(editingCollectionId, name)
    setEditingCollectionId(null)
    setEditingCollectionName('')
  }

  const confirmCollectionEntityDelete = async () => {
    if (!confirmDelete) return
    setIsDeletingCollectionEntity(true)
    try {
      await deleteCollection(confirmDelete.id)
      if (selectedCollectionId === confirmDelete.id) {
        setSelectedCollectionId(null)
      }
      setPendingDelete(null)
      setConfirmDelete(null)
    } finally {
      setIsDeletingCollectionEntity(false)
    }
  }

  const confirmDeleteTitle =
    confirmDelete?.type === 'collection'
      ? `Delete collection "${vaultCollections.find((collection) => collection.id === confirmDelete.id)?.name ?? 'Collection'}"?`
      : ''

  const confirmDeleteBody =
    confirmDelete?.type === 'collection'
      ? `Quests in this collection will move to ${DEFAULT_COLLECTION_LABEL}.`
      : ''

  if (isLocalVaultActive) return <AirGapBlocker feature="Quests" />

  return (
    <div ref={shellRef} className="quest-workspace-shell flex h-full min-h-0 flex-col text-[var(--text-primary)]">
      <header className="shrink-0 bg-[var(--bg-base)] backdrop-blur [border-bottom:var(--border-panel)]">
        <div className="flex flex-wrap items-end justify-between gap-4 px-6 py-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Quests</p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--text-primary)]">{activeTitle}</h1>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{friendlyToday()}</p>
          </div>
          <div className="quest-glass-panel grid grid-cols-3 gap-3 rounded-[var(--radius-card)] p-3">
            <Metric label="My Day" value={stats.myday} />
            <Metric label="Active" value={vaultQuests.filter((quest) => quest.status !== 'done').length} />
            <Metric label="Trash" value={stats.trash} />
          </div>
        </div>

        <nav className="relative flex flex-wrap items-center gap-2 px-6 pb-4" aria-label="Quest navigation">
          <TopNavButton active={activeScope === 'myday'} onClick={() => selectScope('myday')}>
            <ListIcon size={16} /> My Day <CountBadge value={stats.myday} active={activeScope === 'myday'} />
          </TopNavButton>

          <div className="relative">
            <TopNavButton
              active={FILTERS.some((filter) => filter.id === activeScope)}
              onClick={() => {
                setContextMenu(null)
                setOpenMenu(openMenu === 'filters' ? null : 'filters')
              }}
            >
              <CheckIcon size={16} /> Filters <ChevronDownIcon size={14} />
            </TopNavButton>
            {openMenu === 'filters' && (
              <div data-quest-floating="true" className="quest-floating absolute left-0 top-12 z-30 w-72 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--shadow-card)] [border:var(--border-panel)]">
                {FILTERS.map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    className={`flex w-full items-center justify-between rounded-[var(--radius-sm)] px-3 py-2 text-left transition-colors ${
                      activeScope === filter.id ? 'bg-[var(--accent-surface)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]'
                    }`}
                    onClick={() => selectScope(filter.id)}
                  >
                    <span>
                      <span className="block text-sm font-semibold">{filter.label}</span>
                      <span className="block text-xs text-[var(--text-muted)]">{filter.description}</span>
                    </span>
                    <CountBadge value={stats[filter.id]} active={activeScope === filter.id} />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="relative">
            <TopNavButton
              active={activeScope === 'collection' || activeScope === 'trash' || activeScope === 'manage_collections'}
              onClick={() => {
                setContextMenu(null)
                setOpenMenu(openMenu === 'collections' ? null : 'collections')
              }}
            >
              <FolderIcon size={16} /> Collections <ChevronDownIcon size={14} />
            </TopNavButton>
            {openMenu === 'collections' && (
              <CollectionsMenu
                collections={vaultCollections}
                selectedCollectionId={selectedCollectionId}
                trashCount={stats.trash}
                onSelectCollection={(collectionId) => {
                  setSelectedCollectionId(collectionId)
                  setActiveScope('collection')
                  setOpenMenu(null)
                  setSearchQuery('')
                }}
                onCollectionContextMenu={(event, collection) => openContextMenu(event, { type: 'collection', collectionId: collection.id })}
                onSelectTrash={() => selectScope('trash')}
                onSelectManage={() => selectScope('manage_collections')}
              />
            )}
          </div>

          <TopNavButton active={activeScope === 'habits'} onClick={() => selectScope('habits')}>
            <StarIcon size={16} /> Habits
          </TopNavButton>
        </nav>

        {activeScope !== 'habits' && activeScope !== 'trash' && activeScope !== 'manage_collections' && (
          <div className="space-y-3 px-6 pb-4">
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search quests..."
              className="w-full max-w-xl rounded-[var(--radius-pill)] bg-[var(--bg-surface-1)] px-4 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={`rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold ${
                  selectedCategory === null
                    ? 'bg-[var(--accent-blue-bright)] text-[var(--text-on-accent)]'
                    : 'bg-[var(--bg-surface-1)] text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]'
                }`}
                onClick={() => setSelectedCategory(null)}
              >
                All categories
              </button>
              {categoryOptions.map((category) => (
                <button
                  key={category}
                  type="button"
                  className={`rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold ${
                    selectedCategory === category
                      ? 'bg-[var(--accent-blue-bright)] text-[var(--text-on-accent)]'
                      : 'bg-[var(--bg-surface-1)] text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                  onClick={() => setSelectedCategory(category)}
                >
                  {category}
                </button>
              ))}
              <label className="ml-auto flex items-center gap-2 text-xs text-[var(--text-muted)]">
                Sort
                <select
                  value={sortMode}
                  onChange={(event) => setSortMode(event.target.value as QuestSortMode)}
                  className="rounded-[var(--radius-pill)] bg-[var(--bg-surface-1)] px-3 py-1.5 text-xs text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}
      </header>

      {activeScope === 'habits' ? (
        <main className="min-h-0 flex-1 overflow-y-auto p-6">
          <HabitsPanel />
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 overflow-hidden">
          <section className="min-w-0 flex-1 overflow-y-auto p-6">
            {activeScope === 'trash' ? (
              <TrashPanel
                deletedCollections={deletedCollections.filter((collection) => collection.vault_id === activeVaultId)}
                deletedQuests={deletedQuests.filter((quest) => quest.vault_id === activeVaultId)}
                onRestoreCollection={(collectionId) => void restoreCollection(collectionId)}
                onRestoreQuest={(questId) => void restoreQuest(questId)}
              />
            ) : activeScope === 'manage_collections' ? (
              <CollectionManager
                collections={vaultCollections}
                selectedCollectionId={selectedCollectionId}
                newCollectionName={newCollectionName}
                editingCollectionId={editingCollectionId}
                editingCollectionName={editingCollectionName}
                pendingDelete={pendingDelete}
                onNewCollectionName={setNewCollectionName}
                onSubmitCollection={() => void submitCollection()}
                onSelectCollection={(collectionId) => {
                  setSelectedCollectionId(collectionId)
                  setActiveScope('collection')
                }}
                onStartEditCollection={(collection) => {
                  setEditingCollectionId(collection.id)
                  setEditingCollectionName(collection.name)
                  setPendingDelete(null)
                }}
                onEditingCollectionName={setEditingCollectionName}
                onSubmitCollectionRename={() => void submitCollectionRename()}
                onCancelCollectionRename={() => setEditingCollectionId(null)}
                onRequestDelete={(request) => {
                  setPendingDelete(request)
                  if (request) {
                    setConfirmDelete(request)
                  }
                }}
                onCollectionContextMenu={(event, collection) => openContextMenu(event, { type: 'collection', collectionId: collection.id })}
                onConfirmDelete={(request) => {
                  setConfirmDelete(request)
                }}
              />
            ) : (
              <>
                <div className="quest-glass-panel quest-interactive mb-5 rounded-[var(--radius-card)] p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      aria-label="Add quest"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] text-[var(--text-on-accent)]"
                      onClick={() => void submitQuest()}
                    >
                      <PlusIcon size={16} />
                    </button>
                    <input
                      value={draftTitle}
                      onChange={(event) => setDraftTitle(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void submitQuest()
                        }
                      }}
                      placeholder={activeScope === 'collection' ? `Add to ${selectedCollection?.name ?? DEFAULT_COLLECTION_LABEL}...` : 'Add a task...'}
                      className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    <div data-quest-floating="true" className="relative">
                      <button
                        type="button"
                        className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
                        onClick={() => setOpenMenu(openMenu === 'create_due' ? null : 'create_due')}
                      >
                        Due
                      </button>
                      {openMenu === 'create_due' ? (
                        <DueDatePopover
                          onApply={(value) => {
                            setManualDueDate({ value })
                            setOpenMenu(null)
                          }}
                        />
                      ) : null}
                    </div>
                    <div data-quest-floating="true" className="relative">
                      <button
                        type="button"
                        className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
                        onClick={() => setOpenMenu(openMenu === 'create_reminder' ? null : 'create_reminder')}
                      >
                        Remind
                      </button>
                      {openMenu === 'create_reminder' ? (
                        <ReminderPopover
                          onApply={(value) => {
                            setManualReminderAt({ value })
                            setOpenMenu(null)
                          }}
                        />
                      ) : null}
                    </div>
                  </div>
                  <SmartCaptureChips
                    cleanTitle={smartCapture.cleanTitle}
                    rawTitle={draftTitle}
                    suggestions={activeSmartSuggestions}
                    manualDueDate={manualDueDate}
                    manualReminderAt={manualReminderAt}
                    onRemoveSuggestion={(suggestionId) => setDisabledSmartSuggestionIds((ids) => [...ids, suggestionId])}
                    onRemoveManualDueDate={() => setManualDueDate(null)}
                    onRemoveManualReminder={() => setManualReminderAt(null)}
                  />
                </div>

                {activeScope === 'collection' && (
                  <div className="mb-5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={`rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold ${
                        selectedCollectionId === null
                          ? 'bg-[var(--accent-blue-bright)] text-[var(--text-on-accent)]'
                          : 'bg-[var(--bg-surface-1)] text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]'
                      }`}
                      onClick={() => {
                        setSelectedCollectionId(null)
                        setSearchQuery('')
                      }}
                    >
                      {DEFAULT_COLLECTION_LABEL}
                    </button>
                    {vaultCollections.map((collection) => (
                      <button
                        key={collection.id}
                        type="button"
                        className={`rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold ${
                          selectedCollectionId === collection.id
                            ? 'bg-[var(--accent-blue-bright)] text-[var(--text-on-accent)]'
                            : 'bg-[var(--bg-surface-1)] text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]'
                        }`}
                        onClick={() => {
                          setSelectedCollectionId(collection.id)
                          setSearchQuery('')
                        }}
                        onContextMenu={(event) => openContextMenu(event, { type: 'collection', collectionId: collection.id })}
                      >
                        {collection.name}
                      </button>
                    ))}
                  </div>
                )}

                {activeScope === 'myday' && myDaySuggestions.length > 0 && (
                  <MyDaySuggestions
                    suggestions={myDaySuggestions}
                    collections={vaultCollections}
                    onAdd={(questId) => void setQuestMyDay(questId, true)}
                    onOpen={setActiveQuestId}
                    onContextMenu={(event, quest) => openContextMenu(event, { type: 'quest', questId: quest.id })}
                  />
                )}

                {activeScope === 'myday' && (
                  <MyDayAiPlanner
                    summary={myDayAiSummary}
                    actions={myDayAiActions}
                    isBusy={isPlanningMyDay}
                    error={myDayAiError}
                    onPlan={() => void planMyDayWithAi()}
                    onAccept={(action) => void acceptMyDayAiAction(action)}
                    onDismiss={(action) => setMyDayAiActions((actions) => actions.filter((candidate) => candidate !== action))}
                  />
                )}

                {selectedQuestIds.length > 0 && (
                  <BulkQuestToolbar
                    selectedCount={selectedQuestIds.length}
                    collections={vaultCollections}
                    bulkCollectionId={bulkCollectionId}
                    onCollectionChange={setBulkCollectionId}
                    onClear={() => setSelectedQuestIds([])}
                    onComplete={() => void runBulkAction('complete')}
                    onStar={() => void runBulkAction('star')}
                    onMyDay={() => void runBulkAction('myday')}
                    onMove={() => void runBulkAction('move')}
                    onDelete={() => setQuestDeleteRequest({ questIds: selectedQuestIds, title: `${selectedQuestIds.length} selected quest${selectedQuestIds.length === 1 ? '' : 's'}` })}
                  />
                )}

                <QuestList
                  quests={visibleQuests}
                  collections={vaultCollections}
                  subtasks={subtasks}
                  activeQuestId={activeQuestId}
                  selectedQuestIds={selectedQuestIds}
                  onOpen={setActiveQuestId}
                  onSelect={toggleQuestSelection}
                  onComplete={(questId) => void completeQuest(questId)}
                  onToggleStar={(questId) => void toggleQuestStar(questId)}
                  onContextMenu={(event, quest) => openContextMenu(event, { type: 'quest', questId: quest.id })}
                  onUpdateStatus={(quest, status) => void updateQuest({ ...quest, status, completed_at: status === 'done' ? new Date().toISOString() : null })}
                />
              </>
            )}
          </section>

          {activeQuestId && activeScope !== 'trash' && (
            <aside className="animate-slide-in-right w-[420px] shrink-0 overflow-y-auto bg-[var(--bg-surface-1)] [border-left:var(--border-subtle)]">
              <QuestDetailPanel />
            </aside>
          )}
        </main>
      )}

      {contextMenu && (
        <QuestContextMenu
          contextMenu={contextMenu}
          quests={vaultQuests}
          collections={vaultCollections}
          myDayIds={myDayIds}
          onOpenQuest={(questId) => {
            setActiveQuestId(questId)
            closeContextMenu()
          }}
          onToggleComplete={(quest) => {
            void completeOrReopenQuest(quest)
            closeContextMenu()
          }}
          onToggleMyDay={(quest) => {
            void setQuestMyDay(quest.id, !myDayIds.includes(quest.id))
            closeContextMenu()
          }}
          onToggleImportant={(quest) => {
            void toggleQuestStar(quest.id)
            closeContextMenu()
          }}
          onMoveQuest={(quest, collectionId) => {
            void updateQuest({ ...quest, collection_id: collectionId })
            closeContextMenu()
          }}
          onSetDueDate={(quest, dateValue) => {
            void updateQuestDueDate(quest, dateValue)
            closeContextMenu()
          }}
          onAddReminder={(quest) => {
            void addReminder(quest.id, reminderTomorrowMorningIso())
            closeContextMenu()
          }}
          onDuplicateQuest={(quest) => {
            void duplicateQuest(quest)
            closeContextMenu()
          }}
          onDeleteQuest={(questId) => {
            const quest = vaultQuests.find((candidate) => candidate.id === questId)
            setQuestDeleteRequest({ questIds: [questId], title: quest?.title ?? 'Quest' })
            closeContextMenu()
          }}
          onRenameCollection={(collection) => {
            setActiveScope('collection')
            setSelectedCollectionId(collection.id)
            setEditingCollectionId(collection.id)
            setEditingCollectionName(collection.name)
            closeContextMenu()
          }}
          onNewTaskInCollection={(collection) => {
            setActiveScope('collection')
            setSelectedCollectionId(collection.id)
            setDraftTitle('')
            closeContextMenu()
          }}
          onDeleteCollection={(collectionId) => {
            setActiveScope('collection')
            setSelectedCollectionId(collectionId)
            setConfirmDelete({ type: 'collection', id: collectionId })
            closeContextMenu()
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={confirmDeleteTitle}
          body={confirmDeleteBody}
          confirmLabel="Delete"
          isDanger
          isBusy={isDeletingCollectionEntity}
          onCancel={() => {
            setConfirmDelete(null)
            setPendingDelete(null)
          }}
          onConfirm={() => void confirmCollectionEntityDelete()}
        />
      )}

      {questDeleteRequest && (
        <ConfirmDialog
          title={`Delete "${questDeleteRequest.title}"?`}
          body="This moves the quest to Trash and keeps a sync tombstone for other devices."
          confirmLabel="Delete"
          isDanger
          isBusy={isDeletingQuestEntity}
          onCancel={() => setQuestDeleteRequest(null)}
          onConfirm={() => void confirmQuestEntityDelete()}
        />
      )}
    </div>
  )
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <p className="text-xs text-[var(--text-muted)]">{label}</p>
      <p className="mt-1 text-xl font-bold text-[var(--text-primary)]">{value}</p>
    </div>
  )
}

function CountBadge({ value, active }: { value: number; active: boolean }) {
  return (
    <span className={`rounded-[var(--radius-pill)] px-2 py-0.5 text-[10px] ${active ? 'bg-[var(--bg-base)] text-[var(--text-primary)]' : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)]'}`}>
      {value}
    </span>
  )
}

function TopNavButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-2 rounded-[var(--radius-pill)] px-4 py-2 text-sm font-semibold transition-colors ${
        active
          ? 'bg-[var(--accent-blue-bright)] text-[var(--text-on-accent)]'
          : 'bg-[var(--bg-surface-1)] text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]'
      }`}
    >
      {children}
    </button>
  )
}

function DueDatePopover({ onApply }: { onApply: (value: string | null) => void }) {
  return (
    <div data-quest-floating="true" className="absolute right-0 top-10 z-30 w-72 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 shadow-[var(--shadow-card)] [border:var(--border-panel)]">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Due date</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(todayDateInput()))}>
          Today
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(tomorrowDateInput()))}>
          Tomorrow
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(thisWeekendDateInput()))}>
          This weekend
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(dateInputToIso(nextWeekDateInput()))}>
          Next week
        </button>
      </div>
      <label className="mt-3 block text-xs text-[var(--text-muted)]">
        Pick date
        <input
          type="date"
          className="mt-1 w-full rounded-[var(--radius-sm)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          onChange={(event) => {
            if (event.target.value) onApply(dateInputToIso(event.target.value))
          }}
        />
      </label>
      <label className="mt-3 block text-xs text-[var(--text-muted)]">
        Pick date & time
        <input
          type="datetime-local"
          className="mt-1 w-full rounded-[var(--radius-sm)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          onChange={(event) => {
            if (event.target.value) onApply(dateTimeInputToIso(event.target.value))
          }}
        />
      </label>
      <button type="button" className="mt-3 w-full rounded-[var(--radius-sm)] px-3 py-2 text-xs font-semibold text-[var(--text-muted)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={() => onApply(null)}>
        Clear
      </button>
    </div>
  )
}

function ReminderPopover({ onApply }: { onApply: (value: string | null) => void }) {
  return (
    <div data-quest-floating="true" className="absolute right-0 top-10 z-30 w-72 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 shadow-[var(--shadow-card)] [border:var(--border-panel)]">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Reminder</p>
      <div className="grid gap-2">
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(reminderLaterTodayIso())}>
          Later today
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(reminderTomorrowMorningIso())}>
          Tomorrow morning
        </button>
        <button type="button" className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] px-3 py-2 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]" onClick={() => onApply(reminderThisWeekendIso())}>
          This weekend
        </button>
      </div>
      <label className="mt-3 block text-xs text-[var(--text-muted)]">
        Custom
        <input
          type="datetime-local"
          className="mt-1 w-full rounded-[var(--radius-sm)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          onChange={(event) => {
            if (event.target.value) onApply(dateTimeInputToIso(event.target.value))
          }}
        />
      </label>
      <button type="button" className="mt-3 w-full rounded-[var(--radius-sm)] px-3 py-2 text-xs font-semibold text-[var(--text-muted)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={() => onApply(null)}>
        Clear
      </button>
    </div>
  )
}

function SmartCaptureChips({
  cleanTitle,
  rawTitle,
  suggestions,
  manualDueDate,
  manualReminderAt,
  onRemoveSuggestion,
  onRemoveManualDueDate,
  onRemoveManualReminder,
}: {
  cleanTitle: string
  rawTitle: string
  suggestions: QuestSmartSuggestion[]
  manualDueDate: ManualDateOverride | null
  manualReminderAt: ManualDateOverride | null
  onRemoveSuggestion: (suggestionId: string) => void
  onRemoveManualDueDate: () => void
  onRemoveManualReminder: () => void
}) {
  const hasChips = suggestions.length > 0 || manualDueDate || manualReminderAt
  if (!rawTitle.trim() || !hasChips) {
    return null
  }

  const cleaned = cleanTitle.trim()

  return (
    <div className="mt-3 space-y-2">
      {cleaned && cleaned !== rawTitle.trim() ? (
        <p className="text-xs text-[var(--text-muted)]">
          Will create: <span className="font-semibold text-[var(--text-secondary)]">{cleaned}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.id}
            type="button"
            className="rounded-[var(--radius-pill)] bg-[var(--accent-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]"
            title={`${Math.round(suggestion.confidence * 100)}% confidence. Click to remove.`}
            onClick={() => onRemoveSuggestion(suggestion.id)}
          >
            {suggestion.label} x
          </button>
        ))}
        {manualDueDate ? (
          <button
            type="button"
            className="rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
            onClick={onRemoveManualDueDate}
          >
            {manualDueDate.value ? `Due ${formatDateTimeChip(manualDueDate.value)}` : 'No due date'} x
          </button>
        ) : null}
        {manualReminderAt ? (
          <button
            type="button"
            className="rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
            onClick={onRemoveManualReminder}
          >
            {manualReminderAt.value ? `Remind ${formatDateTimeChip(manualReminderAt.value)}` : 'No reminder'} x
          </button>
        ) : null}
      </div>
    </div>
  )
}

function MyDaySuggestions({
  suggestions,
  collections,
  onAdd,
  onOpen,
  onContextMenu,
}: {
  suggestions: Quest[]
  collections: QuestCollection[]
  onAdd: (questId: string) => void
  onOpen: (questId: string) => void
  onContextMenu: (event: MouseEvent, quest: Quest) => void
}) {
  return (
    <section className="quest-glass-panel mb-5 rounded-[var(--radius-card)] p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">Suggestions</h2>
        <span className="text-xs text-[var(--text-muted)]">{suggestions.length}</span>
      </div>
      <div className="grid gap-2 xl:grid-cols-2">
        {suggestions.map((quest) => (
          <article
            key={quest.id}
            className="quest-ai-card quest-interactive flex items-center justify-between gap-3 rounded-[var(--radius-card)] p-3"
            onContextMenu={(event) => onContextMenu(event, quest)}
          >
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onOpen(quest.id)}>
              <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{quest.title}</p>
              <p className="mt-1 truncate text-xs text-[var(--text-muted)]">
                {suggestionReason(quest)} / {collectionName(collections, quest.collection_id)}
              </p>
            </button>
            <button
              type="button"
              className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)]"
              onClick={() => onAdd(quest.id)}
            >
              Add
            </button>
          </article>
        ))}
      </div>
    </section>
  )
}

function MyDayAiPlanner({
  summary,
  actions,
  isBusy,
  error,
  onPlan,
  onAccept,
  onDismiss,
}: {
  summary: string | null
  actions: QuestAiProposalAction[]
  isBusy: boolean
  error: string | null
  onPlan: () => void
  onAccept: (action: QuestAiProposalAction) => void
  onDismiss: (action: QuestAiProposalAction) => void
}) {
  return (
    <section className="quest-glass-panel mb-5 rounded-[var(--radius-card)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">AI Planner</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Suggestions are review-only until you accept them.</p>
        </div>
        <button
          type="button"
          className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-4 py-2 text-xs font-semibold text-[var(--text-on-accent)] disabled:cursor-not-allowed disabled:opacity-60"
          onClick={onPlan}
          disabled={isBusy}
        >
          {isBusy ? 'Planning...' : 'Plan My Day'}
        </button>
      </div>
      {error && <p className="mt-3 rounded-[var(--radius-sm)] bg-[var(--danger-surface)] px-3 py-2 text-xs text-[var(--color-danger)]">{error}</p>}
      {summary && <p className="mt-3 text-sm text-[var(--text-secondary)]">{summary}</p>}
      {actions.length > 0 && (
        <div className="mt-3 grid gap-2 xl:grid-cols-2">
          {actions.map((action) => (
            <article key={`${action.type}-${action.label}-${action.confidence}`} className="quest-ai-card quest-interactive rounded-[var(--radius-card)] p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--text-primary)]">{action.label}</p>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">{action.rationale}</p>
                </div>
                <span className="rounded-[var(--radius-pill)] bg-[var(--bg-base)] px-2 py-1 text-[10px] font-semibold text-[var(--text-muted)]">
                  {Math.round(action.confidence * 100)}%
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)]" onClick={() => onAccept(action)}>
                  Accept
                </button>
                <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs text-[var(--text-muted)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={() => onDismiss(action)}>
                  Dismiss
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

function BulkQuestToolbar({
  selectedCount,
  collections,
  bulkCollectionId,
  onCollectionChange,
  onClear,
  onComplete,
  onStar,
  onMyDay,
  onMove,
  onDelete,
}: {
  selectedCount: number
  collections: QuestCollection[]
  bulkCollectionId: string
  onCollectionChange: (collectionId: string) => void
  onClear: () => void
  onComplete: () => void
  onStar: () => void
  onMyDay: () => void
  onMove: () => void
  onDelete: () => void
}) {
  return (
    <section className="quest-glass-panel sticky top-0 z-10 mb-5 rounded-[var(--radius-card)] p-3 shadow-[var(--shadow-card)] [border:var(--border-panel)]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto rounded-[var(--radius-pill)] bg-[var(--accent-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]">
          {selectedCount} selected
        </span>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={onComplete}>Complete</button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={onStar}>Star</button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={onMyDay}>My Day</button>
        <select
          value={bulkCollectionId}
          onChange={(event) => onCollectionChange(event.target.value)}
          className="rounded-[var(--radius-pill)] bg-[var(--bg-base)] px-3 py-1.5 text-xs text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
        >
          <option value="">Move...</option>
          <option value="__tasks">{DEFAULT_COLLECTION_LABEL}</option>
          {collections.map((collection) => (
            <option key={collection.id} value={collection.id}>{collection.name}</option>
          ))}
        </select>
        <button type="button" className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] disabled:cursor-not-allowed disabled:opacity-60" onClick={onMove} disabled={!bulkCollectionId}>
          Move
        </button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] [border:var(--border-subtle)] hover:bg-[var(--danger-surface)]" onClick={onDelete}>Delete</button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]" onClick={onClear}>Clear</button>
      </div>
    </section>
  )
}

function CollectionsMenu({
  collections,
  selectedCollectionId,
  trashCount,
  onSelectCollection,
  onCollectionContextMenu,
  onSelectTrash,
  onSelectManage,
}: {
  collections: QuestCollection[]
  selectedCollectionId: string | null
  trashCount: number
  onSelectCollection: (collectionId: string | null) => void
  onCollectionContextMenu: (event: MouseEvent, collection: QuestCollection) => void
  onSelectTrash: () => void
  onSelectManage: () => void
}) {
  return (
    <div data-quest-floating="true" className="quest-floating absolute left-0 top-12 z-30 max-h-[560px] w-[360px] overflow-y-auto rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 shadow-[var(--shadow-card)] [border:var(--border-panel)]">
      <button
        type="button"
        className={`mb-3 flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm ${
          selectedCollectionId === null
            ? 'bg-[var(--accent-surface)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]'
        }`}
        onClick={() => onSelectCollection(null)}
      >
        <ListIcon size={14} /> {DEFAULT_COLLECTION_LABEL}
      </button>
      <button
        type="button"
        className="mb-3 flex w-full items-center justify-between rounded-[var(--radius-sm)] px-3 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
        onClick={onSelectTrash}
      >
        <span className="flex items-center gap-2"><TrashIcon size={14} /> Trash</span>
        <CountBadge value={trashCount} active={false} />
      </button>
      <section className="mb-3">
        <p className="mb-1 px-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Other collections</p>
        <div className="space-y-1">
          {collections.length === 0 ? (
            <p className="px-2 py-1 text-xs text-[var(--text-muted)]">No custom collections</p>
          ) : (
            collections.map((collection) => (
              <button
                key={collection.id}
                type="button"
                className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm ${
                  selectedCollectionId === collection.id
                    ? 'bg-[var(--accent-surface)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]'
                }`}
                onClick={() => onSelectCollection(collection.id)}
                onContextMenu={(event) => onCollectionContextMenu(event, collection)}
              >
                <FolderIcon size={14} /> <span className="truncate">{collection.name}</span>
              </button>
            ))
          )}
        </div>
      </section>
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
        onClick={onSelectManage}
      >
        <FolderIcon size={14} /> Collection Management
      </button>
    </div>
  )
}

function CollectionManager(props: {
  collections: QuestCollection[]
  selectedCollectionId: string | null
  newCollectionName: string
  editingCollectionId: string | null
  editingCollectionName: string
  pendingDelete: DeleteRequest | null
  onNewCollectionName: (value: string) => void
  onSubmitCollection: () => void
  onSelectCollection: (collectionId: string) => void
  onStartEditCollection: (collection: QuestCollection) => void
  onEditingCollectionName: (value: string) => void
  onSubmitCollectionRename: () => void
  onCancelCollectionRename: () => void
  onRequestDelete: (request: DeleteRequest | null) => void
  onCollectionContextMenu: (event: MouseEvent, collection: QuestCollection) => void
  onConfirmDelete: (request: DeleteRequest) => void
}) {
  return (
    <div className="quest-glass-panel mb-5 rounded-[var(--radius-card)] p-4">
      <div className="quest-ai-card rounded-[var(--radius-card)] p-3">
        <p className="text-sm font-semibold text-[var(--text-primary)]">New collection</p>
        <div className="mt-3 grid gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
          <input
            value={props.newCollectionName}
            onChange={(event) => props.onNewCollectionName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') props.onSubmitCollection()
            }}
            placeholder="Collection name..."
            className="min-w-0 rounded-[var(--radius-pill)] bg-[var(--bg-base)] px-4 py-2 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          />
          <button
            type="button"
            className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-4 py-2 text-sm font-semibold text-[var(--text-on-accent)]"
            onClick={props.onSubmitCollection}
          >
            Add
          </button>
        </div>
      </div>

      <section className="mt-4 rounded-[var(--radius-card)] bg-[var(--bg-base)] p-3 [border:var(--border-subtle)]">
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm font-semibold text-[var(--text-primary)]">Collections</p>
          <span className="font-mono text-[11px] text-[var(--text-muted)]">{props.collections.length}</span>
        </div>
        <div className="space-y-2">
          {props.collections.length === 0 ? (
            <p className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-1)] px-3 py-2 text-xs text-[var(--text-muted)]">No custom collections yet.</p>
          ) : (
            props.collections.map((collection) => (
              <div
                key={collection.id}
                className={`quest-interactive rounded-[var(--radius-sm)] bg-[var(--bg-surface-1)] p-3 [border:var(--border-subtle)] ${props.selectedCollectionId === collection.id ? 'shadow-[var(--glow-panel)]' : ''}`}
                onContextMenu={(event) => props.onCollectionContextMenu(event, collection)}
              >
                {props.editingCollectionId === collection.id ? (
                  <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto_auto]">
                    <input
                      value={props.editingCollectionName}
                      onChange={(event) => props.onEditingCollectionName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') props.onSubmitCollectionRename()
                        if (event.key === 'Escape') props.onCancelCollectionRename()
                      }}
                      className="min-w-0 rounded-[var(--radius-pill)] bg-[var(--bg-base)] px-3 py-1.5 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                      autoFocus
                    />
                    <button type="button" className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)]" onClick={props.onSubmitCollectionRename}>Save</button>
                    <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs text-[var(--text-muted)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={props.onCancelCollectionRename}>Cancel</button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      className="min-w-0 truncate text-left text-sm font-semibold text-[var(--text-primary)]"
                      onClick={() => props.onSelectCollection(collection.id)}
                    >
                      {collection.name}
                    </button>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]" onClick={() => props.onStartEditCollection(collection)}>Edit</button>
                      {props.pendingDelete?.type === 'collection' && props.pendingDelete.id === collection.id ? (
                        <>
                          <button type="button" className="text-xs text-[var(--color-danger)]" onClick={() => props.onConfirmDelete({ type: 'collection', id: collection.id })}>Confirm</button>
                          <button type="button" className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]" onClick={() => props.onRequestDelete(null)}>Cancel</button>
                        </>
                      ) : (
                        <button type="button" className="text-xs text-[var(--text-muted)] hover:text-[var(--color-danger)]" onClick={() => props.onRequestDelete({ type: 'collection', id: collection.id })}>Delete</button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}

function QuestList({
  quests,
  collections,
  subtasks,
  activeQuestId,
  selectedQuestIds,
  onOpen,
  onSelect,
  onComplete,
  onToggleStar,
  onContextMenu,
  onUpdateStatus,
}: {
  quests: Quest[]
  collections: QuestCollection[]
  subtasks: QuestSubtask[]
  activeQuestId: string | null
  selectedQuestIds: string[]
  onOpen: (questId: string) => void
  onSelect: (questId: string, selected: boolean) => void
  onComplete: (questId: string) => void
  onToggleStar: (questId: string) => void
  onContextMenu: (event: MouseEvent, quest: Quest) => void
  onUpdateStatus: (quest: Quest, status: Quest['status']) => void
}) {
  if (quests.length === 0) {
    return (
      <div className="quest-glass-panel rounded-[var(--radius-card)] border border-dashed border-[var(--text-muted)] px-5 py-12 text-center">
        <p className="text-sm font-semibold text-[var(--text-primary)]">No quests here.</p>
        <p className="mt-2 text-sm text-[var(--text-muted)]">Add a task above or choose another filter.</p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {quests.map((quest) => (
        <QuestRow
          key={quest.id}
          quest={quest}
          collectionLabel={collectionName(collections, quest.collection_id)}
          progress={questProgress(quest, subtasks)}
          isActive={quest.id === activeQuestId}
          isSelected={selectedQuestIds.includes(quest.id)}
          onOpen={() => onOpen(quest.id)}
          onSelect={(selected) => onSelect(quest.id, selected)}
          onComplete={() => onComplete(quest.id)}
          onToggleStar={() => onToggleStar(quest.id)}
          onContextMenu={(event) => onContextMenu(event, quest)}
          onUpdateStatus={(status) => onUpdateStatus(quest, status)}
        />
      ))}
    </div>
  )
}

function QuestRow(props: {
  quest: Quest
  collectionLabel: string
  progress: number
  isActive: boolean
  isSelected: boolean
  onOpen: () => void
  onSelect: (selected: boolean) => void
  onComplete: () => void
  onToggleStar: () => void
  onContextMenu: (event: MouseEvent) => void
  onUpdateStatus: (status: Quest['status']) => void
}) {
  const meta = dueDateMeta(props.quest.due_date)
  const isDone = props.quest.status === 'done'
  const iconLabel = questIconLabel(props.quest)
  return (
    <article
      className={`quest-interactive flex items-center gap-3 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] px-4 py-3 ${props.isActive ? 'border border-[var(--accent-blue-bright)] shadow-[var(--glow-panel)]' : '[border:var(--border-subtle)] hover:border-[var(--accent-blue-bright)]'}`}
      onContextMenu={props.onContextMenu}
    >
      <input
        type="checkbox"
        aria-label={`Select ${props.quest.title}`}
        checked={props.isSelected}
        className="h-4 w-4 shrink-0 accent-[var(--accent-blue-bright)]"
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => props.onSelect(event.target.checked)}
      />
      <button
        type="button"
        aria-label={isDone ? 'Completed' : 'Complete quest'}
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-pill)] border transition-colors ${
          isDone ? 'border-[var(--color-success)] bg-[var(--color-success)] text-[var(--text-primary)]' : 'border-[var(--text-muted)] text-transparent hover:border-[var(--color-success)] hover:text-[var(--color-success)]'
        }`}
        onClick={props.onComplete}
      >
        <CheckIcon size={13} />
      </button>
      <button
        type="button"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-xs font-bold text-[var(--accent-blue-bright)] [border:var(--border-subtle)]"
        onClick={props.onOpen}
        title="Quest icon"
      >
        {iconLabel}
      </button>
      <button type="button" className="min-w-0 flex-1 text-left" onClick={props.onOpen}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <p className={`truncate text-sm font-semibold ${isDone ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'}`}>
            {props.quest.title}
          </p>
          <span className="shrink-0 text-[11px] font-semibold text-[var(--text-muted)]">{props.progress}%</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)]">
          <span className="quest-progress-fill block h-full rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)]" style={{ width: `${props.progress}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[var(--text-muted)]">{statusLabel(props.quest.status)}</span>
          <span className="text-[var(--text-muted)]">/</span>
          <span className="text-[var(--text-secondary)]">{props.collectionLabel}</span>
          {props.quest.category && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              <span className="text-[var(--text-secondary)]">{props.quest.category}</span>
            </>
          )}
          {meta && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              <span className={dueToneClass(meta.tone)}>{meta.label}</span>
            </>
          )}
          {props.quest.priority !== 'none' && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              <span className="uppercase text-[var(--accent-blue-bright)]">{props.quest.priority}</span>
            </>
          )}
          {props.quest.energy_level && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              <span className="capitalize text-[var(--text-secondary)]">{props.quest.energy_level} energy</span>
            </>
          )}
          {props.quest.estimate_minutes !== null && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              <span className="text-[var(--text-secondary)]">{props.quest.estimate_minutes}m</span>
            </>
          )}
          {props.quest.rrule && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              <span className="text-[var(--text-secondary)]">Repeats</span>
            </>
          )}
        </div>
      </button>
      <select
        aria-label="Quest status"
        value={props.quest.status}
        onChange={(event) => props.onUpdateStatus(event.target.value as Quest['status'])}
        className="hidden rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs text-[var(--text-secondary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none xl:block"
      >
        <option value="backlog">Backlog</option>
        <option value="todo">Not Started</option>
        <option value="in_progress">In Progress</option>
        <option value="done">Completed</option>
      </select>
      <button
        type="button"
        aria-label={props.quest.is_starred ? 'Remove from Important' : 'Mark Important'}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-pill)] transition-colors ${
          props.quest.is_starred
            ? 'border border-[var(--color-warning)] text-[var(--color-warning)]'
            : 'text-[var(--text-muted)] [border:var(--border-subtle)] hover:border-[var(--color-warning)] hover:text-[var(--color-warning)]'
        }`}
        onClick={props.onToggleStar}
      >
        <StarIcon size={16} />
      </button>
    </article>
  )
}

function ContextMenuButton({
  children,
  onClick,
  danger = false,
}: {
  children: ReactNode
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      className={`flex w-full items-center justify-between rounded-[var(--radius-sm)] px-3 py-2 text-left text-sm transition-colors ${
        danger
          ? 'text-[var(--color-danger)] hover:bg-[var(--danger-surface)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]'
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

function ContextMenuDivider() {
  return <div className="my-2 h-px bg-[var(--border-subtle)]" />
}

function QuestContextMenu({
  contextMenu,
  quests,
  collections,
  myDayIds,
  onOpenQuest,
  onToggleComplete,
  onToggleMyDay,
  onToggleImportant,
  onMoveQuest,
  onSetDueDate,
  onAddReminder,
  onDuplicateQuest,
  onDeleteQuest,
  onRenameCollection,
  onNewTaskInCollection,
  onDeleteCollection,
}: {
  contextMenu: NonNullable<ContextMenuState>
  quests: Quest[]
  collections: QuestCollection[]
  myDayIds: string[]
  onOpenQuest: (questId: string) => void
  onToggleComplete: (quest: Quest) => void
  onToggleMyDay: (quest: Quest) => void
  onToggleImportant: (quest: Quest) => void
  onMoveQuest: (quest: Quest, collectionId: string | null) => void
  onSetDueDate: (quest: Quest, dateValue: string | null) => void
  onAddReminder: (quest: Quest) => void
  onDuplicateQuest: (quest: Quest) => void
  onDeleteQuest: (questId: string) => void
  onRenameCollection: (collection: QuestCollection) => void
  onNewTaskInCollection: (collection: QuestCollection) => void
  onDeleteCollection: (collectionId: string) => void
}) {
  if (contextMenu.type === 'quest') {
    const quest = quests.find((item) => item.id === contextMenu.questId)
    if (!quest) return null
    const isDone = quest.status === 'done'
    const isInMyDay = myDayIds.includes(quest.id)

    return (
      <div
        data-quest-floating="true"
        className="quest-floating fixed z-50 max-h-[min(620px,calc(100vh-24px))] w-72 overflow-y-auto rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--shadow-card)] [border:var(--border-panel)]"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        role="menu"
      >
        <ContextMenuButton onClick={() => onOpenQuest(quest.id)}>Open details</ContextMenuButton>
        <ContextMenuButton onClick={() => onToggleComplete(quest)}>{isDone ? 'Mark as active' : 'Mark complete'}</ContextMenuButton>
        <ContextMenuButton onClick={() => onToggleMyDay(quest)}>{isInMyDay ? 'Remove from My Day' : 'Add to My Day'}</ContextMenuButton>
        <ContextMenuButton onClick={() => onToggleImportant(quest)}>{quest.is_starred ? 'Remove Important' : 'Mark Important'}</ContextMenuButton>
        <ContextMenuDivider />
        <p className="px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Due</p>
        <ContextMenuButton onClick={() => onSetDueDate(quest, todayDateInput())}>Today</ContextMenuButton>
        <ContextMenuButton onClick={() => onSetDueDate(quest, tomorrowDateInput())}>Tomorrow</ContextMenuButton>
        <ContextMenuButton onClick={() => onSetDueDate(quest, null)}>Clear due date</ContextMenuButton>
        <ContextMenuButton onClick={() => onAddReminder(quest)}>Remind tomorrow 9:00 AM</ContextMenuButton>
        <ContextMenuDivider />
        <p className="px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Move to</p>
        <ContextMenuButton onClick={() => onMoveQuest(quest, null)}>{DEFAULT_COLLECTION_LABEL}</ContextMenuButton>
        {collections.map((collection) => (
          <ContextMenuButton key={collection.id} onClick={() => onMoveQuest(quest, collection.id)}>
            {collection.name}
          </ContextMenuButton>
        ))}
        <ContextMenuDivider />
        <ContextMenuButton onClick={() => onDuplicateQuest(quest)}>Duplicate task</ContextMenuButton>
        <ContextMenuButton danger onClick={() => onDeleteQuest(quest.id)}>Delete task</ContextMenuButton>
      </div>
    )
  }

  if (contextMenu.type === 'collection') {
    const collection = collections.find((item) => item.id === contextMenu.collectionId)
    if (!collection) return null
    return (
      <div
        data-quest-floating="true"
        className="quest-floating fixed z-50 max-h-[min(520px,calc(100vh-24px))] w-72 overflow-y-auto rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--shadow-card)] [border:var(--border-panel)]"
        style={{ left: contextMenu.x, top: contextMenu.y }}
        role="menu"
      >
        <ContextMenuButton onClick={() => onNewTaskInCollection(collection)}>New task here</ContextMenuButton>
        <ContextMenuButton onClick={() => onRenameCollection(collection)}>Rename collection</ContextMenuButton>
        <ContextMenuDivider />
        <ContextMenuButton danger onClick={() => onDeleteCollection(collection.id)}>Delete collection</ContextMenuButton>
      </div>
    )
  }

  return null
}

function TrashPanel({
  deletedCollections,
  deletedQuests,
  onRestoreCollection,
  onRestoreQuest,
}: {
  deletedCollections: QuestCollection[]
  deletedQuests: Quest[]
  onRestoreCollection: (collectionId: string) => void
  onRestoreQuest: (questId: string) => void
}) {
  return (
    <div className="space-y-5">
      <div className="quest-glass-panel rounded-[var(--radius-card)] p-4">
        <p className="text-sm font-semibold text-[var(--text-primary)]">Trash</p>
        <p className="mt-1 text-sm text-[var(--text-muted)]">Restore deleted quest items when needed.</p>
      </div>
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Deleted quests</h2>
        <div className="space-y-2">
          {deletedQuests.length === 0 ? (
            <p className="rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-4 text-sm text-[var(--text-muted)] [border:var(--border-subtle)]">No deleted quests.</p>
          ) : (
            deletedQuests.map((quest) => (
              <div key={quest.id} className="quest-interactive flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 [border:var(--border-subtle)]">
                <span className="truncate text-sm text-[var(--text-primary)]">{quest.title}</span>
                <button type="button" className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)]" onClick={() => onRestoreQuest(quest.id)}>Restore</button>
              </div>
            ))
          )}
        </div>
      </section>
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Deleted collections</h2>
        <div className="space-y-2">
          {deletedCollections.length === 0 ? (
            <p className="rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-4 text-sm text-[var(--text-muted)] [border:var(--border-subtle)]">No deleted collections.</p>
          ) : (
            deletedCollections.map((collection) => (
              <div key={collection.id} className="quest-interactive flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 [border:var(--border-subtle)]">
                <span className="truncate text-sm text-[var(--text-primary)]">{collection.name}</span>
                <button type="button" className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)]" onClick={() => onRestoreCollection(collection.id)}>Restore</button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
