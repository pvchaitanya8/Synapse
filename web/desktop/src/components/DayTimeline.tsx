import { useEffect, useMemo, useRef, useState } from 'react'
import type { CalendarEvent, TimeBlock } from '../types/workspace'
import { formatTimeRange } from '../utils/calendarTimeFormat'

interface DayTimelineProps {
  events: CalendarEvent[]
  timeBlocks: TimeBlock[]
  selectedDate: string
  onEventClick: (eventId: string) => void
  onTimeBlockToggle: (blockId: string) => void
}

const HOUR_HEIGHT = 60
const TOTAL_HEIGHT = HOUR_HEIGHT * 24
const LANE_GAP_PX = 4

function timeToPixelOffset(isoTime: string): number {
  const date = new Date(isoTime)
  return date.getHours() * HOUR_HEIGHT + (date.getMinutes() / 60) * HOUR_HEIGHT
}

function durationToPixelHeight(startIso: string, endIso: string): number {
  const startMs = new Date(startIso).getTime()
  const endMs = new Date(endIso).getTime()
  const durationMinutes = (endMs - startMs) / 60_000
  return Math.max((durationMinutes / 60) * HOUR_HEIGHT, 20)
}

function formatHourLabel(hour: number): string {
  if (hour === 0) {
    return '12 AM'
  }
  if (hour === 12) {
    return '12 PM'
  }
  if (hour < 12) {
    return `${hour} AM`
  }
  return `${hour - 12} PM`
}

type TimelineItem =
  | {
      kind: 'event'
      id: string
      start_time: string
      end_time: string
      event: CalendarEvent
    }
  | {
      kind: 'block'
      id: string
      start_time: string
      end_time: string
      block: TimeBlock
    }

type TimelineLayoutItem = {
  item: TimelineItem
  key: string
  lane: number
  laneCount: number
}

function layoutOverlappingItems(items: TimelineItem[]): TimelineLayoutItem[] {
  const sorted = items
    .map((item, index) => {
      const startMs = new Date(item.start_time).getTime()
      const endMs = Math.max(new Date(item.end_time).getTime(), startMs + 60_000)
      return { item, index, startMs, endMs }
    })
    .filter((entry) => Number.isFinite(entry.startMs) && Number.isFinite(entry.endMs))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.item.id.localeCompare(b.item.id))

  const laidOut: TimelineLayoutItem[] = []
  let active: Array<{ lane: number; endMs: number }> = []
  let cluster: TimelineLayoutItem[] = []
  let clusterMaxLane = 0

  const finalizeCluster = () => {
    const laneCount = clusterMaxLane + 1
    cluster.forEach((entry) => {
      entry.laneCount = laneCount
    })
    cluster = []
    clusterMaxLane = 0
  }

  sorted.forEach((entry) => {
    active = active.filter((activeEntry) => activeEntry.endMs > entry.startMs)
    if (active.length === 0 && cluster.length > 0) {
      finalizeCluster()
    }

    const usedLanes = new Set(active.map((activeEntry) => activeEntry.lane))
    let lane = 0
    while (usedLanes.has(lane)) {
      lane += 1
    }

    const layoutItem: TimelineLayoutItem = {
      item: entry.item,
      key: `${entry.item.kind}:${entry.item.id}:${entry.item.start_time}:${entry.index}`,
      lane,
      laneCount: 1,
    }

    active.push({ lane, endMs: entry.endMs })
    cluster.push(layoutItem)
    clusterMaxLane = Math.max(clusterMaxLane, lane)
    laidOut.push(layoutItem)
  })

  if (cluster.length > 0) {
    finalizeCluster()
  }

  return laidOut
}

function laneStyle(lane: number, laneCount: number): { marginLeft: string; width: string } {
  const safeLaneCount = Math.max(1, laneCount)
  const laneWidth = 100 / safeLaneCount
  const gap = safeLaneCount > 1 ? LANE_GAP_PX : 0
  return {
    marginLeft: `${lane * laneWidth}%`,
    width: `calc(${laneWidth}% - ${gap}px)`,
  }
}

