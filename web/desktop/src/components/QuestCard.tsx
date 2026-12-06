import { useMemo } from 'react'
import type { DragEventHandler } from 'react'
import type { Quest } from '../types/workspace'
import { useQuestStore } from '../store/questStore'

type QuestCardProps = {
  quest: Quest
  onClick: () => void
  onComplete?: () => void
  onToggleStar?: () => void
  draggable?: boolean
  isDragging?: boolean
  onDragStart?: DragEventHandler<HTMLDivElement>
  onDragEnd?: DragEventHandler<HTMLDivElement>
}

function formatDueDate(dueDate: string): { label: string; className: string } {
  const target = new Date(dueDate)
  if (Number.isNaN(target.getTime())) {
    return {
      label: dueDate,
      className: 'text-[var(--text-secondary)]',
    }
  }

  const now = new Date()
  const startOfNow = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate())
  const dayDiff = Math.round((startOfTarget.getTime() - startOfNow.getTime()) / 86_400_000)

  if (dayDiff < 0) {
    return {
      label: 'Overdue',
      className: 'text-[var(--color-danger)]',
    }
  }

  if (dayDiff === 0) {
    return {
      label: 'Today',
      className: 'text-[var(--color-warning)]',
    }
  }

  return {
    label: target.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    className: 'text-[var(--text-secondary)]',
  }
}

function formatRelativeTime(timestamp: string): string {
  const target = new Date(timestamp)
  if (Number.isNaN(target.getTime())) {
    return 'Completed'
  }

  const diffMs = Date.now() - target.getTime()
  const diffMinutes = Math.floor(diffMs / 60000)
  if (diffMinutes < 1) {
    return 'Completed just now'
  }
  if (diffMinutes < 60) {
    return `Completed ${diffMinutes}m ago`
  }
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) {
    return `Completed ${diffHours}h ago`
  }
  const diffDays = Math.floor(diffHours / 24)
  return `Completed ${diffDays}d ago`
}

function getPriorityClass(priority: Quest['priority']): string {
  switch (priority) {
    case 'urgent':
      return 'border-[var(--color-danger)] text-[var(--color-danger)]'
    case 'high':
      return 'border-[var(--color-warning)] text-[var(--color-warning)]'
    case 'medium':
      return 'border-[var(--accent-blue-bright)] text-[var(--accent-blue-bright)]'
    case 'low':
      return 'border-[var(--text-muted)] text-[var(--text-muted)]'
    default:
      return ''
  }
}

function questIconLabel(quest: Quest): string {
  const icon = quest.icon_emoji?.trim()
  if (icon) return icon
  if (quest.category) return quest.category.slice(0, 2).toUpperCase()
  if (quest.is_starred) return 'IQ'
  return 'Q'
}

export default function QuestCard({
  quest,
  onClick,
  onComplete,
  onToggleStar,
  draggable = false,
  isDragging = false,
  onDragStart,
  onDragEnd,
}: QuestCardProps) {
  const subtasks = useQuestStore((state) => state.subtasks)

  const { completedCount, totalCount } = useMemo(() => {
    const questSubtasks = subtasks.filter((subtask) => subtask.quest_id === quest.id)
    const sorted = questSubtasks.slice().sort((a, b) => a.ordering_index.localeCompare(b.ordering_index))
    return {
      completedCount: sorted.filter((subtask) => subtask.is_completed).length,
      totalCount: sorted.length,
    }
  }, [subtasks, quest.id])

  const dueDateMeta = quest.due_date ? formatDueDate(quest.due_date) : null
  const progress = totalCount > 0
    ? Math.round((completedCount / totalCount) * 100)
    : quest.status === 'done'
      ? 100
      : quest.status === 'in_progress'
        ? 50
        : 0

  return (
    <div
      className={`quest-interactive w-full rounded-[var(--radius-card)] bg-[var(--bg-surface-1)] p-3 ${
        isDragging
          ? 'cursor-grabbing border border-[var(--accent-blue-bright)] opacity-60'
          : 'cursor-pointer [border:var(--border-default)]'
      }`}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onClick}
    >
      <div className="flex items-start justify-between gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--surface-selected)] text-xs font-bold text-[var(--accent-blue-bright)] [border:var(--border-subtle)]">
          {questIconLabel(quest)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[var(--text-primary)]">{quest.title}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--bg-base)] [border:var(--border-subtle)]">
            <span className="quest-progress-fill block h-full rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)]" style={{ width: `${progress}%` }} />
          </div>
        </div>
        {onToggleStar && (
          <button
            type="button"
            aria-label={quest.is_starred ? 'Remove from Important' : 'Mark Important'}
            className={`shrink-0 rounded-[var(--radius-pill)] border px-2 py-0.5 text-xs font-semibold transition-colors ${
              quest.is_starred
                ? 'border-[var(--color-warning)] text-[var(--color-warning)]'
                : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:border-[var(--color-warning)] hover:text-[var(--color-warning)]'
            }`}
            onClick={(event) => {
              event.stopPropagation()
              onToggleStar()
            }}
          >
            {quest.is_starred ? 'Important' : 'Star'}
          </button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        {quest.priority !== 'none' && (
          <span
            className={`rounded-full border px-2 py-0.5 font-medium uppercase tracking-wide ${getPriorityClass(quest.priority)}`}
          >
            {quest.priority}
          </span>
        )}
        {dueDateMeta && (
          <span className={`rounded-full border border-[var(--border-subtle)] px-2 py-0.5 ${dueDateMeta.className}`}>
            {dueDateMeta.label}
          </span>
        )}
        {totalCount > 0 && (
          <span className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[var(--text-secondary)]">
            Steps {completedCount}/{totalCount}
          </span>
        )}
      </div>
      {quest.status === 'done' && quest.completed_at && (
        <p className="mt-2 text-xs text-[var(--text-muted)]">{formatRelativeTime(quest.completed_at)}</p>
      )}
      {onComplete && quest.status !== 'done' && (
        <button
          className="mt-2 rounded-[var(--radius-pill)] border border-[var(--color-success)] px-3 py-1 text-xs text-[var(--color-success)] transition-colors hover:bg-[var(--color-success)] hover:text-[var(--text-primary)]"
          onClick={(event) => {
            event.stopPropagation()
            onComplete()
          }}
        >
          Complete
        </button>
      )}
    </div>
  )
}
