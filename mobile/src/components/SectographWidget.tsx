import React, { useMemo } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg'
import type { CalendarEvent, TimeBlock } from '../types/workspace'

type SectographWidgetProps = {
  events: CalendarEvent[]
  timeBlocks: TimeBlock[]
  selectedDate: string
  isLoading?: boolean
  error?: string | null
}

const SIZE = 220
const CENTER = SIZE / 2
const EVENT_OUTER_RADIUS = 94
const EVENT_INNER_RADIUS = 58
const BLOCK_OUTER_RADIUS = 106
const BLOCK_INNER_RADIUS = 98
const HAND_LENGTH = 52
const DEFAULT_EVENT_COLOR = '#6f7cf7'
const DEFAULT_BLOCK_COLOR = '#32d583'
const SURFACE_COLOR = '#151821'
const BORDER_COLOR = '#2a2d38'
const MUTED_TEXT_COLOR = '#8b8f96'
const PRIMARY_TEXT_COLOR = '#e8eaed'
const DANGER_COLOR = '#ff5c7a'

function dateKey(value: string): string {
  return value.slice(0, 10)
}

function timeToAngle(isoTime: string): number {
  const date = new Date(isoTime)
  return ((date.getHours() + date.getMinutes() / 60) / 24) * 360 - 90
}

