import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { View, Text, FlatList, RefreshControl, TouchableOpacity, StyleSheet } from 'react-native'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useCalendarStore } from '../store/calendarStore'
import { format, startOfMonth, endOfMonth, addMonths, subMonths } from 'date-fns'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { CalendarStackParams } from '../navigation/AppNavigator'
import SectographWidget from '../components/SectographWidget'

type Props = NativeStackScreenProps<CalendarStackParams, 'CalendarMain'>

function getDeviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

function formatEventTime(startTime: string, endTime: string, isAllDay: boolean): string {
  if (isAllDay) {
    return `${format(new Date(startTime), 'MMM d')} all day`
  }
  return `${format(new Date(startTime), 'MMM d, HH:mm')} - ${format(new Date(endTime), 'HH:mm')}`
}

function defaultStartForDate(date: Date): string {
  const start = new Date(date)
  start.setHours(9, 0, 0, 0)
  return start.toISOString()
}

function defaultEndForDate(date: Date): string {
  const end = new Date(date)
  end.setHours(10, 0, 0, 0)
  return end.toISOString()
}

function monthWidgetDate(month: Date): string {
  const today = new Date()
  if (today.getFullYear() === month.getFullYear() && today.getMonth() === month.getMonth()) {
    return today.toISOString().slice(0, 10)
  }
  return startOfMonth(month).toISOString().slice(0, 10)
}

export default function CalendarScreen({ navigation }: Props) {
  const activeVaultId = useWorkspaceStore((s) => s.activeVaultId)
  const events = useCalendarStore((s) => s.events)
  const timeBlocks = useCalendarStore((s) => s.timeBlocks)
  const loadEvents = useCalendarStore((s) => s.loadEvents)
  const loadTimeBlocks = useCalendarStore((s) => s.loadTimeBlocks)
  const createEvent = useCalendarStore((s) => s.createEvent)
  const isLoading = useCalendarStore((s) => s.isLoading)
  const error = useCalendarStore((s) => s.error)
  const [currentMonth, setCurrentMonth] = useState(new Date())
  const [refreshing, setRefreshing] = useState(false)
  const widgetDate = useMemo(() => monthWidgetDate(currentMonth), [currentMonth])

  const loadMonth = useCallback(async () => {
    if (!activeVaultId) return
    const start = startOfMonth(currentMonth).toISOString()
    const end = endOfMonth(currentMonth).toISOString()
    await loadEvents(activeVaultId, start, end)
    await loadTimeBlocks(activeVaultId, widgetDate)
  }, [activeVaultId, currentMonth, loadEvents, loadTimeBlocks, widgetDate])

  useEffect(() => { void loadMonth().catch(() => undefined) }, [loadMonth])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadMonth()
    } catch {
      // Store already exposes the error for the toolbar and widget.
    } finally {
      setRefreshing(false)
    }
  }, [loadMonth])

  const sortedEvents = useMemo(
    () => [...events].sort((a, b) => a.start_time.localeCompare(b.start_time)),
    [events],
  )

  const handleCreateEvent = async () => {
    if (!activeVaultId) return
    const event = await createEvent(activeVaultId, {
      title: 'New event',
      start_time: defaultStartForDate(currentMonth),
      end_time: defaultEndForDate(currentMonth),
      timezone: getDeviceTimeZone(),
      is_all_day: false,
      location: null,
      description: null,
    })
    navigation.navigate('EventDetail', { eventId: event.id, title: event.title })
  }

  return (
    <View style={styles.container}>
      <View style={styles.monthNav}>
        <TouchableOpacity onPress={() => setCurrentMonth((m) => subMonths(m, 1))}>
          <Text style={styles.navBtn}>Prev</Text>
        </TouchableOpacity>
        <Text style={styles.monthLabel}>{format(currentMonth, 'MMMM yyyy')}</Text>
        <TouchableOpacity onPress={() => setCurrentMonth((m) => addMonths(m, 1))}>
          <Text style={styles.navBtn}>Next</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.toolbar}>
        <Text style={styles.toolbarText}>{isLoading ? 'Syncing calendar...' : error ?? `${sortedEvents.length} scheduled`}</Text>
        <TouchableOpacity style={styles.addButton} onPress={() => { void handleCreateEvent() }}>
          <Text style={styles.addButtonText}>Add event</Text>
        </TouchableOpacity>
      </View>
      <FlatList
        data={sortedEvents}
        keyExtractor={(item) => item.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#6f7cf7" />}
        contentContainerStyle={{ padding: 16 }}
        ListHeaderComponent={(
          <SectographWidget
            events={events}
            timeBlocks={timeBlocks}
            selectedDate={widgetDate}
            isLoading={isLoading || refreshing}
            error={error}
          />
        )}
        ListEmptyComponent={<Text style={styles.empty}>No events this month.</Text>}
        renderItem={({ item }) => (
          <TouchableOpacity
            style={styles.card}
            onPress={() => navigation.navigate('EventDetail', { eventId: item.id, title: item.title })}
          >
            <View style={[styles.colorBar, { backgroundColor: item.color ?? '#6f7cf7' }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.eventTitle}>{item.title}</Text>
              <Text style={styles.eventTime}>
                {formatEventTime(item.start_time, item.end_time, item.is_all_day)}
              </Text>
              <Text style={styles.eventMeta}>{item.timezone}</Text>
            </View>
          </TouchableOpacity>
        )}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  monthNav: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#1e2028' },
  navBtn: { color: '#6f7cf7', fontSize: 14, paddingHorizontal: 12, fontWeight: '600' },
  monthLabel: { color: '#e8eaed', fontSize: 17, fontWeight: '600' },
  toolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#1e2028' },
  toolbarText: { color: '#8b8f96', fontSize: 12 },
  addButton: { borderRadius: 8, backgroundColor: '#6f7cf7', paddingHorizontal: 12, paddingVertical: 8 },
  addButtonText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
  card: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#1a1c23', borderRadius: 8, padding: 12, marginBottom: 6, gap: 10 },
  colorBar: { width: 4, height: '100%', borderRadius: 2, minHeight: 36 },
  eventTitle: { color: '#e8eaed', fontSize: 15, fontWeight: '500' },
  eventTime: { color: '#8b8f96', fontSize: 12, marginTop: 2 },
  eventMeta: { color: '#6f7cf7', fontSize: 11, marginTop: 2 },
  empty: { color: '#8b8f96', fontSize: 14, textAlign: 'center', marginTop: 40 },
})
