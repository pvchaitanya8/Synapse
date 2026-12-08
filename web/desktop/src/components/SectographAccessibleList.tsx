import { useMemo } from 'react'
import type { GhostArc } from '../types/synix'
import type { CalendarEvent, TimeBlock } from '../types/workspace'
import { formatTimeRange } from '../utils/calendarTimeFormat'
import { clipToCalendarDay, dateKeyAt, eventAppearsOnDay } from '../utils/calendarModel'

type AccessibleScheduleItem =
  | {
      kind: 'event'
      id: string
      title: string
      startTime: string
      endTime: string
      isAllDay: boolean
      timezone: string
      color: string | null
    }
  | {
      kind: 'block'
      id: string
      title: string
      startTime: string
      endTime: string
      isCompleted: boolean
      color: string | null
    }
  | {
      kind: 'ghost'
      id: string
      title: string
      startTime: string
      endTime: string
      confidence: number
    }

interface SectographAccessibleListProps {
  events: CalendarEvent[]
  timeBlocks: TimeBlock[]
  ghostArcs: GhostArc[]
  selectedDate: string
  displayTimezone: string
  use24Hour: boolean
  showOffsets?: boolean
  onEventClick: (eventId: string, startTime: string) => void
  onTimeBlockClick?: (id: string) => void
  onGhostArcClick?: (arcId: string) => void
}

function itemStartValue(item: AccessibleScheduleItem): number {
  return new Date(item.startTime).getTime()
}

function itemTimeLabel(item: AccessibleScheduleItem, displayTimezone: string, use24Hour: boolean, showOffsets: boolean): string {
  if (item.kind === 'event' && item.isAllDay) {
    return `All day · starts ${dateKeyAt(item.startTime, item.timezone)}`
  }
  if (showOffsets) {
    const format = new Intl.DateTimeFormat(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: !use24Hour,
      timeZoneName: 'longOffset', timeZone: displayTimezone,
    })
    return `${format.format(new Date(item.startTime))} – ${format.format(new Date(item.endTime))}`
  }
  return formatTimeRange(item.startTime, item.endTime, displayTimezone, use24Hour)
}

function itemTypeLabel(item: AccessibleScheduleItem): string {
  if (item.kind === 'event') {
    return item.isAllDay ? 'All-day event' : 'Event'
  }
  if (item.kind === 'block') {
    return item.isCompleted ? 'Completed time block' : 'Time block'
  }
  return `Suggested arc, ${Math.round(item.confidence * 100)} percent confidence`
}

export default function SectographAccessibleList({
  events,
  timeBlocks,
  ghostArcs,
  selectedDate,
  displayTimezone,
  use24Hour,
  showOffsets = false,
  onEventClick,
  onTimeBlockClick,
  onGhostArcClick,
}: SectographAccessibleListProps) {
  const items = useMemo(
    (): AccessibleScheduleItem[] => [
      ...events
        .filter(event => eventAppearsOnDay(event, selectedDate, displayTimezone))
        .map((event): AccessibleScheduleItem => ({
          kind: 'event',
          id: event.id,
          title: event.title,
          startTime: event.start_time,
          endTime: event.end_time,
          isAllDay: event.is_all_day,
          timezone: event.timezone,
          color: event.color,
        })),
      ...timeBlocks
        .filter(block => clipToCalendarDay(block.start_time, block.end_time, selectedDate, displayTimezone) !== null)
        .map((block): AccessibleScheduleItem => ({
          kind: 'block',
          id: block.id,
          title: block.title,
          startTime: block.start_time,
          endTime: block.end_time,
          isCompleted: block.is_completed,
          color: block.color,
        })),
      ...ghostArcs
        .filter((arc) => dateKeyAt(arc.suggested_start, displayTimezone) === selectedDate)
        .map((arc): AccessibleScheduleItem => ({
          kind: 'ghost',
          id: arc.id,
          title: arc.title,
          startTime: arc.suggested_start,
          endTime: arc.suggested_end,
          confidence: arc.confidence,
        })),
    ].sort((a, b) => itemStartValue(a) - itemStartValue(b) || a.title.localeCompare(b.title)),
    [displayTimezone, events, ghostArcs, selectedDate, timeBlocks],
  )

  if (items.length === 0) {
    return (
      <section className="mt-4 w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-3" aria-label="Sectograph schedule details">
        <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">Schedule details</h3>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">No scheduled items for this day.</p>
      </section>
    )
  }

  return (
    <section className="mt-4 w-full rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-3" aria-label="Sectograph schedule details">
      <h3 className="text-xs font-semibold uppercase tracking-[0.16em] text-[var(--text-muted)]">Schedule details</h3>
      <ol className="mt-3 space-y-2">
        {items.map((item) => {
          const color = item.kind === 'event' || item.kind === 'block' ? item.color : null
          const markerStyle = { backgroundColor: color ?? 'var(--accent-blue-bright)' }
          const body = (
            <>
              <span className="mt-1 h-2.5 w-2.5 flex-shrink-0 rounded-full" style={markerStyle} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-[var(--text-primary)]">{item.title}</span>
                <span className={`block text-xs text-[var(--text-muted)] ${showOffsets ? 'break-words' : 'truncate'}`}>
                  {itemTimeLabel(item, displayTimezone, use24Hour, showOffsets)} · {itemTypeLabel(item)}
                </span>
              </span>
            </>
          )

          if (item.kind === 'event' || (item.kind === 'block' && onTimeBlockClick)) {
            return (
              <li key={`${item.kind}:${item.id}:${item.startTime}`}>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-blue-bright)]"
                  onClick={() => item.kind === 'event' ? onEventClick(item.id, item.startTime) : onTimeBlockClick?.(item.id)}
                >
                  {body}
                </button>
              </li>
            )
          }

          if (item.kind === 'ghost' && onGhostArcClick) {
            return (
              <li key={`${item.kind}:${item.id}:${item.startTime}`}>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-blue-bright)]"
                  onClick={() => onGhostArcClick(item.id)}
                >
                  {body}
                </button>
              </li>
            )
          }

          return (
            <li key={`${item.kind}:${item.id}:${item.startTime}`} className="flex min-w-0 items-start gap-2 rounded-[var(--radius-sm)] px-2 py-1.5">
              {body}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