export default function DayTimeline({ events, timeBlocks, selectedDate, onEventClick, onTimeBlockToggle }: DayTimelineProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const [now, setNow] = useState(new Date())

  const timedEvents = useMemo(
    () => events.filter((event) => !event.is_all_day && event.start_time.startsWith(selectedDate)),
    [events, selectedDate],
  )
  const dateBlocks = useMemo(
    () => timeBlocks.filter((block) => block.start_time.startsWith(selectedDate)),
    [timeBlocks, selectedDate],
  )
  const layoutItems = useMemo(
    () => layoutOverlappingItems([
      ...timedEvents.map((event): TimelineItem => ({
        kind: 'event',
        id: event.id,
        start_time: event.start_time,
        end_time: event.end_time,
        event,
      })),
      ...dateBlocks.map((block): TimelineItem => ({
        kind: 'block',
        id: block.id,
        start_time: block.start_time,
        end_time: block.end_time,
        block,
      })),
    ]),
    [dateBlocks, timedEvents],
  )
  const isToday = selectedDate === (new Date().toISOString().split('T')[0] ?? '')

  useEffect(() => {
    if (!scrollContainerRef.current) {
      return
    }
    const currentHour = new Date().getHours()
    const scrollTarget = Math.max(0, (currentHour - 2) * HOUR_HEIGHT)
    scrollContainerRef.current.scrollTop = scrollTarget
  }, [selectedDate])

  useEffect(() => {
    const interval = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(interval)
  }, [])

  return (
    <div className="flex h-full flex-col">
      <div ref={scrollContainerRef} className="relative flex-1 overflow-y-auto">
        <div style={{ height: TOTAL_HEIGHT }} className="relative">
          {Array.from({ length: 24 }, (_, hour) => (
            <div
              key={hour}
              className="absolute left-0 right-0 border-t border-[var(--border-subtle)]"
              style={{ top: hour * HOUR_HEIGHT }}
            >
              <span className="absolute -top-2.5 left-2 text-xs text-[var(--text-muted)]">{formatHourLabel(hour)}</span>
            </div>
          ))}

          {layoutItems.map((layoutItem) => {
            const { item } = layoutItem
            const sharedStyle = {
              top: timeToPixelOffset(item.start_time),
              height: durationToPixelHeight(item.start_time, item.end_time),
            }
            const itemLaneStyle = laneStyle(layoutItem.lane, layoutItem.laneCount)

            if (item.kind === 'event') {
              const { event } = item
              return (
                <div key={layoutItem.key} className="pointer-events-none absolute left-16 right-4" style={sharedStyle}>
                  <button
                    className="pointer-events-auto h-full min-w-0 cursor-pointer overflow-hidden rounded-[var(--radius-sm)] border-l-4 bg-[var(--bg-surface-2)] px-3 py-1.5 text-left transition-all hover:bg-[var(--bg-surface-3)]"
                    style={{
                      ...itemLaneStyle,
                      borderLeftColor: event.color ?? 'var(--accent-blue-bright)',
                      transition: 'all var(--transition-fast)',
                    }}
                    title={`${event.title} - ${formatTimeRange(event.start_time, event.end_time)}`}
                    onClick={() => onEventClick(event.id)}
                  >
                    <div className="truncate text-sm font-medium text-[var(--text-primary)]">{event.title}</div>
                    <div className="truncate text-xs text-[var(--text-muted)]">
                      {formatTimeRange(event.start_time, event.end_time)}
                    </div>
                  </button>
                </div>
              )
            }

            const { block } = item
            return (
              <div key={layoutItem.key} className="pointer-events-none absolute left-16 right-4" style={sharedStyle}>
                <div
                  className="pointer-events-auto h-full min-w-0 overflow-hidden rounded-[var(--radius-sm)] border border-dashed bg-[var(--bg-surface-1)] px-3 py-1.5 transition-all"
                  style={{
                    ...itemLaneStyle,
                    borderColor: block.color ?? 'var(--color-success)',
                    opacity: block.is_completed ? 0.5 : 1,
                    transition: 'all var(--transition-fast)',
                  }}
                  title={`${block.title} - ${formatTimeRange(block.start_time, block.end_time)}`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <button className="flex-shrink-0 text-sm text-[var(--text-secondary)]" onClick={() => onTimeBlockToggle(block.id)}>
                      {block.is_completed ? '[x]' : '[ ]'}
                    </button>
                    <span className={`truncate text-sm ${block.is_completed ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-secondary)]'}`}>
                      {block.title}
                    </span>
                  </div>
                </div>
              </div>
            )
          })}

          {isToday && (
            <div
              className="pointer-events-none absolute left-0 right-0 z-10"
              style={{ top: timeToPixelOffset(now.toISOString()) }}
            >
              <div className="flex items-center">
                <div className="h-2.5 w-2.5 rounded-full bg-[var(--color-danger)]" />
                <div className="h-0.5 flex-1 bg-[var(--color-danger)]" />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
