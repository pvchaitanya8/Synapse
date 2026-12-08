import { useEffect, useMemo, useState } from 'react'
import QuestCard from './QuestCard'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { Quest } from '../types/workspace'

type QuestFilterMode = 'all' | 'myday' | 'priority' | 'important' | 'planned'

type Props = {
  filterMode: QuestFilterMode
  myDayIds: string[]
  onComplete: (questId: string) => void
}

type DropPosition = 'before' | 'after'

const QUEST_DRAG_MIME = 'application/x-synapse-quest-id'

const STATUS_LANES: Array<{ status: Quest['status']; label: string }> = [
  { status: 'backlog', label: 'Backlog' },
  { status: 'todo', label: 'Not Started' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'done', label: 'Completed' },
]

function todayDateInput(): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString().slice(0, 10)
}

function getDateBucket(quest: Quest): { key: string; label: string; sortValue: number } {
  if (!quest.due_date) {
    return { key: 'none', label: 'No Date', sortValue: Number.MAX_SAFE_INTEGER }
  }

  const target = new Date(quest.due_date)
  if (Number.isNaN(target.getTime())) {
    return { key: quest.due_date, label: quest.due_date, sortValue: Number.MAX_SAFE_INTEGER - 1 }
  }

  const today = new Date()
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate())
  const dayDiff = Math.round((startOfTarget.getTime() - startOfToday.getTime()) / 86_400_000)

  if (dayDiff < 0) {
    return { key: 'overdue', label: 'Overdue', sortValue: -1 }
  }
  if (dayDiff === 0) {
    return { key: 'today', label: 'Today', sortValue: 0 }
  }
  if (dayDiff === 1) {
    return { key: 'tomorrow', label: 'Tomorrow', sortValue: 1 }
  }

  return {
    key: startOfTarget.toISOString(),
    label: target.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
    sortValue: startOfTarget.getTime(),
  }
}

function sortByRank(a: Quest, b: Quest): number {
  const rankCompare = a.ordering_index.localeCompare(b.ordering_index)
  return rankCompare === 0 ? a.updated_at.localeCompare(b.updated_at) : rankCompare
}

function sortByDueDate(a: Quest, b: Quest): number {
  const aBucket = getDateBucket(a)
  const bBucket = getDateBucket(b)
  if (aBucket.sortValue !== bBucket.sortValue) {
    return aBucket.sortValue - bBucket.sortValue
  }
  return sortByRank(a, b)
}

