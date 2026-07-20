import { memo, useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react'
import type { CalendarEvent, TimeBlock } from '../types/workspace'
import type { GhostArc } from '../types/synix'
import { formatTimeRange } from '../utils/calendarTimeFormat'
import SectographAccessibleList from './SectographAccessibleList'
import { useCalendarStore } from '../store/calendarStore'

interface SectographProps {
  events: CalendarEvent[]
  timeBlocks: TimeBlock[]
  ghostArcs?: GhostArc[]
  selectedDate: string
  use24Hour: boolean
  onEventClick: (eventId: string) => void
  onGhostArcClick?: (arcId: string) => void
}

const SVG_SIZE = 400
const CENTER = SVG_SIZE / 2
const OUTER_RADIUS = 170
const INNER_RADIUS = 105
const TIMEBLOCK_OUTER = OUTER_RADIUS + 22
const TIMEBLOCK_INNER = OUTER_RADIUS + 4
const GHOST_ARC_OUTER = TIMEBLOCK_OUTER + 20
const GHOST_ARC_INNER = TIMEBLOCK_OUTER + 2
const TICK_OUTER = OUTER_RADIUS
const TICK_INNER_MAJOR = OUTER_RADIUS - 12
const TICK_INNER_MINOR = OUTER_RADIUS - 6
const LABEL_RADIUS = OUTER_RADIUS - 24
const HAND_LENGTH = INNER_RADIUS - 10
const EVENT_LANE_GAP = 2
const TIMEBLOCK_LANE_GAP = 1

function timeToAngle(isoTime: string, use24Hour: boolean): number {
  const date = new Date(isoTime)
  const hours = date.getHours()
  const minutes = date.getMinutes()
  if (use24Hour) {
    return ((hours + minutes / 60) / 24) * 360 - 90
  }
  return ((hours % 12 + minutes / 60) / 12) * 360 - 90
}

function polarToCartesian(angleDeg: number, radius: number): { x: number; y: number } {
  const angleRad = (angleDeg * Math.PI) / 180
  return { x: CENTER + radius * Math.cos(angleRad), y: CENTER + radius * Math.sin(angleRad) }
}

function arcPath(startAngleDeg: number, endAngleDeg: number, outerR: number, innerR: number): string {
  let sweep = endAngleDeg - startAngleDeg
  if (sweep < 0) sweep += 360
  if (sweep > 360) sweep = 360
  const largeArc = sweep > 180 ? 1 : 0
  const outerStart = polarToCartesian(startAngleDeg, outerR)
  const outerEnd = polarToCartesian(startAngleDeg + sweep, outerR)
  const innerStart = polarToCartesian(startAngleDeg + sweep, innerR)
  const innerEnd = polarToCartesian(startAngleDeg, innerR)
  return [
    `M ${outerStart.x} ${outerStart.y}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${outerEnd.x} ${outerEnd.y}`,
    `L ${innerStart.x} ${innerStart.y}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${innerEnd.x} ${innerEnd.y}`,
    'Z',
  ].join(' ')
}

type Schedulable = {
  id: string
  start_time: string
  end_time: string
}

type ScheduledArcItem<T> = {
  item: T
  key: string
  lane: number
  laneCount: number
}

function layoutOverlappingArcs<T extends Schedulable>(items: T[]): ScheduledArcItem<T>[] {
  const sorted = items
    .map((item, index) => {
      const startMs = new Date(item.start_time).getTime()
      const endMs = Math.max(new Date(item.end_time).getTime(), startMs + 60_000)
      return { item, index, startMs, endMs }
    })
    .filter((entry) => Number.isFinite(entry.startMs) && Number.isFinite(entry.endMs))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.item.id.localeCompare(b.item.id))

  const laidOut: ScheduledArcItem<T>[] = []
  let active: Array<{ lane: number; endMs: number }> = []
  let cluster: ScheduledArcItem<T>[] = []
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

    const arcItem: ScheduledArcItem<T> = {
      item: entry.item,
      key: `${entry.item.id}:${entry.item.start_time}:${entry.index}`,
      lane,
      laneCount: 1,
    }

    active.push({ lane, endMs: entry.endMs })
    cluster.push(arcItem)
    clusterMaxLane = Math.max(clusterMaxLane, lane)
    laidOut.push(arcItem)
  })

  if (cluster.length > 0) {
    finalizeCluster()
  }

  return laidOut
}