function polarToCartesian(angleDeg: number, radius: number): { x: number; y: number } {
  const angleRad = (angleDeg * Math.PI) / 180
  return {
    x: CENTER + radius * Math.cos(angleRad),
    y: CENTER + radius * Math.sin(angleRad),
  }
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

function formatTime(value: string): string {
  return new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export default function SectographWidget({ events, timeBlocks, selectedDate, isLoading = false, error = null }: SectographWidgetProps) {
  const todayKey = new Date().toISOString().slice(0, 10)
  const isToday = selectedDate === todayKey

  const dayEvents = useMemo(
    () => events.filter((event) => dateKey(event.start_time) === selectedDate),
    [events, selectedDate],
  )
  const timedEvents = useMemo(
    () => dayEvents.filter((event) => !event.is_all_day),
    [dayEvents],
  )
  const allDayEvents = useMemo(
    () => dayEvents.filter((event) => event.is_all_day),
    [dayEvents],
  )
  const dayBlocks = useMemo(
    () => timeBlocks.filter((block) => dateKey(block.start_time) === selectedDate),
    [selectedDate, timeBlocks],
  )

  const nextItems = useMemo(
    () => [
      ...timedEvents.map((event) => ({
        id: event.id,
        title: event.title,
        startTime: event.start_time,
        endTime: event.end_time,
        color: event.color ?? DEFAULT_EVENT_COLOR,
      })),
      ...dayBlocks.map((block) => ({
        id: block.id,
        title: block.title,
        startTime: block.start_time,
        endTime: block.end_time,
        color: block.color ?? DEFAULT_BLOCK_COLOR,
      })),
    ].sort((a, b) => a.startTime.localeCompare(b.startTime)).slice(0, 3),
    [dayBlocks, timedEvents],
  )

  const now = new Date()
  const nowAngle = timeToAngle(now.toISOString())
  const handEnd = polarToCartesian(nowAngle, HAND_LENGTH)
  const isEmpty = !isLoading && !error && timedEvents.length === 0 && dayBlocks.length === 0 && allDayEvents.length === 0

  return (
    <View style={styles.card} accessibilityRole="summary" accessibilityLabel={`Sectograph for ${selectedDate}`}>
      <View style={styles.header}>
        <View>
          <Text style={styles.eyebrow}>Sectograph</Text>
          <Text style={styles.title}>{isToday ? 'Today' : selectedDate}</Text>
        </View>
        <Text style={styles.count}>{dayEvents.length + dayBlocks.length} items</Text>
      </View>

      <View style={styles.body}>
        <Svg width={SIZE} height={SIZE} accessibilityLabel="Circular day planner" accessibilityRole="image">
          <Circle cx={CENTER} cy={CENTER} r={EVENT_OUTER_RADIUS} fill={SURFACE_COLOR} stroke={BORDER_COLOR} strokeWidth={1} />
          {Array.from({ length: 24 }, (_, hour) => {
            const angle = (hour / 24) * 360 - 90
            const outer = polarToCartesian(angle, EVENT_OUTER_RADIUS)
            const inner = polarToCartesian(angle, hour % 6 === 0 ? EVENT_OUTER_RADIUS - 12 : EVENT_OUTER_RADIUS - 6)
            return (
              <Line
                key={hour}
                x1={outer.x}
                y1={outer.y}
                x2={inner.x}
                y2={inner.y}
                stroke={hour % 6 === 0 ? MUTED_TEXT_COLOR : BORDER_COLOR}
                strokeWidth={hour % 6 === 0 ? 1.4 : 1}
              />
            )
          })}

          {timedEvents.map((event, index) => (
            <Path
              key={`${event.id}:${event.start_time}:${index}`}
              d={arcPath(timeToAngle(event.start_time), timeToAngle(event.end_time), EVENT_OUTER_RADIUS, EVENT_INNER_RADIUS)}
              fill={event.color ?? DEFAULT_EVENT_COLOR}
              opacity={0.78}
              stroke={SURFACE_COLOR}
              strokeWidth={1}
            />
          ))}

          {dayBlocks.map((block, index) => (
            <Path
              key={`${block.id}:${block.start_time}:${index}`}
              d={arcPath(timeToAngle(block.start_time), timeToAngle(block.end_time), BLOCK_OUTER_RADIUS, BLOCK_INNER_RADIUS)}
              fill={block.color ?? DEFAULT_BLOCK_COLOR}
              opacity={block.is_completed ? 0.34 : 0.76}
              stroke={SURFACE_COLOR}
              strokeWidth={0.8}
            />
          ))}

          {isToday ? (
            <G>
              <Line x1={CENTER} y1={CENTER} x2={handEnd.x} y2={handEnd.y} stroke={DANGER_COLOR} strokeWidth={2} strokeLinecap="round" />
              <Circle cx={CENTER} cy={CENTER} r={4} fill={DANGER_COLOR} />
            </G>
          ) : null}

          {isLoading ? (
            <SvgText x={CENTER} y={CENTER + 4} fill={MUTED_TEXT_COLOR} fontSize={12} textAnchor="middle">
              Loading
            </SvgText>
          ) : null}
          {isEmpty ? (
            <SvgText x={CENTER} y={CENTER + 4} fill={MUTED_TEXT_COLOR} fontSize={12} textAnchor="middle">
              Open day
            </SvgText>
          ) : null}
          {error ? (
            <SvgText x={CENTER} y={CENTER + 4} fill={DANGER_COLOR} fontSize={12} textAnchor="middle">
              Sync issue
            </SvgText>
          ) : null}
        </Svg>

        <View style={styles.summary}>
          {allDayEvents.length > 0 ? (
            <Text style={styles.allDay}>{allDayEvents.length} all-day</Text>
          ) : null}
          {nextItems.length === 0 ? (
            <Text style={styles.emptyText}>{error ?? (isLoading ? 'Loading schedule...' : 'No events or time blocks for this day.')}</Text>
          ) : (
            nextItems.map((item) => (
              <View key={`${item.id}:${item.startTime}`} style={styles.row}>
                <View style={[styles.dot, { backgroundColor: item.color }]} />
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.rowTime}>{formatTime(item.startTime)} - {formatTime(item.endTime)}</Text>
                </View>
              </View>
            ))
          )}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    backgroundColor: '#151821',
    borderWidth: 1,
    borderColor: '#2a2d38',
    padding: 14,
    marginBottom: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  eyebrow: { color: '#8b8f96', fontSize: 11, letterSpacing: 1, textTransform: 'uppercase' },
  title: { color: PRIMARY_TEXT_COLOR, fontSize: 18, fontWeight: '700', marginTop: 2 },
  count: { color: '#6f7cf7', fontSize: 12, fontWeight: '700' },
  body: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  summary: { flex: 1, gap: 8 },
  allDay: { color: '#32d583', fontSize: 12, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  rowText: { flex: 1 },
  rowTitle: { color: PRIMARY_TEXT_COLOR, fontSize: 13, fontWeight: '600' },
  rowTime: { color: MUTED_TEXT_COLOR, fontSize: 11, marginTop: 2 },
  emptyText: { color: MUTED_TEXT_COLOR, fontSize: 12, lineHeight: 17 },
})
