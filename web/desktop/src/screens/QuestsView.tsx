import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import VirtualList from '../components/ui/VirtualList'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import AirGapBlocker from '../components/AirGapBlocker'
import ConfirmDialog from '../components/ConfirmDialog'
import HabitsPanel from '../components/HabitsPanel'
import QuestDetailPanel from '../components/QuestDetailPanel'
import QuestSchedulePopover from '../components/QuestSchedulePopover'
import QuestAiProposalDetails from '../components/QuestAiProposalDetails'
import NativeCompletionRecovery from '../components/NativeCompletionRecovery'
import QuestCollectionRestoreReview from '../components/QuestCollectionRestoreReview'
import { isDesktop } from '../platform/runtime'
import Select from '../components/ui/Select'
import { Button } from '../components/ui/Button'
import { IconButton } from '../components/ui/IconButton'
import { ActionMenu, type ContextMenuItem } from '../components/ui/ContextMenu'
import { Check, Folder, LoaderCircle, MoreHorizontal, PenLine, Plus, RotateCcw, Sparkles, Trash2, X } from '../components/ui/icons'
import { Tooltip } from '../components/ui/Tooltip'
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  ListIcon,
  PlusIcon,
  CloseIcon,
  SearchIcon,
  StarIcon,
  TrashIcon,
} from '../components/icons'
import { useToast } from '../components/ui/toastContext'
import { CollectionRefreshRequiredError, questProposalSource, useQuestStore, type CreateQuestOptions, type QuestAiProposalAction } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useAuthStore } from '../store/authStore'
import { initialQuestView, questViewKey, useQuestViewStore, type QuestEntryScope, type QuestScope, type QuestSortMode } from '../store/questViewStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import type { Quest, QuestCollection, QuestSubtask } from '../types/workspace'
import { parseQuestSmartCapture, type QuestSmartSuggestion } from '../utils/questSmartCapture'
import { projectQuestDay, questDueDay } from '../utils/questDay'
import { addCalendarDays, systemTimeZone } from '../utils/calendarModel'
import { useQuestCaptureCheckpoint } from '../platform/useQuestCaptureCheckpoint'
import type { QuestCaptureValues } from '../platform/questCaptureRecovery'
import { useNavigationWork } from '../platform/navigationContext'
import { useCollectionFormCheckpoint } from '../platform/useCollectionFormCheckpoint'
import { collectionRenameRecord, newCollectionFormIdentity, type CollectionFormRecord } from '../platform/collectionFormRecovery'

type FilterScope = Extract<QuestScope, 'all' | 'active' | 'completed' | 'planned' | 'overdue'>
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
  { id: 'overdue', label: 'Overdue', description: 'Unfinished tasks due before today' },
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
type CaptureSubmission = {
  vaultId: string; title: string; collectionId: string | null; options: CreateQuestOptions
  reminderAt: string | null; reminderAttempt: object; questId: string | null; guard: () => void
  acknowledged: boolean
}
type CollectionSubmission = { vaultId: string; id?: string; name: string; attempt: object; guard: () => void; form?: CollectionFormRecord }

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

function dateInputToIso(value: string): string {
  return new Date(`${value}T00:00:00`).toISOString()
}