function laneRadii(outerR: number, innerR: number, lane: number, laneCount: number, gap: number): { outer: number; inner: number } {
  const safeLaneCount = Math.max(1, laneCount)
  const totalGap = gap * Math.max(0, safeLaneCount - 1)
  const laneWidth = Math.max(1, (outerR - innerR - totalGap) / safeLaneCount)
  const outer = outerR - lane * (laneWidth + gap)
  return { outer, inner: outer - laneWidth }
}

function handleKeyboardActivate(event: KeyboardEvent<SVGPathElement>, activate: () => void) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    activate()
  }
}

const MAJOR_HOURS_24 = [0, 3, 6, 9, 12, 15, 18, 21]
const HOUR_LABELS_24 = ['12a', '3a', '6a', '9a', '12p', '3p', '6p', '9p']
const MAJOR_HOURS_12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const HOUR_LABELS_12 = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']

// ── Static layer ─────────────────────────────────────────────────────────────
// Clock face, tick marks, hour labels, event arcs, time-block arcs, ghost arcs.
// This layer is memoized: it only re-renders when events/blocks/date change,
// NOT on every 60-second needle tick.
type StaticLayerProps = {
  use24Hour: boolean
  titleId: string
  descriptionId: string
  timedEvents: ScheduledArcItem<CalendarEvent>[]
  dateBlocks: ScheduledArcItem<TimeBlock>[]
  ghostArcs: GhostArc[]
  onEventClick: (eventId: string) => void
  onGhostArcClick?: (arcId: string) => void
}