export default function KanbanBoard({ filterMode, myDayIds, onComplete }: Props) {
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const quests = useQuestStore((state) => state.quests)
  const collections = useQuestStore((state) => state.collections)
  const activeCollectionId = useQuestStore((state) => state.activeCollectionId)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const createQuest = useQuestStore((state) => state.createQuest)
  const reorderQuest = useQuestStore((state) => state.reorderQuest)
  const toggleQuestStar = useQuestStore((state) => state.toggleQuestStar)

  const [draftTitle, setDraftTitle] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftStatus, setDraftStatus] = useState<Quest['status']>('todo')
  const [draftPriority, setDraftPriority] = useState<Quest['priority']>('none')
  const [draftDueDate, setDraftDueDate] = useState('')
  const [draftCollectionId, setDraftCollectionId] = useState(activeCollectionId ?? '')
  const [draftAddToMyDay, setDraftAddToMyDay] = useState(filterMode === 'myday')
  const [draggedQuestId, setDraggedQuestId] = useState<string | null>(null)
  const [dragOverQuestId, setDragOverQuestId] = useState<string | null>(null)
  const [dragOverLane, setDragOverLane] = useState<Quest['status'] | null>(null)
  const [dropPosition, setDropPosition] = useState<DropPosition>('after')

  useEffect(() => {
    setDraftCollectionId(activeCollectionId ?? '')
  }, [activeCollectionId])

  useEffect(() => {
    setDraftAddToMyDay(filterMode === 'myday')
  }, [filterMode])

  useEffect(() => {
    if (filterMode === 'priority') {
      setDraftPriority((currentPriority) => (currentPriority === 'none' ? 'high' : currentPriority))
    }
  }, [filterMode])

  const baseQuests = useMemo(
    () =>
      quests
        .filter((quest) => quest.vault_id === activeVaultId)
        .filter((quest) => (activeCollectionId ? quest.collection_id === activeCollectionId : true)),
    [activeCollectionId, activeVaultId, quests],
  )

  const filteredQuests = useMemo(() => {
    if (filterMode === 'myday') {
      return baseQuests.filter((quest) => myDayIds.includes(quest.id))
    }
    if (filterMode === 'priority') {
      return baseQuests.filter((quest) => quest.priority === 'high' || quest.priority === 'urgent')
    }
    if (filterMode === 'important') {
      return baseQuests.filter((quest) => quest.is_starred)
    }
    if (filterMode === 'planned') {
      return baseQuests.filter((quest) => quest.due_date)
    }
    return baseQuests
  }, [baseQuests, filterMode, myDayIds])

  const questsByStatus = useMemo(
    () =>
      STATUS_LANES.map((lane) => ({
        ...lane,
        quests: filteredQuests.filter((quest) => quest.status === lane.status).slice().sort(sortByRank),
      })),
    [filteredQuests],
  )

  const plannedGroups = useMemo(() => {
    const groups = new Map<string, { label: string; sortValue: number; quests: Quest[] }>()

    filteredQuests
      .slice()
      .sort(sortByDueDate)
      .forEach((quest) => {
        const bucket = getDateBucket(quest)
        const existing = groups.get(bucket.key)
        if (existing) {
          existing.quests.push(quest)
          return
        }
        groups.set(bucket.key, { label: bucket.label, sortValue: bucket.sortValue, quests: [quest] })
      })

    return Array.from(groups.values()).sort((a, b) => a.sortValue - b.sortValue)
  }, [filteredQuests])

  const visibleCollections = useMemo(
    () =>
      collections
        .filter((collection) => collection.vault_id === activeVaultId)
        .slice()
        .sort((a, b) => a.ordering_index.localeCompare(b.ordering_index)),
    [collections, activeVaultId],
  )

  const getLaneQuests = (status: Quest['status'], collectionId: string | null): Quest[] =>
    quests
      .filter((quest) => quest.vault_id === activeVaultId)
      .filter((quest) => quest.status === status)
      .filter((quest) => quest.collection_id === collectionId)
      .slice()
      .sort(sortByRank)

  const resetDragState = () => {
    setDraggedQuestId(null)
    setDragOverQuestId(null)
    setDragOverLane(null)
    setDropPosition('after')
  }

  const submitInlineQuest = async () => {
    if (!activeVaultId) return
    const title = draftTitle.trim()
    if (!title) return

    const plannedDueDate = filterMode === 'planned' && !draftDueDate ? todayDateInput() : draftDueDate
    const dueDate = plannedDueDate ? new Date(`${plannedDueDate}T00:00:00`).toISOString() : null
    const priority = filterMode === 'priority' && draftPriority === 'none' ? 'high' : draftPriority
    const questId = await createQuest(
      activeVaultId,
      title,
      draftStatus,
      draftCollectionId || null,
      draftDescription.trim() || null,
      {
        priority,
        dueDate,
        addToMyDay: draftAddToMyDay || filterMode === 'myday',
        isStarred: filterMode === 'important',
      },
    )
    setDraftTitle('')
    setDraftDescription('')
    setDraftDueDate('')
    setActiveQuestId(questId)
  }

  const commitDrop = async (
    questId: string,
    targetStatus: Quest['status'],
    targetCollectionId: string | null,
    beforeQuestId: string | null,
    afterQuestId: string | null,
  ) => {
    const draggedQuest = quests.find((quest) => quest.id === questId)
    if (!draggedQuest) return

    const isNoop =
      draggedQuest.status === targetStatus &&
      draggedQuest.collection_id === targetCollectionId &&
      ((beforeQuestId === null && afterQuestId === draggedQuest.id) ||
        (afterQuestId === null && beforeQuestId === draggedQuest.id))

    if (!isNoop) {
      await reorderQuest(questId, {
        status: targetStatus,
        collectionId: targetCollectionId,
        beforeQuestId,
        afterQuestId,
      })
    }
    resetDragState()
  }

  const dropOnQuest = async (targetQuest: Quest, position: DropPosition) => {
    if (!draggedQuestId || draggedQuestId === targetQuest.id) {
      resetDragState()
      return
    }

    const laneQuests = getLaneQuests(targetQuest.status, targetQuest.collection_id).filter(
      (quest) => quest.id !== draggedQuestId,
    )
    const targetIndex = laneQuests.findIndex((quest) => quest.id === targetQuest.id)
    if (targetIndex < 0) {
      resetDragState()
      return
    }

    const insertIndex = position === 'before' ? targetIndex : targetIndex + 1
    const beforeQuest = laneQuests[insertIndex - 1] ?? null
    const afterQuest = laneQuests[insertIndex] ?? null
    await commitDrop(draggedQuestId, targetQuest.status, targetQuest.collection_id, beforeQuest?.id ?? null, afterQuest?.id ?? null)
  }

  const dropOnLaneEnd = async (status: Quest['status']) => {
    if (!draggedQuestId) {
      resetDragState()
      return
    }

    const draggedQuest = quests.find((quest) => quest.id === draggedQuestId)
    if (!draggedQuest) {
      resetDragState()
      return
    }

    const collectionId = activeCollectionId ?? draggedQuest.collection_id
    const laneQuests = getLaneQuests(status, collectionId).filter((quest) => quest.id !== draggedQuestId)
    const beforeQuest = laneQuests[laneQuests.length - 1] ?? null
    await commitDrop(draggedQuestId, status, collectionId, beforeQuest?.id ?? null, null)
  }

  const renderQuestCard = (quest: Quest) => (
    <div
      key={quest.id}
      className={`${dragOverQuestId === quest.id ? 'rounded-[var(--radius-card)] ring-2 ring-[var(--accent-blue-bright)]' : ''}`}
      onDragOver={(event) => {
        if (!draggedQuestId || draggedQuestId === quest.id) return
        event.preventDefault()
        const bounds = event.currentTarget.getBoundingClientRect()
        setDragOverQuestId(quest.id)
        setDragOverLane(quest.status)
        setDropPosition(event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after')
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void dropOnQuest(quest, dropPosition)
      }}
    >
      {dragOverQuestId === quest.id && dropPosition === 'before' && (
        <div className="mb-2 h-1 rounded-full bg-[var(--accent-blue-bright)]" />
      )}
      <QuestCard
        quest={quest}
        draggable
        isDragging={draggedQuestId === quest.id}
        onClick={() => setActiveQuestId(quest.id)}
        onComplete={() => onComplete(quest.id)}
        onToggleStar={() => void toggleQuestStar(quest.id)}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData(QUEST_DRAG_MIME, quest.id)
          event.dataTransfer.setData('text/plain', quest.title)
          setDraggedQuestId(quest.id)
        }}
        onDragEnd={resetDragState}
      />
      {dragOverQuestId === quest.id && dropPosition === 'after' && (
        <div className="mt-2 h-1 rounded-full bg-[var(--accent-blue-bright)]" />
      )}
    </div>
  )

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-4">
        <input
          aria-label="Add a new quest"
          value={draftTitle}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void submitInlineQuest()
            }
          }}
          placeholder="Add a quest..."
          className="w-full max-w-md rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-4 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
        />
        <textarea
          aria-label="Quest notes"
          value={draftDescription}
          onChange={(event) => setDraftDescription(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              void submitInlineQuest()
            }
          }}
          placeholder="Add notes..."
          className="mt-3 min-h-20 w-full max-w-2xl rounded-[var(--radius-card)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
        />
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Status
            <select
              value={draftStatus}
              onChange={(event) => setDraftStatus(event.target.value as Quest['status'])}
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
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
              value={draftPriority}
              onChange={(event) => setDraftPriority(event.target.value as Quest['priority'])}
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            >
              <option value="none">None</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            Due
            <input
              type="date"
              value={draftDueDate}
              onChange={(event) => setDraftDueDate(event.target.value)}
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--text-muted)]">
            List
            <select
              value={draftCollectionId}
              onChange={(event) => setDraftCollectionId(event.target.value)}
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
            >
              <option value="">Inbox</option>
              {visibleCollections.map((collection) => (
                <option key={collection.id} value={collection.id}>
                  {collection.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={filterMode === 'myday' || draftAddToMyDay}
              disabled={filterMode === 'myday'}
              onChange={(event) => setDraftAddToMyDay(event.target.checked)}
              className="accent-[var(--accent-blue-bright)]"
            />
            My Day
          </label>
          <button
            type="button"
            onClick={() => void submitInlineQuest()}
            className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-mid)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90"
          >
            Add Quest
          </button>
        </div>
      </div>

      {filterMode === 'planned' ? (
        <div className="flex flex-col gap-5">
          {plannedGroups.length === 0 && (
            <div className="rounded-[var(--radius-card)] border border-dashed border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-6 text-sm text-[var(--text-muted)]">
              No planned quests yet.
            </div>
          )}
          {plannedGroups.map((group) => (
            <section key={group.label} className="flex flex-col gap-3">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">{group.label}</h2>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {group.quests.map((quest) => renderQuestCard(quest))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="grid min-h-0 gap-4 xl:grid-cols-4">
          {questsByStatus.map((lane) => (
            <section
              key={lane.status}
              className={`flex min-h-48 flex-col rounded-[var(--radius-card)] border bg-[var(--bg-surface-1)] p-3 ${
                dragOverLane === lane.status && !dragOverQuestId
                  ? 'border-[var(--accent-blue-bright)]'
                  : 'border-[var(--border-panel)]'
              }`}
              onDragOver={(event) => {
                if (!draggedQuestId) return
                event.preventDefault()
                setDragOverLane(lane.status)
                setDragOverQuestId(null)
                event.dataTransfer.dropEffect = 'move'
              }}
              onDrop={(event) => {
                event.preventDefault()
                void dropOnLaneEnd(lane.status)
              }}
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">{lane.label}</h2>
                <span className="rounded-[var(--radius-pill)] border border-[var(--border-subtle)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
                  {lane.quests.length}
                </span>
              </div>
              <div className="flex flex-1 flex-col gap-3">
                {lane.quests.map((quest) => renderQuestCard(quest))}
                {lane.quests.length === 0 && (
                  <div className="rounded-[var(--radius-card)] border border-dashed border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)]">
                    Drop quests here.
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