function reminderTomorrowMorningIso(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0).toISOString()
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
  const day = questDueDay(dueDate), today = todayDateInput()
  if (!day) return { label: 'Due date unavailable', tone: 'muted', sortValue: Number.MAX_SAFE_INTEGER - 1 }
  if (day < today) return { label: 'Overdue', tone: 'danger', sortValue: -1 }
  if (day === today) return { label: 'Today', tone: 'warning', sortValue: 0 }
  if (day === addCalendarDays(today, 1)) return { label: 'Tomorrow', tone: 'muted', sortValue: 1 }
  const target = new Date(`${day}T12:00:00`)

  return {
    label: target.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
    tone: 'muted',
    sortValue: target.getTime(),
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

export default function QuestsView({ initialScope = 'myday' }: { initialScope?: QuestEntryScope } = {}) {
  const accountId = useAuthStore(state => state.user?.id ?? null)
  const vaultId = useWorkspaceStore(state => state.activeVaultId)
  return <QuestWorkspaceView key={questViewKey(accountId, vaultId, initialScope)} accountId={accountId} initialScope={initialScope} />
}

function QuestWorkspaceView({ accountId, initialScope }: { accountId: string | null; initialScope: QuestEntryScope }) {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const [initialView] = useState(() => useQuestViewStore.getState().views[questViewKey(accountId, activeVaultId, initialScope)] ?? initialQuestView(initialScope))
  const scrollTop = useRef(initialView.scrollTop)
  const scrollRestored = useRef(initialView.scrollTop === 0)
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

  const loadQuestWorkspace = useQuestStore((state) => state.loadQuestWorkspace)
  const workspaceLoad = useQuestStore(state => activeVaultId ? state.workspaceLoads[activeVaultId] : undefined)
  const loadQuestTrash = useQuestStore((state) => state.loadQuestTrash)
  const loadQuests = useQuestStore((state) => state.loadQuests)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const navigation = useNavigationWork()
  const detailOrigin = useRef<{ questId: string; element: HTMLElement | null } | null>(null)
  const detailRequest = useRef(0)
  const changeDetail = useCallback((questId: string, origin?: HTMLElement) => {
    if (useQuestStore.getState().activeQuestId === questId || navigation?.blocked) return
    const guard = workspaceSessionGuard()
    const request = ++detailRequest.current
    void (async () => {
      if (navigation && !await navigation.requestLeave(origin)) return
      try {
        guard()
        if (detailRequest.current !== request) return
        detailOrigin.current = { questId, element: origin ?? null }
        setActiveQuestId(questId)
      } catch { /* The former account cannot change selection. */ }
    })()
  }, [navigation, setActiveQuestId])
  const restoreDetailFocus = useCallback((questId: string) => {
    const guard = workspaceSessionGuard()
    const origin = detailOrigin.current?.questId === questId ? detailOrigin.current.element : null
    requestAnimationFrame(() => {
      try { guard() } catch { return }
      if (useQuestStore.getState().activeQuestId !== null) return
      const fallback = shellRef.current?.querySelector<HTMLElement>(`[data-quest-open="${CSS.escape(questId)}"]`)
        ?? shellRef.current?.querySelector<HTMLElement>('input[aria-label="Search quests"]')
      const target = origin?.isConnected ? origin : fallback
      if (target && !target.closest('[inert]')) target.focus({ preventScroll: true })
    })
  }, [])
  const createCollection = useQuestStore((state) => state.createCollection)
  const renameCollection = useQuestStore((state) => state.renameCollection)
  const deleteCollection = useQuestStore((state) => state.deleteCollection)
  const restoreCollection = useQuestStore((state) => state.restoreCollection)
  const [collectionRestore, setCollectionRestore] = useState<{ vaultId: string; id: string; trigger: HTMLElement } | null>(null)
  const createQuest = useQuestStore((state) => state.createQuest)
  const updateQuest = useQuestStore((state) => state.updateQuest)
  const completeQuest = useQuestStore((state) => state.completeQuest)
  const deleteQuest = useQuestStore((state) => state.deleteQuest)
  const setQuestMyDay = useQuestStore((state) => state.setQuestMyDay)
  const addReminder = useQuestStore((state) => state.addReminder)
  const restoreQuest = useQuestStore((state) => state.restoreQuest)
  const toggleQuestStar = useQuestStore((state) => state.toggleQuestStar)
  const reorderQuest = useQuestStore((state) => state.reorderQuest)
  const savingQuestIds = useQuestStore((state) => state.savingQuestIds)
  const requestQuestAiProposals = useQuestStore((state) => state.requestQuestAiProposals)
  const acceptQuestAiProposal = useQuestStore((state) => state.acceptQuestAiProposal)
  const { toast } = useToast()
  const shellRef = useRef<HTMLDivElement | null>(null)
  const [listScrollElement, setListScrollElement] = useState<HTMLElement | null>(null)

  const [activeScope, setActiveScope] = useState<QuestScope>(initialView.activeScope)
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null)
  const [searchQuery, setSearchQuery] = useState(initialView.searchQuery)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [selectedCategory, setSelectedCategory] = useState<string | null>(initialView.selectedCategory)
  const [sortMode, setSortMode] = useState<QuestSortMode>(initialView.sortMode)
  const [selectedQuestIds, setSelectedQuestIds] = useState<string[]>(initialView.selectedQuestIds)
  const [bulkCollectionId, setBulkCollectionId] = useState(initialView.bulkCollectionId)
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(initialView.selectedCollectionId)
  const [draftTitle, setDraftTitle] = useState('')
  const [parseTitle, setParseTitle] = useState('')
  const [disabledSmartSuggestionIds, setDisabledSmartSuggestionIds] = useState<string[]>([])
  const [manualDueDate, setManualDueDate] = useState<ManualDateOverride | null>(null)
  const [manualReminderAt, setManualReminderAt] = useState<ManualDateOverride | null>(null)
  const [newCollectionName, setNewCollectionName] = useState('')
  const [newCollectionIdentity, setNewCollectionIdentity] = useState(newCollectionFormIdentity)
  const collectionRankAllocated = useRef(false)
  const [renameBaseline, setRenameBaseline] = useState<QuestCollection | null>(null)
  const [collectionComposing, setCollectionComposing] = useState(false)
  const [editingCollectionId, setEditingCollectionId] = useState<string | null>(null)
  const [editingCollectionName, setEditingCollectionName] = useState('')
  const [collectionSaveError, setCollectionSaveError] = useState<string | null>(null)
  const [collectionSaveStatus, setCollectionSaveStatus] = useState<string | null>(null)
  const [collectionSaving, setCollectionSaving] = useState(false)
  const collectionSaveLock = useRef(false)
  const collectionCreation = useRef<CollectionSubmission | null>(null)
  const collectionRename = useRef<CollectionSubmission | null>(null)
  const collectionRestores = useRef(new Map<string, CollectionSubmission>())
  const questRestores = useRef(new Map<string, CollectionSubmission>())
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteRequest>(null)
  const [questDeleteRequest, setQuestDeleteRequest] = useState<QuestDeleteRequest>(null)
  const [isDeletingCollectionEntity, setIsDeletingCollectionEntity] = useState(false)
  const [collectionDeleteError, setCollectionDeleteError] = useState<string | null>(null)
  const [collectionDeleteAcknowledged, setCollectionDeleteAcknowledged] = useState(false)
  const collectionDeleteBusy = useRef(false)
  const [isDeletingQuestEntity, setIsDeletingQuestEntity] = useState(false)
  const [myDayAiSummary, setMyDayAiSummary] = useState<string | null>(null)
  const planningLock = useRef(false)
  const acceptingAiActions = useRef(new Set<QuestAiProposalAction>())
  const [applyingAiActions, setApplyingAiActions] = useState<QuestAiProposalAction[]>([])
  const [myDayAiActions, setMyDayAiActions] = useState<QuestAiProposalAction[]>([])
  const [isPlanningMyDay, setIsPlanningMyDay] = useState(false)
  const [myDayAiError, setMyDayAiError] = useState<string | null>(null)
  const [isCreatingQuest, setIsCreatingQuest] = useState(false)
  const [captureRetry, setCaptureRetry] = useState<'task' | 'reminder' | 'finish' | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const captureSubmission = useRef<CaptureSubmission | null>(null)
  const captureLock = useRef(false)
  const captureComposing = useRef(false)
  const [captureIsComposing, setCaptureIsComposing] = useState(false)
  const captureAlive = useRef(true)
  useEffect(() => { captureAlive.current = true; return () => { captureAlive.current = false } }, [])
  const [questMutationError, setQuestMutationError] = useState<string | null>(null)
  const [isBulkBusy, setIsBulkBusy] = useState(false)
  const bulkLock = useRef(false)
  const deleteLock = useRef(false)
  const [questDeleteError, setQuestDeleteError] = useState<string | null>(null)
  const questsLoaded = workspaceLoad?.status === 'ready'

  const rememberView = useCallback(() => {
    useQuestViewStore.getState().remember(accountId, activeVaultId, initialScope, {
      activeScope, searchQuery, selectedCategory, sortMode, selectedQuestIds, bulkCollectionId,
      selectedCollectionId, scrollTop: scrollTop.current,
    })
  }, [accountId, activeVaultId, initialScope, activeScope, searchQuery, selectedCategory, sortMode,
    selectedQuestIds, bulkCollectionId, selectedCollectionId])
  useEffect(rememberView, [rememberView])

  useEffect(() => {
    if (activeVaultId && !isLocalVaultActive) void loadQuestWorkspace(activeVaultId)
  }, [activeVaultId, isLocalVaultActive, loadQuestWorkspace])

  useEffect(() => {
    if (lastXpEvent > 0) {
      toast('Quest completed', 'success')
    }
  }, [lastXpEvent, toast])

  useEffect(() => {
    const closeFloatingUi = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-quest-floating="true"]')) {
        return
      }
      setContextMenu(null)
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null)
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
  const civilDay = todayDateInput(), civilTimeZone = systemTimeZone()
  const { myDayIds: myDayMembership, overdueIds } = useMemo(
    () => projectQuestDay(vaultQuests, activeVaultId, civilDay, civilTimeZone),
    [vaultQuests, activeVaultId, civilDay, civilTimeZone],
  )

  const visibleQuests = useMemo(() => {
    const filtered = vaultQuests.filter((quest) => {
      if (activeScope === 'myday') return myDayMembership.has(quest.id) && quest.status !== 'done'
      if (activeScope === 'all') return true
      if (activeScope === 'active') return quest.status !== 'done'
      if (activeScope === 'completed') return quest.status === 'done'
      if (activeScope === 'planned') return Boolean(quest.due_date) && quest.status !== 'done'
      if (activeScope === 'overdue') return overdueIds.has(quest.id)
      if (activeScope === 'collection') return quest.collection_id === selectedCollectionId
      return false
    })
    return filtered
      .filter((quest) => (selectedCategory ? quest.category === selectedCategory : true))
      .filter((quest) => matchesQuestSearch(quest, vaultCollections, normalizedSearchQuery))
      .slice()
      .sort(sortQuestsForMode(sortMode))
  }, [activeScope, myDayMembership, overdueIds, normalizedSearchQuery, selectedCategory, selectedCollectionId, sortMode, vaultCollections, vaultQuests])

  useLayoutEffect(() => {
    if (!questsLoaded || !listScrollElement || scrollRestored.current || !visibleQuests.length) return
    listScrollElement.scrollTop = scrollTop.current
    scrollRestored.current = true
  }, [questsLoaded, listScrollElement, visibleQuests.length])

  useEffect(() => {
    if (questsLoaded && activeScope === 'collection' && selectedCollectionId && !selectedCollection) {
      setSelectedCollectionId(null)
      setQuestMutationError('The selected collection is no longer available. Showing Tasks.')
    }
  }, [questsLoaded, activeScope, selectedCollectionId, selectedCollection])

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
        .filter((quest) => quest.status !== 'done' && !myDayMembership.has(quest.id))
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
    [myDayMembership, normalizedSearchQuery, vaultCollections, vaultQuests],
  )

  const stats = useMemo(
    () => ({
      myday: vaultQuests.filter((quest) => myDayMembership.has(quest.id) && quest.status !== 'done').length,
      active: vaultQuests.filter((quest) => quest.status !== 'done').length,
      completed: vaultQuests.filter((quest) => quest.status === 'done').length,
      planned: vaultQuests.filter((quest) => quest.due_date && quest.status !== 'done').length,
      overdue: overdueIds.size,
      all: vaultQuests.length,
      trash: deletedQuests.length + deletedCollections.length,
    }),
    [deletedCollections.length, deletedQuests.length, myDayMembership, overdueIds, vaultQuests],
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

  const smartCapture = useMemo(() => parseQuestSmartCapture(parseTitle), [parseTitle])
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

  const captureValues = useMemo<QuestCaptureValues>(() => {
    const form: QuestCaptureValues = {
      rawTitle: draftTitle, title: (smartCapture.cleanTitle || draftTitle).trim(),
      collectionId: activeScope === 'collection' ? selectedCollectionId : null,
      category: selectedCategory, priority: 'none', rrule: null,
      dueDate: activeScope === 'planned' ? dateInputToIso(todayDateInput()) : null,
      reminderAt: null, myDayDate: activeScope === 'myday' ? todayDateInput() : null,
    }
    for (const suggestion of activeSmartSuggestions) {
      if (suggestion.type === 'due_date') form.dueDate = suggestion.payload.dueDate
      if (suggestion.type === 'priority') form.priority = suggestion.payload.priority
      if (suggestion.type === 'category') form.category = suggestion.payload.category
      if (suggestion.type === 'rrule') form.rrule = suggestion.payload.rrule
      if (suggestion.type === 'my_day') form.myDayDate = suggestion.payload.myDayDate
      if (suggestion.type === 'reminder') form.reminderAt = suggestion.payload.remindAt
    }
    if (manualDueDate) form.dueDate = manualDueDate.value
    if (manualReminderAt) form.reminderAt = manualReminderAt.value
    return form
  }, [draftTitle, smartCapture.cleanTitle, activeScope, selectedCollectionId, selectedCategory, activeSmartSuggestions, manualDueDate, manualReminderAt])
  const leaveCapture = useCallback(() => {
    captureSubmission.current = null; captureLock.current = false
    setIsCreatingQuest(false); setCaptureRetry(null); setCaptureError(null)
    setDraftTitle(''); setParseTitle(''); setDisabledSmartSuggestionIds([]); setManualDueDate(null); setManualReminderAt(null)
  }, [])
  const captureCheckpoint = useQuestCaptureCheckpoint(activeVaultId, captureValues, captureIsComposing,
    isCreatingQuest || Boolean(captureRetry), Boolean(draftTitle || manualDueDate?.value || manualReminderAt?.value), leaveCapture)
  const leaveCollectionCreate = useCallback(() => {
    collectionCreation.current = null; collectionRankAllocated.current = false
    setNewCollectionName(''); setNewCollectionIdentity(newCollectionFormIdentity())
  }, [])
  const leaveCollectionRename = useCallback(() => {
    collectionRename.current = null; setEditingCollectionId(null); setEditingCollectionName(''); setRenameBaseline(null)
  }, [])
  const collectionCreateForm = useMemo(() => ({ name: newCollectionName, identity: newCollectionIdentity, baseline: null }), [newCollectionName, newCollectionIdentity])
  const collectionRenameForm = useMemo(() => renameBaseline ? { ...collectionRenameRecord(renameBaseline), name: editingCollectionName } : null, [renameBaseline, editingCollectionName])
  const collectionCreateCheckpoint = useCollectionFormCheckpoint(activeVaultId, collectionCreateForm, collectionComposing,
    collectionSaving || Boolean(collectionCreation.current), Boolean(newCollectionName), leaveCollectionCreate)
  const collectionRenameCheckpoint = useCollectionFormCheckpoint(activeVaultId, collectionRenameForm, collectionComposing,
    collectionSaving || Boolean(collectionRename.current), Boolean(renameBaseline && (editingCollectionName !== renameBaseline.name || collectionRename.current)), leaveCollectionRename)

  const submitQuest = useCallback(async () => {
    if (!activeVaultId || captureLock.current || captureComposing.current || captureCheckpoint.paused) return
    let submitted = captureSubmission.current
    if (submitted && submitted.vaultId !== activeVaultId) {
      setCaptureError('Open the original vault to retry this task. Its collection and schedule have not changed.')
      return
    }
    const title = captureValues.title
    if (!submitted && !title) {
      setCaptureError('Enter a task title before creating it.')
      return
    }

    if (!submitted) {
      const { collectionId, priority, dueDate, category, rrule, myDayDate, reminderAt } = captureValues
      submitted = {
        vaultId: activeVaultId, title, collectionId, questId: null, reminderAttempt: {}, acknowledged: false,
        reminderAt,
        options: { priority, dueDate, category, rrule, myDayDate, attempt: {}, openAfterCreate: false, addToMyDay: Boolean(myDayDate) },
        guard: workspaceSessionGuard(),
      }
      captureSubmission.current = submitted
    }
    const current = () => {
      submitted.guard()
      return captureAlive.current && captureSubmission.current === submitted
    }
    captureLock.current = true
    setIsCreatingQuest(true)
    setCaptureError(null)
    try {
      if (!current()) return
      if (!submitted.questId) {
        if (!submitted.options.captureIdentity && captureCheckpoint.available) {
          const identity = await captureCheckpoint.beforeSubmit()
          if (!current()) return
          if (identity) { submitted.options.captureIdentity = identity; submitted.options.captureReminderAt = submitted.reminderAt }
        }
        submitted.questId = await createQuest(submitted.vaultId, submitted.title, 'todo', submitted.collectionId, null, submitted.options)
      }
      if (!current()) return
      if (submitted.reminderAt && !submitted.options.captureIdentity && !submitted.acknowledged) await addReminder(submitted.questId, submitted.reminderAt, submitted.reminderAttempt)
      if (!current()) return
      submitted.acknowledged = true
      setCaptureRetry('finish')
      await captureCheckpoint.acknowledge()
      if (!current()) return

      setIsCreatingQuest(false); captureLock.current = false
      captureSubmission.current = null
      captureCheckpoint.reset()
      setCaptureRetry(null)
      setDraftTitle('')
      setParseTitle('')
      setDisabledSmartSuggestionIds([])
      setManualDueDate(null)
      setManualReminderAt(null)
    } catch (error) {
      try { if (!current()) return } catch { return }
      const savedCapture = submitted.acknowledged
      setCaptureRetry(savedCapture ? 'finish' : submitted.questId ? 'reminder' : 'task')
      const message = error instanceof Error ? error.message : 'Save was not acknowledged.'
      setCaptureError(savedCapture ? `Task saved. ${message} Finish capture retries device-local cleanup only.` : submitted.questId
        ? `Task saved; its reminder was not acknowledged. ${message} Retry reminder without creating another task.`
        : `${message} Retry the original task unchanged, or review Recovery drafts. The save may have completed.`)
    } finally {
      if (captureSubmission.current === submitted) {
        try { submitted.guard(); if (captureAlive.current) setIsCreatingQuest(false) } catch { /* Retired sessions cannot publish form state. */ }
        captureLock.current = false
      }
    }
  }, [activeVaultId, addReminder, createQuest, captureValues, captureCheckpoint])

  useEffect(() => {
    if (activeQuestId && !vaultQuests.some((quest) => quest.id === activeQuestId)) {
      setActiveQuestId(null)
    }
  }, [activeQuestId, setActiveQuestId, vaultQuests])

  useEffect(() => {
    if (!questsLoaded || isBulkBusy || isDeletingQuestEntity) return
    const visibleIds = new Set(visibleQuests.map((quest) => quest.id))
    setSelectedQuestIds((ids) => ids.filter((id) => visibleIds.has(id)))
  }, [questsLoaded, visibleQuests, isBulkBusy, isDeletingQuestEntity])

  const openContextMenu = (
    event: MouseEvent,
    menu: ContextMenuPayload,
  ) => {
    event.preventDefault()
    event.stopPropagation()
    const menuHeight = Math.min(menu.type === 'quest' ? 620 : 220, window.innerHeight - 16)
    setContextMenu({
      ...menu,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 300)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8)),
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
    if (bulkLock.current || deleteLock.current) return
    setSelectedQuestIds((ids) =>
      selected ? Array.from(new Set([...ids, questId])) : ids.filter((id) => id !== questId),
    )
  }

  const runBulkAction = async (action: 'complete' | 'star' | 'myday' | 'delete' | 'move') => {
    const targets = selectedQuests
    if (bulkLock.current || targets.length === 0 || action === 'move' && !bulkCollectionId) return
    bulkLock.current = true
    setIsBulkBusy(true)
    setQuestMutationError(null)
    const vaultId = activeVaultId
    try {
      const results = await Promise.allSettled(targets.map(async quest => {
        if (action === 'complete') {
          if (quest.status !== 'done') await completeQuest(quest.id)
        } else if (action === 'star') {
          if (!quest.is_starred) await toggleQuestStar(quest.id)
        } else if (action === 'myday') await setQuestMyDay(quest.id, true)
        else if (action === 'delete') await deleteQuest(quest.id)
        else await updateQuest({ ...quest, collection_id: bulkCollectionId === '__tasks' ? null : bulkCollectionId })
      }))
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) return
      const failedIds = targets.filter((_, index) => results[index].status === 'rejected').map(quest => quest.id)
      setSelectedQuestIds(failedIds)
      if (!failedIds.length && action === 'move') setBulkCollectionId('')
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') {
        const detail = failure.reason instanceof Error ? failure.reason.message : 'Retry the remaining tasks.'
        setQuestMutationError(`${targets.length - failedIds.length} of ${targets.length} tasks saved; ${failedIds.length} need attention. ${detail}`)
      }
    } finally {
      bulkLock.current = false
      setIsBulkBusy(false)
    }
  }

  const performQuestAction = (action: () => Promise<unknown>) => {
      const vaultId = activeVaultId
      const guard = workspaceSessionGuard()
      setQuestMutationError(null)
      void action().catch(error => {
        try { guard() } catch { return }
        if (useWorkspaceStore.getState().activeVaultId === vaultId) {
          setQuestMutationError(error instanceof Error ? error.message : 'The task could not be saved. Retry this action.')
        }
      })
  }

  const taskActions = (quest: Quest): ContextMenuItem[] => {
    const perform = performQuestAction
    return [
      { label: 'Open details', onClick: () => changeDetail(quest.id) },
      { label: quest.status === 'done' ? 'Mark as active' : 'Mark complete', onClick: () => perform(() => completeOrReopenQuest(quest)) },
      { label: myDayIds.includes(quest.id) ? 'Remove from My Day' : 'Add to My Day', onClick: () => perform(() => setQuestMyDay(quest.id, !myDayIds.includes(quest.id))) },
      { label: quest.is_starred ? 'Remove Important' : 'Mark Important', onClick: () => perform(() => toggleQuestStar(quest.id)) },
      { label: 'Due today', onClick: () => perform(() => updateQuestDueDate(quest, todayDateInput())) },
      { label: 'Due tomorrow', onClick: () => perform(() => updateQuestDueDate(quest, tomorrowDateInput())) },
      { label: 'Clear due date', onClick: () => perform(() => updateQuestDueDate(quest, null)) },
      { label: 'Remind tomorrow 9:00 AM', onClick: () => perform(() => addReminder(quest.id, reminderTomorrowMorningIso())) },
      { label: `Move to ${DEFAULT_COLLECTION_LABEL}`, onClick: () => perform(() => updateQuest({ ...quest, collection_id: null })) },
      ...vaultCollections.map(collection => ({ label: `Move to ${collection.name}`, onClick: () => perform(() => updateQuest({ ...quest, collection_id: collection.id })) })),
      { label: 'Duplicate task', onClick: () => perform(() => duplicateQuest(quest)) },
      { label: 'Delete task', danger: true, onClick: () => setQuestDeleteRequest({ questIds: [quest.id], title: quest.title }) },
    ]
  }

  const confirmQuestEntityDelete = async () => {
    if (!questDeleteRequest || deleteLock.current) return
    const request = questDeleteRequest
    const vaultId = activeVaultId
    const guard = workspaceSessionGuard()
    deleteLock.current = true
    setIsDeletingQuestEntity(true)
    setQuestDeleteError(null)
    try {
      if (activeQuestId && request.questIds.includes(activeQuestId)) await navigation?.keep()
      guard()
      const results = await Promise.allSettled(request.questIds.map((questId) => deleteQuest(questId)))
      guard()
      if (useWorkspaceStore.getState().activeVaultId !== vaultId) return
      const failedIds = request.questIds.filter((_, index) => results[index].status === 'rejected')
      setSelectedQuestIds((ids) => ids.filter((id) => !request.questIds.includes(id) || failedIds.includes(id)))
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') {
        const detail = failure.reason instanceof Error ? failure.reason.message : 'Retry when the connection is available.'
        setQuestDeleteError(`${failedIds.length} task${failedIds.length === 1 ? '' : 's'} could not be deleted. ${detail}`)
      } else setQuestDeleteRequest(null)
    } catch (failure) {
      try { guard() } catch { return }
      setQuestDeleteError(failure instanceof Error ? failure.message : 'Could not keep the open task draft. Keep this tab open and retry.')
    } finally {
      deleteLock.current = false
      setIsDeletingQuestEntity(false)
    }
  }

  const planMyDayWithAi = async () => {
    if (!activeVaultId || planningLock.current) return
    const guard = workspaceSessionGuard()
    const current = () => { try { guard(); return useWorkspaceStore.getState().activeVaultId === activeVaultId } catch { return false } }
    planningLock.current = true
    setIsPlanningMyDay(true)
    setMyDayAiError(null)
    setMyDayAiSummary(null)
    setMyDayAiActions([])
    try {
      const response = await requestQuestAiProposals({ intent: 'plan_my_day', vaultId: activeVaultId })
      if (!current()) return
      setMyDayAiSummary(`${questProposalSource(response)}: ${response.summary}`)
      setMyDayAiActions(response.actions)
    } catch (error) {
      if (current()) setMyDayAiError(error instanceof Error ? error.message : 'Could not plan My Day.')
    } finally {
      planningLock.current = false
      if (current()) setIsPlanningMyDay(false)
    }
  }

  const acceptMyDayAiAction = async (action: QuestAiProposalAction) => {
    if (acceptingAiActions.current.has(action)) return
    const guard = workspaceSessionGuard()
    acceptingAiActions.current.add(action)
    setApplyingAiActions(current => [...current, action])
    setMyDayAiError(null)
    try {
      await acceptQuestAiProposal(action)
      guard()
      setMyDayAiActions((actions) => actions.filter((candidate) => candidate !== action))
    } catch (error) {
      try { guard() } catch { return }
      setMyDayAiError(error instanceof Error ? error.message : 'Could not apply proposal.')
    } finally {
      acceptingAiActions.current.delete(action)
      setApplyingAiActions(current => current.filter(candidate => candidate !== action))
    }
  }

  const completeOrReopenQuest = async (quest: Quest) => {
    if (quest.status === 'done') {
      if (!isDesktop()) { useQuestStore.getState().setUndoQuestId(quest.id); return }
      await updateQuest({ ...quest, status: 'todo', completed_at: null })
      return
    }
    await completeQuest(quest.id)
  }

  const selectScope = (scope: QuestScope) => {
    if (navigation?.blocked) return
    const guard = workspaceSessionGuard()
    void (async () => {
      if (navigation && !await navigation.requestLeave()) return
      try {
        guard(); setActiveQuestId(null); setActiveScope(scope); setContextMenu(null)
        setSearchQuery(''); setSelectedCategory(null)
        if (scope !== 'collection') setSelectedCollectionId(null)
      } catch { /* The former account cannot change views. */ }
    })()
  }

  const saveManagedQuestAction = async (submission: CollectionSubmission, operation: () => Promise<unknown>, success: () => void, message: string, pendingMessage = 'Saving changes...') => {
    if (collectionSaveLock.current) return
    if (submission.vaultId !== activeVaultId) {
      setCollectionSaveError('Open the original vault to retry this change. Any submitted recovery draft is kept separately.')
      return
    }
    collectionSaveLock.current = true
    setCollectionSaving(true); setCollectionSaveError(null); setCollectionSaveStatus(pendingMessage)
    try {
      submission.guard()
      await operation()
      submission.guard()
      if (!captureAlive.current || useWorkspaceStore.getState().activeVaultId !== submission.vaultId) return
      success(); setCollectionSaveStatus(message)
    } catch (error) {
      try { submission.guard() } catch { return }
      if (!captureAlive.current || useWorkspaceStore.getState().activeVaultId !== submission.vaultId) return
      setCollectionSaveStatus(null)
      setCollectionSaveError(error instanceof Error ? error.message : 'The change was not acknowledged. Retry unchanged or review its recovery draft.')
    } finally {
      collectionSaveLock.current = false
      try { submission.guard(); if (captureAlive.current) setCollectionSaving(false) } catch { /* Retired session cannot publish feedback. */ }
    }
  }

  const submitCollection = async () => {
    if (!activeVaultId || collectionSaveLock.current || collectionComposing || collectionCreateCheckpoint.paused) return
    if (!newCollectionName.trim()) { setCollectionSaveError('Enter a collection name.'); return }
    const submission = collectionCreation.current ?? { vaultId: activeVaultId, name: newCollectionName.trim(), attempt: {}, guard: workspaceSessionGuard(), form: collectionCreateForm }
    collectionCreation.current = submission
    let savedId = ''
    await saveManagedQuestAction(submission, async () => {
      await collectionCreateCheckpoint.beforeSubmit()
      savedId = await createCollection(submission.vaultId, submission.name, submission.attempt, submission.form?.identity)
      await collectionCreateCheckpoint.acknowledge()
    }, () => {
      setSelectedCollectionId(savedId); collectionCreateCheckpoint.reset(); leaveCollectionCreate()
    }, 'Collection created.')
  }

  const submitCollectionRename = async () => {
    if (!activeVaultId || !editingCollectionId || collectionSaveLock.current || collectionComposing || collectionRenameCheckpoint.paused) return
    if (!editingCollectionName.trim()) { setCollectionSaveError('Enter a collection name.'); return }
    const submission = collectionRename.current ?? { vaultId: activeVaultId, id: editingCollectionId, name: editingCollectionName.trim(), attempt: {}, guard: workspaceSessionGuard(), form: collectionRenameForm ?? undefined }
    collectionRename.current = submission
    await saveManagedQuestAction(submission, async () => {
      await collectionRenameCheckpoint.beforeSubmit()
      await renameCollection(submission.id!, submission.name, submission.attempt, submission.form?.baseline ?? undefined)
      await collectionRenameCheckpoint.acknowledge()
    }, () => {
      collectionRenameCheckpoint.reset(); leaveCollectionRename()
    }, 'Collection renamed.')
  }

  const restoreCollectionFromTrash = async (id: string, trigger: HTMLElement) => {
    if (!activeVaultId || collectionSaveLock.current) return
    if (!isDesktop()) { setCollectionRestore({ vaultId: activeVaultId, id, trigger }); return }
    const submission = collectionRestores.current.get(id) ?? { vaultId: activeVaultId, id, name: '', attempt: {}, guard: workspaceSessionGuard() }
    collectionRestores.current.set(id, submission)
    await saveManagedQuestAction(submission, () => restoreCollection(id, submission.attempt), () => collectionRestores.current.delete(id), 'Collection restored. Tasks remain in Tasks.', 'Restoring collection...')
  }

  const restoreQuestFromTrash = async (id: string) => {
    if (!activeVaultId || collectionSaveLock.current) return
    const submission = questRestores.current.get(id) ?? { vaultId: activeVaultId, id, name: '', attempt: {}, guard: workspaceSessionGuard() }
    questRestores.current.set(id, submission)
    await saveManagedQuestAction(submission, () => restoreQuest(id, submission.attempt), () => questRestores.current.delete(id), 'Task restored.', 'Restoring task...')
  }

  const beginCollectionRename = (collection: QuestCollection) => {
    if (collectionSaveLock.current) return
    if (collectionRename.current && collectionRename.current.id !== collection.id) {
      setCollectionSaveError('Retry or cancel the open rename before editing another collection.'); return
    }
    if (editingCollectionId === collection.id) return
    void (async () => {
      const guard = workspaceSessionGuard()
      if (navigation && !await navigation.requestLeave()) return
      try {
        guard(); setEditingCollectionId(collection.id); setRenameBaseline(structuredClone(collection)); setEditingCollectionName(collection.name)
        setActiveQuestId(null); setActiveScope('manage_collections'); setContextMenu(null)
      } catch { /* Retired account cannot reopen a collection form. */ }
    })()
  }

  const confirmCollectionEntityDelete = async () => {
    if (!confirmDelete || collectionDeleteBusy.current) return
    collectionDeleteBusy.current = true
    const guard = workspaceSessionGuard()
    setIsDeletingCollectionEntity(true)
    setCollectionDeleteError(null)
    try {
      await deleteCollection(confirmDelete.id, confirmDelete)
      guard()
      if (!useQuestStore.getState().collections.some(item => item.id === confirmDelete.id && !item.is_deleted)) {
        setSelectedCollectionId(current => current === confirmDelete.id ? null : current)
      }
      setConfirmDelete(null)
      setCollectionDeleteAcknowledged(false)
    } catch (error) {
      try { guard() } catch { return }
      setCollectionDeleteAcknowledged(error instanceof CollectionRefreshRequiredError)
      setCollectionDeleteError(error instanceof Error ? error.message : 'Collection could not be deleted. Retry or cancel.')
    } finally {
      collectionDeleteBusy.current = false
      try { guard(); setIsDeletingCollectionEntity(false) } catch { /* Retired workspace cannot publish feedback. */ }
    }
  }

  const confirmDeleteTitle =
    confirmDelete?.type === 'collection'
      ? `Delete collection "${[...vaultCollections, ...deletedCollections].find((collection) => collection.id === confirmDelete.id)?.name ?? 'Collection'}"?`
      : ''

  const confirmDeleteBody =
    confirmDelete?.type === 'collection'
      ? collectionDeleteAcknowledged
        ? 'This collection is deleted. Refresh its saved task and Trash state without deleting again.'
        : `Quests in this collection will move to ${DEFAULT_COLLECTION_LABEL}.`
      : ''

  if (isLocalVaultActive) return <AirGapBlocker feature="Quests" />

  return (
    <div ref={shellRef} className="quest-workspace-shell flex h-full min-h-0 flex-col text-[var(--text-primary)]">
      {activeVaultId && <NativeCompletionRecovery key={activeVaultId} vaultId={activeVaultId} onSaved={async () => {
        await loadQuests(activeVaultId)
        await loadQuestTrash(activeVaultId)
        const current = useQuestStore.getState()
        if (current.activeQuestId && current.quests.some(quest => quest.id === current.activeQuestId)) await current.loadQuestDetails(current.activeQuestId)
        else current.setActiveQuestId(null)
      }} />}
      <header className="quest-header shrink-0">
        <div className="flex flex-wrap items-end justify-between gap-4 px-6 py-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Quests</p>
            <h1 className="mt-1 text-2xl font-bold text-[var(--text-primary)]">{activeTitle}</h1>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">{friendlyToday()} · {civilTimeZone}</p>
            {activeScope === 'myday' && <p className="mt-1 text-sm text-[var(--text-secondary)]">Due today and your daily pins. Pinning never moves a deadline.</p>}
          </div>
          {activeScope !== 'habits' && workspaceLoad?.hasLoaded && <div className="quest-header-summary" aria-label="Quest summary">
            <span><strong>{stats.myday}</strong> today</span>
            <span><strong>{stats.active}</strong> active</span>
            <span><strong>{stats.trash}</strong> in trash</span>
          </div>}
        </div>

        <nav className="quest-navigation relative flex flex-wrap items-center gap-2 px-6 pb-4" aria-label="Quest navigation">
          <TopNavButton active={activeScope === 'myday'} onClick={() => selectScope('myday')}>
            <ListIcon size={16} /> My Day {workspaceLoad?.hasLoaded && <CountBadge value={stats.myday} active={activeScope === 'myday'} />}
          </TopNavButton>

          <DropdownMenu.Root onOpenChange={(open) => open && setContextMenu(null)}>
            <DropdownMenu.Trigger asChild>
              <TopNavButton id="quest-filters-trigger" active={FILTERS.some((filter) => filter.id === activeScope)}>
                <CheckIcon size={16} /> Filters <ChevronDownIcon size={14} />
              </TopNavButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="synapse-menu quest-nav-menu quest-filters-menu" sideOffset={6} align="start" collisionPadding={12} aria-labelledby="quest-filters-trigger">
                {FILTERS.map((filter) => (
                  <DropdownMenu.Item
                    key={filter.id}
                    className="synapse-menu-item quest-nav-menu-item"
                    data-active={activeScope === filter.id || undefined}
                    onSelect={() => selectScope(filter.id)}
                  >
                    <span className="quest-nav-menu-copy">
                      <strong>{filter.label}</strong>
                      <small>{filter.description}</small>
                    </span>
                    {workspaceLoad?.hasLoaded && <CountBadge value={stats[filter.id]} active={activeScope === filter.id} />}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          <DropdownMenu.Root onOpenChange={(open) => open && setContextMenu(null)}>
            <DropdownMenu.Trigger asChild>
              <TopNavButton id="quest-collections-trigger" active={activeScope === 'collection' || activeScope === 'trash' || activeScope === 'manage_collections'}>
                <FolderIcon size={16} /> Collections <ChevronDownIcon size={14} />
              </TopNavButton>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="synapse-menu quest-nav-menu quest-collections-menu" sideOffset={6} align="start" collisionPadding={12} aria-labelledby="quest-collections-trigger">
                <DropdownMenu.Item
                  className="synapse-menu-item"
                  data-active={activeScope === 'collection' && selectedCollectionId === null || undefined}
                  onSelect={() => {
                    setSelectedCollectionId(null)
                    setActiveScope('collection')
                    setSearchQuery('')
                  }}
                >
                  <ListIcon size={15} /> <span>{DEFAULT_COLLECTION_LABEL}</span>
                </DropdownMenu.Item>
                <DropdownMenu.Separator className="quest-menu-separator" />
                <DropdownMenu.Label className="quest-menu-label">Custom collections</DropdownMenu.Label>
                {vaultCollections.length === 0 ? (
                  <DropdownMenu.Item className="synapse-menu-item" disabled>{workspaceLoad?.status === 'ready' ? 'No custom collections' : 'Collections not verified'}</DropdownMenu.Item>
                ) : vaultCollections.map((collection) => (
                  <DropdownMenu.Item
                    key={collection.id}
                    className="synapse-menu-item"
                    data-active={activeScope === 'collection' && selectedCollectionId === collection.id || undefined}
                    onContextMenu={(event) => openContextMenu(event, { type: 'collection', collectionId: collection.id })}
                    onSelect={() => {
                      setSelectedCollectionId(collection.id)
                      setActiveScope('collection')
                      setSearchQuery('')
                    }}
                  >
                    <FolderIcon size={15} /> <span className="truncate">{collection.name}</span>
                  </DropdownMenu.Item>
                ))}
                <DropdownMenu.Separator className="quest-menu-separator" />
                <DropdownMenu.Item className="synapse-menu-item" onSelect={() => selectScope('trash')}>
                  <TrashIcon size={15} /> <span>Trash</span>{workspaceLoad?.hasLoaded && <span className="quest-menu-count">{stats.trash}</span>}
                </DropdownMenu.Item>
                <DropdownMenu.Item className="synapse-menu-item" onSelect={() => selectScope('manage_collections')}>
                  <FolderIcon size={15} /> <span>Collection management</span>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>

          <TopNavButton active={activeScope === 'habits'} onClick={() => selectScope('habits')}>
            <StarIcon size={16} /> Habits
          </TopNavButton>
        </nav>

        {activeScope !== 'habits' && activeScope !== 'trash' && activeScope !== 'manage_collections' && (
          <div className="quest-toolbar space-y-3 px-6 pb-4">
            <div className="quest-search-field">
              <SearchIcon size={16} aria-hidden />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search quests..."
                aria-label="Search quests"
              />
              {searchQuery ? (
                <button type="button" aria-label="Clear quest search" onClick={() => { setSearchQuery(''); searchInputRef.current?.focus() }}>
                  <CloseIcon size={14} />
                </button>
              ) : null}
            </div>
            <div className="quest-view-controls" role="group" aria-label="Quest filters and sorting">
              <div className="quest-category-control">
                <Select
                  ariaLabel="Category filter"
                  value={selectedCategory === null ? 'all' : `category:${selectedCategory}`}
                  onValueChange={(value) => setSelectedCategory(value === 'all' ? null : value.slice('category:'.length))}
                  options={[
                    { value: 'all', label: 'All categories' },
                    ...categoryOptions.map(category => ({ value: `category:${category}`, label: category })),
                  ]}
                />
              </div>
              <div className="quest-sort-control">
                <span>Sort</span>
                <Select<QuestSortMode>
                  ariaLabel="Sort quests"
                  value={sortMode}
                  onValueChange={setSortMode}
                  options={SORT_OPTIONS.map(option => ({ value: option.id, label: option.label }))}
                />
              </div>
            </div>
          </div>
        )}
      </header>

      {activeScope === 'habits' ? (
        <div className="quest-list-pane min-h-0 flex-1 overflow-y-auto p-6">
          <HabitsPanel />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <section ref={setListScrollElement} tabIndex={-1} aria-label="Quest list" aria-busy={Boolean(activeVaultId && (!workspaceLoad || workspaceLoad.status === 'loading'))} className="quest-list-pane min-w-0 flex-1 overflow-y-auto p-6"
            onScroll={event => { if (scrollRestored.current) { scrollTop.current = event.currentTarget.scrollTop; rememberView() } }}>
            {workspaceLoad?.status === 'error' && <div role="alert" className="mb-4 bg-[var(--bg-surface-1)] p-4 text-sm text-[var(--text-primary)] [border:var(--border-subtle)] rounded-[var(--radius-card)]">
              <p>{workspaceLoad.error}</p>
              {workspaceLoad.hasLoaded && <p className="mt-1 text-[var(--text-secondary)]">Previously loaded data may be out of date.</p>}
              <Button type="button" size="sm" className="mt-3 inline-flex min-h-[44px] items-center gap-2" onClick={() => { listScrollElement?.focus({ preventScroll: true }); if (activeVaultId) void loadQuestWorkspace(activeVaultId) }}><RotateCcw size={16} aria-hidden="true" />Retry Quest loading</Button>
            </div>}
            {activeVaultId && (!workspaceLoad || workspaceLoad.status === 'loading') && <p role="status" className="mb-3 flex items-center gap-2 text-sm text-[var(--text-secondary)]">
              <LoaderCircle size={16} aria-hidden="true" className="motion-safe:animate-spin" />{workspaceLoad?.hasLoaded ? 'Refreshing quests...' : 'Loading quests...'}
            </p>}
            {!activeVaultId && <p role="status">Choose a vault to view quests.</p>}
            {questMutationError ? <p role="alert" className="quest-inline-error">{questMutationError}</p> : null}
            {collectionSaveError && activeScope === 'trash' ? <p id="collection-save-error" role="alert" className="quest-inline-error">{collectionSaveError}</p> : null}
            {collectionSaveStatus && (activeScope === 'manage_collections' || activeScope === 'trash') ? <p role="status" className="mb-3 text-sm text-[var(--text-secondary)]">{collectionSaveStatus}</p> : null}
            {(workspaceLoad?.status === 'ready' || (workspaceLoad?.hasLoaded && (activeScope === 'trash'
              ? deletedQuests.some(quest => quest.vault_id === activeVaultId) || deletedCollections.some(collection => collection.vault_id === activeVaultId)
              : activeScope === 'manage_collections' ? vaultCollections.length > 0 : visibleQuests.length > 0))) && (activeScope === 'trash' ? (
              <TrashPanel
                verified={workspaceLoad?.status === 'ready'}
                deletedCollections={deletedCollections.filter((collection) => collection.vault_id === activeVaultId)}
                deletedQuests={deletedQuests.filter((quest) => quest.vault_id === activeVaultId)}
                collectionSaving={collectionSaving}
                onRestoreCollection={(collectionId, trigger) => void restoreCollectionFromTrash(collectionId, trigger)}
                onRestoreQuest={(questId) => void restoreQuestFromTrash(questId)}
              />
            ) : activeScope === 'manage_collections' ? (
              <CollectionManager
                collections={vaultCollections}
                selectedCollectionId={selectedCollectionId}
                newCollectionName={newCollectionName}
                editingCollectionId={editingCollectionId}
                editingCollectionName={editingCollectionName}
                saving={collectionSaving || collectionCreateCheckpoint.paused || collectionRenameCheckpoint.paused}
                error={collectionSaveError || collectionCreateCheckpoint.state.error || collectionRenameCheckpoint.state.error}
                onComposition={setCollectionComposing}
                draftStatus={collectionCreateCheckpoint.state.status === 'pending' || collectionRenameCheckpoint.state.status === 'pending' ? 'Keeping draft...' : collectionCreateCheckpoint.state.status === 'kept' || collectionRenameCheckpoint.state.status === 'kept' ? 'Draft kept on this device.' : null}
                createRetry={Boolean(collectionCreation.current)}
                renameRetry={Boolean(collectionRename.current)}
                onNewCollectionName={value => {
                  if (!collectionRankAllocated.current) {
                    collectionRankAllocated.current = true
                    const identity = newCollectionFormIdentity(vaultCollections.at(-1)?.ordering_index)
                    setNewCollectionIdentity(previous => ({ ...previous, orderingIndex: identity.orderingIndex }))
                  }
                  setNewCollectionName(value)
                }}
                onSubmitCollection={() => void submitCollection()}
                onSelectCollection={(collectionId) => {
                  void (async () => {
                    const guard = workspaceSessionGuard()
                    if (navigation && !await navigation.requestLeave()) return
                    try { guard(); setSelectedCollectionId(collectionId); setActiveScope('collection') } catch { /* Retired account. */ }
                  })()
                }}
                onStartEditCollection={beginCollectionRename}
                onEditingCollectionName={setEditingCollectionName}
                onSubmitCollectionRename={() => void submitCollectionRename()}
                onCancelCollectionRename={() => {
                  if (!collectionSaveLock.current) void collectionRenameCheckpoint.close().catch(error => setCollectionSaveError(error instanceof Error ? error.message : 'Keep this tab open. The form could not be retained.'))
                }}
                onRequestDelete={(request) => {
                  if (request) {
                    setConfirmDelete(request)
                  }
                }}
                onCollectionContextMenu={(event, collection) => openContextMenu(event, { type: 'collection', collectionId: collection.id })}
              />
            ) : (
              <>
                <form
                  className="quest-quick-capture mb-5"
                  noValidate
                  aria-busy={isCreatingQuest}
                  onKeyDown={event => { if (event.key === 'Enter' && (captureComposing.current || event.nativeEvent.isComposing)) event.preventDefault() }}
                  onSubmit={(event) => {
                    event.preventDefault()
                    void submitQuest()
                  }}
                >
                  <div className="quest-capture-fields">
                    <Tooltip content={captureRetry === 'finish' ? 'Finish capture' : captureRetry === 'reminder' ? 'Retry reminder' : captureRetry ? 'Retry task creation' : 'Add quest'}>
                    <button
                      type="submit"
                      aria-label={captureRetry === 'finish' ? 'Finish capture' : captureRetry === 'reminder' ? 'Retry reminder' : captureRetry ? 'Retry task creation' : 'Add quest'}
                      className="quest-add-button"
                      disabled={isCreatingQuest || captureCheckpoint.paused}
                      aria-busy={isCreatingQuest}
                    >
                      {isCreatingQuest ? <LoaderCircle size={16} aria-hidden="true" className="motion-safe:animate-spin" />
                        : captureRetry ? <RotateCcw size={16} aria-hidden="true" /> : <PlusIcon size={16} />}
                    </button>
                    </Tooltip>
                    <input
                      value={draftTitle}
                      onChange={(event) => {
                        setDraftTitle(event.target.value)
                        if (!captureComposing.current) setParseTitle(event.target.value)
                        setCaptureError(null)
                      }}
                      onCompositionStart={() => { captureComposing.current = true; setCaptureIsComposing(true) }}
                      onCompositionEnd={event => { captureComposing.current = false; setCaptureIsComposing(false); setDraftTitle(event.currentTarget.value); setParseTitle(event.currentTarget.value) }}
                      placeholder={activeScope === 'collection' ? `Add to ${selectedCollection?.name ?? DEFAULT_COLLECTION_LABEL}...` : 'Add a task...'}
                      aria-label="Task title"
                      aria-invalid={Boolean(captureError)}
                      aria-describedby={captureError ? 'quest-create-error' : undefined}
                      disabled={isCreatingQuest || captureCheckpoint.paused}
                      readOnly={Boolean(captureRetry)}
                      className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    <div className="quest-capture-schedule">
                    <QuestSchedulePopover kind="due" label="Due" disabled={isCreatingQuest || captureCheckpoint.paused || Boolean(captureRetry)}
                      value={manualDueDate ? manualDueDate.value : activeSmartSuggestions.find(suggestion => suggestion.type === 'due_date')?.payload.dueDate ?? null}
                      onApply={value => setManualDueDate({ value })} />
                    <QuestSchedulePopover kind="reminder" label="Remind" disabled={isCreatingQuest || captureCheckpoint.paused || Boolean(captureRetry)}
                      value={manualReminderAt ? manualReminderAt.value : activeSmartSuggestions.find(suggestion => suggestion.type === 'reminder')?.payload.remindAt ?? null}
                      onApply={value => setManualReminderAt({ value })} />
                    </div>
                  </div>
                  <SmartCaptureChips
                    disabled={isCreatingQuest || captureCheckpoint.paused || Boolean(captureRetry)}
                    cleanTitle={smartCapture.cleanTitle}
                    rawTitle={draftTitle}
                    suggestions={activeSmartSuggestions}
                    manualDueDate={manualDueDate}
                    manualReminderAt={manualReminderAt}
                    onRemoveSuggestion={(suggestionId) => setDisabledSmartSuggestionIds((ids) => [...ids, suggestionId])}
                    onRemoveManualDueDate={() => setManualDueDate(null)}
                    onRemoveManualReminder={() => setManualReminderAt(null)}
                  />
                  <span role="status" className="sr-only">{isCreatingQuest ? captureSubmission.current?.questId ? 'Saving reminder.' : 'Creating task.' : ''}</span>
                  {captureError ? <p id="quest-create-error" role="alert" className="quest-inline-error">{captureError}</p> : null}
                  {captureCheckpoint.state.status !== 'idle' && <p role={captureCheckpoint.state.status === 'error' ? 'alert' : 'status'} className="quest-capture-preview">
                    {captureCheckpoint.state.status === 'pending' ? 'Keeping device draft...' : captureCheckpoint.state.status === 'kept' ? 'Draft kept on this device' : captureCheckpoint.state.error}
                    {captureCheckpoint.state.status === 'error' && <button type="button" disabled={isCreatingQuest || captureCheckpoint.paused || captureIsComposing} onClick={() => void captureCheckpoint.keep().catch(() => undefined)}>Retry keeping draft</button>}
                  </p>}
                </form>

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
                    onOpen={changeDetail}
                    onContextMenu={(event, quest) => openContextMenu(event, { type: 'quest', questId: quest.id })}
                  />
                )}

                {activeScope === 'myday' && (
                  <MyDayAiPlanner
                    summary={myDayAiSummary}
                    actions={myDayAiActions}
                    applying={applyingAiActions}
                    isBusy={isPlanningMyDay}
                    error={myDayAiError}
                    onPlan={() => void planMyDayWithAi()}
                    onAccept={(action) => void acceptMyDayAiAction(action)}
                    onDismiss={(action) => setMyDayAiActions((actions) => actions.filter((candidate) => candidate !== action))}
                  />
                )}

                {selectedQuestIds.length > 0 && (
                  <BulkQuestToolbar
                    busy={isBulkBusy}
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
                  savingQuestIds={savingQuestIds}
                  scrollElement={listScrollElement}
                  selectionBusy={isBulkBusy || isDeletingQuestEntity}
                  quests={visibleQuests}
                  collections={vaultCollections}
                  subtasks={subtasks}
                  activeQuestId={activeQuestId}
                  selectedQuestIds={selectedQuestIds}
                  onOpen={changeDetail}
                  onSelect={toggleQuestSelection}
                  onComplete={(questId) => performQuestAction(() => completeQuest(questId))}
                  onToggleStar={(questId) => performQuestAction(() => toggleQuestStar(questId))}
                  onContextMenu={(event, quest) => openContextMenu(event, { type: 'quest', questId: quest.id })}
                  onUpdateStatus={(quest, status) => performQuestAction(() => reorderQuest(quest.id, { status }))}
                  getActions={taskActions}
                />
              </>
            ))}
          </section>

          {activeQuestId && activeScope !== 'trash' && (
            <aside aria-label="Quest details" className="quest-detail-pane min-h-0 w-[420px] shrink-0 bg-[var(--bg-surface-1)] [border-left:var(--border-subtle)]">
              <QuestDetailPanel onClosed={restoreDetailFocus} />
            </aside>
          )}
        </div>
      )}

      {contextMenu && (
        <QuestContextMenu
          contextMenu={contextMenu}
          quests={vaultQuests}
          collections={vaultCollections}
          myDayIds={myDayIds}
          onOpenQuest={(questId) => {
            changeDetail(questId)
            closeContextMenu()
          }}
          onToggleComplete={(quest) => {
            performQuestAction(() => completeOrReopenQuest(quest))
            closeContextMenu()
          }}
          onToggleMyDay={(quest) => {
            performQuestAction(() => setQuestMyDay(quest.id, !myDayIds.includes(quest.id)))
            closeContextMenu()
          }}
          onToggleImportant={(quest) => {
            performQuestAction(() => toggleQuestStar(quest.id))
            closeContextMenu()
          }}
          onMoveQuest={(quest, collectionId) => {
            performQuestAction(() => updateQuest({ ...quest, collection_id: collectionId }))
            closeContextMenu()
          }}
          onSetDueDate={(quest, dateValue) => {
            performQuestAction(() => updateQuestDueDate(quest, dateValue))
            closeContextMenu()
          }}
          onAddReminder={(quest) => {
            performQuestAction(() => addReminder(quest.id, reminderTomorrowMorningIso()))
            closeContextMenu()
          }}
          onDuplicateQuest={(quest) => {
            performQuestAction(() => duplicateQuest(quest))
            closeContextMenu()
          }}
          onDeleteQuest={(questId) => {
            const quest = vaultQuests.find((candidate) => candidate.id === questId)
            setQuestDeleteRequest({ questIds: [questId], title: quest?.title ?? 'Quest' })
            closeContextMenu()
          }}
          onRenameCollection={(collection) => {
            beginCollectionRename(collection)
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

      {collectionRestore && collectionRestore.vaultId === activeVaultId && <QuestCollectionRestoreReview
        key={`${collectionRestore.vaultId}:${collectionRestore.id}`} vaultId={collectionRestore.vaultId} collectionId={collectionRestore.id}
        returnFocus={collectionRestore.trigger} onClose={() => setCollectionRestore(null)} onSaved={async () => {
          if (useWorkspaceStore.getState().activeVaultId !== collectionRestore.vaultId) return
          setCollectionRestore(null); toast('Collection restored. Selected task locations refreshed.', 'success')
        }} />}

      {confirmDelete && (
        <ConfirmDialog
          title={confirmDeleteTitle}
          body={confirmDeleteBody}
          confirmLabel={collectionDeleteAcknowledged ? 'Refresh' : 'Delete'}
          isDanger={!collectionDeleteAcknowledged}
          isBusy={isDeletingCollectionEntity}
          error={collectionDeleteError}
          onCancel={() => {
            setConfirmDelete(null)
            setCollectionDeleteError(null)
            setCollectionDeleteAcknowledged(false)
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
          error={questDeleteError}
          onCancel={() => { setQuestDeleteRequest(null); setQuestDeleteError(null) }}
          onConfirm={() => void confirmQuestEntityDelete()}
        />
      )}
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

type TopNavButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { active: boolean }

const TopNavButton = forwardRef<HTMLButtonElement, TopNavButtonProps>(function TopNavButton(
  { active, className = '', children, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={`quest-nav-button ${active ? 'is-active' : ''} ${className}`.trim()}
      {...props}
    >
      {children}
    </button>
  )
})

function SmartCaptureChips({
  disabled = false,
  cleanTitle,
  rawTitle,
  suggestions,
  manualDueDate,
  manualReminderAt,
  onRemoveSuggestion,
  onRemoveManualDueDate,
  onRemoveManualReminder,
}: {
  disabled?: boolean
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
            disabled={disabled}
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
            disabled={disabled}
            type="button"
            className="rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]"
            onClick={onRemoveManualDueDate}
          >
            {manualDueDate.value ? `Due ${formatDateTimeChip(manualDueDate.value)}` : 'No due date'} x
          </button>
        ) : null}
        {manualReminderAt ? (
          <button
            disabled={disabled}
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
  onOpen: (questId: string, origin?: HTMLElement) => void
  onContextMenu: (event: MouseEvent, quest: Quest) => void
}) {
  return (
    <section className="mb-5 [border-top:var(--border-subtle)] [border-bottom:var(--border-subtle)] py-4">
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
            <button type="button" data-quest-open={quest.id} className="min-w-0 flex-1 text-left" onClick={event => onOpen(quest.id, event.currentTarget)}>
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
  applying,
  isBusy,
  error,
  onPlan,
  onAccept,
  onDismiss,
}: {
  summary: string | null
  actions: QuestAiProposalAction[]
  applying: QuestAiProposalAction[]
  isBusy: boolean
  error: string | null
  onPlan: () => void
  onAccept: (action: QuestAiProposalAction) => void
  onDismiss: (action: QuestAiProposalAction) => void
}) {
  return (
    <section className="mb-5 [border-top:var(--border-subtle)] [border-bottom:var(--border-subtle)] py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">AI Planner</h2>
          <p className="mt-1 text-xs text-[var(--text-muted)]">Suggestions are review-only until you accept them.</p>
        </div>
        <Button size="sm"
          onClick={onPlan}
          disabled={isBusy}
        >
          {isBusy ? <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Sparkles size={16} aria-hidden="true" />}
          Plan My Day
        </Button>
      </div>
      {error && <p role="alert" className="mt-3 rounded-[var(--radius-sm)] bg-[var(--danger-surface)] px-3 py-2 text-xs text-[var(--color-danger)]">{error}</p>}
      {summary && <p className="mt-3 text-sm text-[var(--text-secondary)]">{summary}</p>}
      {actions.length > 0 && (
        <div className="mt-3 grid gap-2 xl:grid-cols-2">
          {actions.map((action) => (
            <article key={`${action.type}-${action.label}-${action.confidence}`} className="quest-ai-card quest-interactive rounded-[var(--radius-card)] p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[var(--text-primary)]">{action.label}</p>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">{action.rationale}</p>
                  <QuestAiProposalDetails action={action} />
                </div>
                <span title="Self-reported model or rule estimate, not a measured probability." className="rounded-[var(--radius-pill)] bg-[var(--bg-base)] px-2 py-1 text-[10px] font-semibold text-[var(--text-muted)]">
                  {Math.round(action.confidence * 100)}%
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={applying.includes(action)} onClick={() => onAccept(action)}>
                  {applying.includes(action) ? <LoaderCircle size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" /> : <Check size={16} aria-hidden="true" />}
                  Accept
                </Button>
                <Button size="sm" variant="ghost" disabled={applying.includes(action)} onClick={() => onDismiss(action)}>
                  <X size={16} aria-hidden="true" />
                  Dismiss
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

function BulkQuestToolbar({
  busy,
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
  busy: boolean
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
    <section aria-label="Selected tasks" aria-busy={busy} className="quest-bulk-toolbar quest-glass-panel sticky top-0 z-10 mb-5 rounded-[var(--radius-card)] p-3 shadow-[var(--shadow-card)] [border:var(--border-panel)]">
      <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="mr-auto rounded-[var(--radius-pill)] bg-[var(--accent-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)]">
          {selectedCount} selected
        </span>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={onComplete}>Complete</button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={onStar}>Star</button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] [border:var(--border-subtle)] hover:text-[var(--text-primary)]" onClick={onMyDay}>My Day</button>
        <Select
          disabled={busy}
          ariaLabel="Move selected quests to collection"
          value={bulkCollectionId}
          placeholder="Move..."
          onValueChange={onCollectionChange}
          options={[{ value: '__tasks', label: DEFAULT_COLLECTION_LABEL }, ...collections.map(collection => ({ value: collection.id, label: collection.name }))]}
        />
        <button type="button" className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] disabled:cursor-not-allowed disabled:opacity-60" onClick={onMove} disabled={!bulkCollectionId}>
          Move
        </button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold text-[var(--color-danger)] [border:var(--border-subtle)] hover:bg-[var(--danger-surface)]" onClick={onDelete}>Delete</button>
        <button type="button" className="rounded-[var(--radius-pill)] px-3 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]" onClick={onClear}>Clear</button>
      </fieldset>
    </section>
  )
}

function CollectionManager(props: {
  collections: QuestCollection[]
  selectedCollectionId: string | null
  newCollectionName: string
  editingCollectionId: string | null
  editingCollectionName: string
  saving: boolean
  error: string | null
  draftStatus: string | null
  onComposition: (value: boolean) => void
  createRetry: boolean
  renameRetry: boolean
  onNewCollectionName: (value: string) => void
  onSubmitCollection: () => void
  onSelectCollection: (collectionId: string) => void
  onStartEditCollection: (collection: QuestCollection) => void
  onEditingCollectionName: (value: string) => void
  onSubmitCollectionRename: () => void
  onCancelCollectionRename: () => void
  onRequestDelete: (request: DeleteRequest | null) => void
  onCollectionContextMenu: (event: MouseEvent, collection: QuestCollection) => void
}) {
  const composing = useRef(false)
  const root = useRef<HTMLElement>(null)
  const previousEditingId = useRef(props.editingCollectionId)
  useEffect(() => {
    if (previousEditingId.current && !props.editingCollectionId) {
      root.current?.querySelector<HTMLButtonElement>(`[data-collection-rename="${CSS.escape(previousEditingId.current)}"]`)?.focus()
    }
    previousEditingId.current = props.editingCollectionId
  }, [props.editingCollectionId])
  return (
    <section ref={root} aria-label="Collection management" aria-busy={props.saving} className="mb-5 space-y-6">
      <form noValidate aria-label="New collection" onSubmit={event => {
        event.preventDefault()
        if (composing.current || props.saving) return
        props.onSubmitCollection()
        if (!props.newCollectionName.trim()) event.currentTarget.querySelector('input')?.focus()
      }}>
        <label htmlFor="new-quest-collection" className="block text-sm font-semibold text-[var(--text-primary)]">New collection</label>
        <div className="mt-2 grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <input
            id="new-quest-collection"
            value={props.newCollectionName}
            disabled={props.saving}
            readOnly={props.createRetry}
            aria-invalid={Boolean(props.error && !props.newCollectionName.trim())}
            aria-describedby={props.error ? 'collection-save-error' : undefined}
            onCompositionStart={() => { composing.current = true; props.onComposition(true) }}
            onCompositionEnd={() => { composing.current = false; props.onComposition(false) }}
            onChange={(event) => props.onNewCollectionName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing)) event.preventDefault()
            }}
            placeholder="Collection name..."
            className="min-w-0 rounded-[var(--radius-control)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          />
          <Button type="submit" disabled={props.saving} className="inline-flex min-w-32 items-center justify-center gap-2">
            {props.saving ? <LoaderCircle size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
            {props.createRetry ? 'Retry creation' : 'Add'}
          </Button>
        </div>
      </form>

      {props.draftStatus && <p role="status" className="text-xs text-[var(--text-muted)]">{props.draftStatus}</p>}
      {props.error && <p id="collection-save-error" role="alert" className="quest-inline-error">{props.error}</p>}

      <section aria-label="Custom collections">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Collections</h2>
          <span className="text-xs text-[var(--text-muted)]">{props.collections.length}</span>
        </div>
        <div>
          {props.collections.length === 0 ? (
            <p className="rounded-[var(--radius-sm)] bg-[var(--bg-surface-1)] px-3 py-2 text-xs text-[var(--text-muted)]">No custom collections yet.</p>
          ) : (
            props.collections.map((collection) => (
              <div
                key={collection.id}
                data-collection-id={collection.id}
                className="py-3 [border-bottom:var(--border-subtle)] last:border-b-0"
                onContextMenu={(event) => props.onCollectionContextMenu(event, collection)}
              >
                {props.editingCollectionId === collection.id ? (
                  <form noValidate aria-label={`Rename ${collection.name}`} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]" onSubmit={event => {
                    event.preventDefault()
                    if (composing.current || props.saving) return
                    props.onSubmitCollectionRename()
                    if (!props.editingCollectionName.trim()) event.currentTarget.querySelector('input')?.focus()
                  }}>
                    <label htmlFor={`rename-${collection.id}`} className="sr-only">Collection name</label>
                    <input
                      id={`rename-${collection.id}`}
                      value={props.editingCollectionName}
                      disabled={props.saving}
                      readOnly={props.renameRetry}
                      aria-invalid={Boolean(props.error && !props.editingCollectionName.trim())}
                      aria-describedby={props.error ? 'collection-save-error' : undefined}
                      onCompositionStart={() => { composing.current = true; props.onComposition(true) }}
                      onCompositionEnd={() => { composing.current = false; props.onComposition(false) }}
                      onChange={(event) => props.onEditingCollectionName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing)) event.preventDefault()
                        if (event.key === 'Escape' && !composing.current) props.onCancelCollectionRename()
                      }}
                      className="min-w-0 rounded-[var(--radius-control)] bg-[var(--bg-base)] px-3 py-1.5 text-sm text-[var(--text-primary)] [border:var(--border-input)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
                      autoFocus
                    />
                    <Button type="submit" disabled={props.saving} className="min-w-32">{props.renameRetry ? 'Retry rename' : 'Save'}</Button>
                    <Button type="button" variant="ghost" disabled={props.saving} onClick={props.onCancelCollectionRename}>Close</Button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Folder size={18} aria-hidden="true" className="shrink-0 text-[var(--text-muted)]" />
                    <button
                      type="button"
                      disabled={props.saving}
                      className="min-w-0 break-words text-left text-sm font-medium text-[var(--text-primary)] hover:text-[var(--accent-blue-bright)]"
                      onClick={() => props.onSelectCollection(collection.id)}
                    >
                      {collection.name}
                    </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <IconButton data-collection-rename={collection.id} icon={PenLine} label={`Rename ${collection.name}`} disabled={props.saving} onClick={() => props.onStartEditCollection(collection)} />
                      <Button type="button" variant="ghost" size="sm" disabled={props.saving} className="inline-flex items-center gap-2" onClick={() => props.onRequestDelete({ type: 'collection', id: collection.id })}><Trash2 size={16} aria-hidden="true" />Delete</Button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </section>
  )
}

function QuestList({
  savingQuestIds,
  scrollElement,
  selectionBusy,
  getActions,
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
  savingQuestIds: string[]
  scrollElement: HTMLElement | null
  selectionBusy: boolean
  getActions: (quest: Quest) => ContextMenuItem[]
  quests: Quest[]
  collections: QuestCollection[]
  subtasks: QuestSubtask[]
  activeQuestId: string | null
  selectedQuestIds: string[]
  onOpen: (questId: string, origin?: HTMLElement) => void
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
    <VirtualList items={quests} label="Quests" scrollElement={scrollElement} pinnedIds={[activeQuestId]}
      renderItem={quest => (
        <QuestRow
          saving={savingQuestIds.includes(quest.id)}
          selectionBusy={selectionBusy}
          key={quest.id}
          quest={quest}
          collectionLabel={collectionName(collections, quest.collection_id)}
          progress={questProgress(quest, subtasks)}
          isActive={quest.id === activeQuestId}
          isSelected={selectedQuestIds.includes(quest.id)}
          onOpen={origin => onOpen(quest.id, origin)}
          onSelect={(selected) => onSelect(quest.id, selected)}
          onComplete={() => onComplete(quest.id)}
          onToggleStar={() => onToggleStar(quest.id)}
          onContextMenu={(event) => onContextMenu(event, quest)}
          onUpdateStatus={(status) => onUpdateStatus(quest, status)}
          getActions={() => getActions(quest)}
        />
      )} />
  )
}

function QuestRow(props: {
  saving: boolean
  selectionBusy: boolean
  getActions: () => ContextMenuItem[]
  quest: Quest
  collectionLabel: string
  progress: number
  isActive: boolean
  isSelected: boolean
  onOpen: (origin: HTMLElement) => void
  onSelect: (selected: boolean) => void
  onComplete: () => void
  onToggleStar: () => void
  onContextMenu: (event: MouseEvent) => void
  onUpdateStatus: (status: Quest['status']) => void
}) {
  const [menuOpen, setMenuOpen] = useState<boolean | null>(null)
  const meta = dueDateMeta(props.quest.due_date)
  const isDone = props.quest.status === 'done'
  const iconLabel = questIconLabel(props.quest)
  return (
    <article
      aria-busy={props.saving}
      className={`quest-row quest-interactive flex items-center gap-3 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] px-4 py-3 ${props.isActive ? 'is-active' : ''}`}
      onContextMenu={props.onContextMenu}
    >
      <label className="quest-selection-target">
      <input
        data-quest-selection="true"
        type="checkbox"
        aria-label={`Select ${props.quest.title}`}
        checked={props.isSelected}
        disabled={props.selectionBusy}
        className="h-4 w-4 shrink-0 accent-[var(--accent-blue-bright)]"
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => props.onSelect(event.target.checked)}
      />
      </label>
      <button
        data-quest-completion="true"
        disabled={props.saving}
        type="button"
        aria-label={isDone ? 'Completed' : 'Complete quest'}
        aria-pressed={isDone}
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-pill)] border transition-colors ${
          isDone ? 'border-[var(--color-success)] bg-[var(--color-success)] text-[var(--text-primary)]' : 'border-[var(--text-muted)] hover:border-[var(--color-success)]'
        }`}
        onClick={props.onComplete}
      >
        {isDone && <CheckIcon size={13} />}
      </button>
      <button
        className="quest-icon-button flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-xs font-bold text-[var(--accent-blue-bright)] [border:var(--border-subtle)]"
        type="button"
        onClick={event => props.onOpen(event.currentTarget)}
        title="Quest icon"
      >
        {iconLabel}
      </button>
      <button type="button" data-quest-open={props.quest.id} className="min-w-0 flex-1 text-left" onClick={event => props.onOpen(event.currentTarget)}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <p className={`truncate text-sm font-semibold ${isDone ? 'text-[var(--text-secondary)] line-through' : 'text-[var(--text-primary)]'}`}>
            {props.quest.title}
          </p>
          <span className="shrink-0 text-xs font-semibold text-[var(--text-secondary)]">{props.progress}%</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)]">
          <span className="quest-progress-fill block h-full rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)]" style={{ width: `${props.progress}%` }} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[var(--text-secondary)]">{statusLabel(props.quest.status)}</span>
          <span className="text-[var(--text-secondary)]">/</span>
          <span className="text-[var(--text-secondary)]">{props.collectionLabel}</span>
          {props.quest.category && (
            <>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className="text-[var(--text-secondary)]">{props.quest.category}</span>
            </>
          )}
          {meta && (
            <>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className={dueToneClass(meta.tone)}>{meta.label}</span>
            </>
          )}
          {props.quest.priority !== 'none' && (
            <>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className="uppercase text-[var(--accent-blue-bright)]">{props.quest.priority}</span>
            </>
          )}
          {props.quest.energy_level && (
            <>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className="capitalize text-[var(--text-secondary)]">{props.quest.energy_level} energy</span>
            </>
          )}
          {props.quest.estimate_minutes !== null && (
            <>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className="text-[var(--text-secondary)]">{props.quest.estimate_minutes}m</span>
            </>
          )}
          {props.quest.rrule && (
            <>
              <span className="text-[var(--text-secondary)]">/</span>
              <span className="text-[var(--text-secondary)]">Repeats</span>
            </>
          )}
        </div>
      </button>
      <div className="hidden w-36 shrink-0 xl:block">
      <Select ariaLabel={`Status for ${props.quest.title}`} value={props.quest.status}
        disabled={props.saving}
        onValueChange={props.onUpdateStatus}
        options={[
          { value: 'backlog', label: 'Backlog' }, { value: 'todo', label: 'Not Started' },
          { value: 'in_progress', label: 'In Progress' }, { value: 'done', label: 'Completed' },
        ]} />
      </div>
      <button
        type="button"
        aria-label={props.quest.is_starred ? 'Remove from Important' : 'Mark Important'}
        aria-pressed={props.quest.is_starred}
        disabled={props.saving}
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-pill)] transition-colors ${
          props.quest.is_starred
            ? 'border border-[var(--color-warning)] text-[var(--color-warning)]'
            : 'text-[var(--text-secondary)] [border:var(--border-subtle)] hover:border-[var(--color-warning)] hover:text-[var(--color-warning)]'
        }`}
        onClick={props.onToggleStar}
      >
        {props.saving ? <LoaderCircle size={16} className="motion-safe:animate-spin" /> : <StarIcon size={16} />}
      </button>
      <span role="status" className="sr-only">{props.saving ? `Saving ${props.quest.title}.` : ''}</span>
      {menuOpen === null ? (
        <button type="button" disabled={props.saving} className="quest-action-button" aria-label={`Task options for ${props.quest.title}`} title="Task options" onClick={() => setMenuOpen(true)}>
          <MoreHorizontal size={18} />
        </button>
      ) : (
        <ActionMenu open={menuOpen} onOpenChange={setMenuOpen} label={`Task options for ${props.quest.title}`} items={props.getActions()}
          trigger={<button type="button" disabled={props.saving} className="quest-action-button" aria-label={`Task options for ${props.quest.title}`} title="Task options"><MoreHorizontal size={18} /></button>} />
      )}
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
  verified,
  deletedCollections,
  deletedQuests,
  onRestoreCollection,
  onRestoreQuest,
  collectionSaving,
}: {
  verified: boolean
  deletedCollections: QuestCollection[]
  deletedQuests: Quest[]
  onRestoreCollection: (collectionId: string, trigger: HTMLElement) => void
  onRestoreQuest: (questId: string) => void
  collectionSaving: boolean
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
          {deletedQuests.length === 0 && !verified ? <p role="status" className="text-sm text-[var(--text-secondary)]">Deleted quests have not been rechecked.</p> : deletedQuests.length === 0 ? (
            <p className="rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-4 text-sm text-[var(--text-muted)] [border:var(--border-subtle)]">No deleted quests.</p>
          ) : (
            deletedQuests.map((quest) => (
              <div key={quest.id} className="quest-interactive flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 [border:var(--border-subtle)]">
                <span className="min-w-0 break-words text-sm text-[var(--text-primary)]">{quest.title}</span>
                <Button type="button" size="sm" disabled={collectionSaving} className="inline-flex shrink-0 items-center gap-2" onClick={() => onRestoreQuest(quest.id)}><RotateCcw size={16} aria-hidden="true" />Restore</Button>
              </div>
            ))
          )}
        </div>
      </section>
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">Deleted collections</h2>
        <div className="space-y-2">
          {deletedCollections.length === 0 && !verified ? <p role="status" className="text-sm text-[var(--text-secondary)]">Deleted collections have not been rechecked.</p> : deletedCollections.length === 0 ? (
            <p className="rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-4 text-sm text-[var(--text-muted)] [border:var(--border-subtle)]">No deleted collections.</p>
          ) : (
            deletedCollections.map((collection) => (
              <div key={collection.id} className="quest-interactive flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 [border:var(--border-subtle)]">
                <span className="min-w-0 break-words text-sm text-[var(--text-primary)]">{collection.name}</span>
                <Button type="button" size="sm" disabled={collectionSaving} className="inline-flex shrink-0 items-center gap-2" onClick={event => onRestoreCollection(collection.id, event.currentTarget)}><RotateCcw size={16} aria-hidden="true" />Restore</Button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