const SectographStaticLayer = memo(function SectographStaticLayer({
  use24Hour,
  titleId,
  descriptionId,
  timedEvents,
  dateBlocks,
  ghostArcs,
  onEventClick,
  onGhostArcClick,
}: StaticLayerProps) {
  return (
    <>
      <title id={titleId}>Sectograph day planner</title>
      <desc id={descriptionId}>Circular schedule view with selectable events and suggestions.</desc>
      {/* Clock face */}
      <circle
        cx={CENTER}
        cy={CENTER}
        r={OUTER_RADIUS}
        fill="var(--bg-surface-1)"
        stroke="var(--border-subtle)"
        strokeWidth={1}
      />

      {/* Tick marks + hour labels */}
      {use24Hour ? (
        <>
          {Array.from({ length: 24 }, (_, hour) => {
            const angle = (hour / 24) * 360 - 90
            const outerPoint = polarToCartesian(angle, TICK_OUTER)
            const isMajor = hour % 3 === 0
            const innerPoint = polarToCartesian(angle, isMajor ? TICK_INNER_MAJOR : TICK_INNER_MINOR)
            return (
              <line
                key={`24h-${hour}`}
                x1={outerPoint.x}
                y1={outerPoint.y}
                x2={innerPoint.x}
                y2={innerPoint.y}
                stroke={isMajor ? 'var(--text-muted)' : 'var(--border-subtle)'}
                strokeWidth={isMajor ? 1.5 : 1}
              />
            )
          })}
          {MAJOR_HOURS_24.map((hour, index) => {
            const angle = (hour / 24) * 360 - 90
            const point = polarToCartesian(angle, LABEL_RADIUS)
            return (
              <text
                key={`l24-${hour}`}
                x={point.x}
                y={point.y}
                fill="var(--text-muted)"
                fontSize={10}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {HOUR_LABELS_24[index]}
              </text>
            )
          })}
        </>
      ) : (
        <>
          {Array.from({ length: 60 }, (_, min) => {
            const angle = (min / 60) * 360 - 90
            const outerPoint = polarToCartesian(angle, TICK_OUTER)
            const isMajor = min % 5 === 0
            const innerPoint = polarToCartesian(angle, isMajor ? TICK_INNER_MAJOR : TICK_INNER_MINOR)
            return (
              <line
                key={`12h-min-${min}`}
                x1={outerPoint.x}
                y1={outerPoint.y}
                x2={innerPoint.x}
                y2={innerPoint.y}
                stroke={isMajor ? 'var(--text-muted)' : 'var(--border-subtle)'}
                strokeWidth={isMajor ? 1.5 : 1}
              />
            )
          })}
          {MAJOR_HOURS_12.map((hour, index) => {
            const angle = (hour / 12) * 360 - 90
            const point = polarToCartesian(angle, LABEL_RADIUS)
            return (
              <text
                key={`l12-${hour}`}
                x={point.x}
                y={point.y}
                fill="var(--text-muted)"
                fontSize={12}
                textAnchor="middle"
                dominantBaseline="central"
                fontWeight={500}
              >
                {HOUR_LABELS_12[index]}
              </text>
            )
          })}
        </>
      )}

      {/* Event arcs */}
      {timedEvents.map((eventArc) => {
        const event = eventArc.item
        const radii = laneRadii(OUTER_RADIUS, INNER_RADIUS, eventArc.lane, eventArc.laneCount, EVENT_LANE_GAP)
        return (
        <path
          key={eventArc.key}
          d={arcPath(timeToAngle(event.start_time, use24Hour), timeToAngle(event.end_time, use24Hour), radii.outer, radii.inner)}
          style={{ fill: event.color ?? 'var(--accent-blue-bright)', opacity: 0.78 }}
          stroke="var(--bg-surface-1)"
          strokeWidth={1}
          className="cursor-pointer transition-opacity hover:opacity-100 focus-visible:opacity-100"
          role="button"
          tabIndex={0}
          aria-label={`${event.title}, ${formatTimeRange(event.start_time, event.end_time)}`}
          onClick={() => onEventClick(event.id)}
          onKeyDown={(keyboardEvent) => handleKeyboardActivate(keyboardEvent, () => onEventClick(event.id))}
        >
          <title>{event.title} — {formatTimeRange(event.start_time, event.end_time)}</title>
        </path>
        )
      })}

      {/* Time-block arcs */}
      {dateBlocks.map((blockArc) => {
        const block = blockArc.item
        const radii = laneRadii(TIMEBLOCK_OUTER, TIMEBLOCK_INNER, blockArc.lane, blockArc.laneCount, TIMEBLOCK_LANE_GAP)
        return (
        <path
          key={blockArc.key}
          d={arcPath(timeToAngle(block.start_time, use24Hour), timeToAngle(block.end_time, use24Hour), radii.outer, radii.inner)}
          style={{ fill: block.color ?? 'var(--color-success)', opacity: block.is_completed ? 0.35 : 0.74 }}
          stroke="var(--bg-surface-1)"
          strokeWidth={0.75}
          aria-label={`${block.title}, ${formatTimeRange(block.start_time, block.end_time)}${block.is_completed ? ', completed' : ''}`}
          className="transition-opacity"
        >
          <title>{block.title}{block.is_completed ? ' ✓' : ''}</title>
        </path>
        )
      })}

      {/* Ghost arcs */}
      {ghostArcs.map((arc) => (
        <path
          key={arc.id}
          d={arcPath(
            timeToAngle(arc.suggested_start, use24Hour),
            timeToAngle(arc.suggested_end, use24Hour),
            GHOST_ARC_OUTER,
            GHOST_ARC_INNER,
          )}
          style={{ fill: 'color-mix(in srgb, var(--accent-blue-bright) 20%, transparent)' }}
          stroke="var(--accent-blue-bright)"
          strokeWidth={1}
          strokeDasharray="4 2"
          opacity={0.5}
          className="cursor-pointer transition-opacity hover:opacity-90 focus-visible:opacity-90"
          role={onGhostArcClick ? 'button' : 'img'}
          tabIndex={onGhostArcClick ? 0 : undefined}
          aria-label={`${arc.title}, suggested ${formatTimeRange(arc.suggested_start, arc.suggested_end)}, ${(arc.confidence * 100).toFixed(0)} percent confidence`}
          onClick={() => onGhostArcClick?.(arc.id)}
          onKeyDown={(keyboardEvent) => handleKeyboardActivate(keyboardEvent, () => onGhostArcClick?.(arc.id))}
        >
          <title>🤖 {arc.title} (confidence: {(arc.confidence * 100).toFixed(0)}%)</title>
        </path>
      ))}
    </>
  )
})

// ── Main component ────────────────────────────────────────────────────────────
// Re-renders every 60 s to update the needle; delegates everything else to
// SectographStaticLayer which is shielded by React.memo.
export default function Sectograph({
  events,
  timeBlocks,
  ghostArcs,
  selectedDate,
  use24Hour,
  onEventClick,
  onGhostArcClick,
}: SectographProps) {
  const titleId = useId()
  const descriptionId = useId()
  const [now, setNow] = useState(new Date())
  const isLoading = useCalendarStore((state) => state.isLoading)
  const error = useCalendarStore((state) => state.error)

  const selectedEvents = useMemo(
    () => events.filter((event) => event.start_time.startsWith(selectedDate)),
    [events, selectedDate],
  )
  const timedEvents = useMemo(
    () => layoutOverlappingArcs(selectedEvents.filter((event) => !event.is_all_day)),
    [selectedEvents],
  )
  const dateBlocks = useMemo(
    () => layoutOverlappingArcs(timeBlocks.filter((block) => block.start_time.startsWith(selectedDate))),
    [timeBlocks, selectedDate],
  )
  const visibleGhostArcs = useMemo(
    () => (ghostArcs ?? []).filter((arc) => arc.suggested_start.startsWith(selectedDate)),
    [ghostArcs, selectedDate],
  )
  const selectedDateIsToday = selectedDate === (new Date().toISOString().split('T')[0] ?? '')
  const hasVisibleSchedule = selectedEvents.length > 0 || dateBlocks.length > 0 || visibleGhostArcs.length > 0

  useEffect(() => {
    if (!selectedDateIsToday) {
      return undefined
    }

    const syncTimeoutId = window.setTimeout(() => setNow(new Date()), 0)
    if (document.documentElement.dataset.motion === 'reduce') {
      return () => window.clearTimeout(syncTimeoutId)
    }

    const intervalId = window.setInterval(() => setNow(new Date()), 60_000)
    return () => {
      window.clearTimeout(syncTimeoutId)
      window.clearInterval(intervalId)
    }
  }, [selectedDateIsToday])

  const nowAngle = timeToAngle(now.toISOString(), use24Hour)
  const handEnd = polarToCartesian(nowAngle, HAND_LENGTH)

  return (
    <div className="flex w-full max-w-[600px] flex-col items-center mx-auto">
      <svg
        viewBox="0 0 400 400"
        preserveAspectRatio="xMidYMid meet"
        className="aspect-square w-full"
        role="group"
        aria-labelledby={`${titleId} ${descriptionId}`}
        aria-busy={isLoading}
      >
        {/* Static layer — memoized, unaffected by timer ticks */}
        <SectographStaticLayer
          use24Hour={use24Hour}
          titleId={titleId}
          descriptionId={descriptionId}
          timedEvents={timedEvents}
          dateBlocks={dateBlocks}
          ghostArcs={visibleGhostArcs}
          onEventClick={onEventClick}
          onGhostArcClick={onGhostArcClick}
        />

        {!hasVisibleSchedule && !isLoading ? (
          <g aria-hidden="true">
            <circle cx={CENTER} cy={CENTER} r={INNER_RADIUS - 14} fill="var(--bg-surface-2)" stroke="var(--border-subtle)" strokeDasharray="5 5" />
            <text x={CENTER} y={CENTER - 8} fill="var(--text-secondary)" fontSize={14} textAnchor="middle" fontWeight={600}>
              Open day
            </text>
            <text x={CENTER} y={CENTER + 14} fill="var(--text-muted)" fontSize={11} textAnchor="middle">
              No scheduled arcs
            </text>
          </g>
        ) : null}

        {isLoading ? (
          <g aria-hidden="true">
            <circle cx={CENTER} cy={CENTER} r={INNER_RADIUS - 10} fill="var(--bg-surface-2)" stroke="var(--accent-blue-bright)" strokeDasharray="8 6" opacity={0.85} />
            <text x={CENTER} y={CENTER + 4} fill="var(--text-secondary)" fontSize={13} textAnchor="middle">
              Loading schedule
            </text>
          </g>
        ) : null}

        {selectedDateIsToday ? (
          <>
            <line
              x1={CENTER}
              y1={CENTER}
              x2={handEnd.x}
              y2={handEnd.y}
              stroke="var(--color-danger)"
              strokeWidth={2}
              strokeLinecap="round"
            />
            <circle cx={CENTER} cy={CENTER} r={4} fill="var(--color-danger)" />
            <circle cx={CENTER} cy={CENTER} r={3} fill="var(--bg-surface-2)" stroke="var(--border-subtle)" strokeWidth={1} />
          </>
        ) : null}
      </svg>
      {error ? (
        <div className="mt-3 w-full rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--color-danger)]" role="alert">
          {error}
        </div>
      ) : null}
      <SectographAccessibleList
        events={events}
        timeBlocks={timeBlocks}
        ghostArcs={ghostArcs ?? []}
        selectedDate={selectedDate}
        onEventClick={onEventClick}
        onGhostArcClick={onGhostArcClick}
      />
    </div>
  )
}
