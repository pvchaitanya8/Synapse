import React, { useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { format } from 'date-fns'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { calendarEventApi } from '../api/endpoints'
import type { CalendarStackParams } from '../navigation/AppNavigator'
import { useCalendarStore } from '../store/calendarStore'
import type { CalendarEvent } from '../types/workspace'

type Props = NativeStackScreenProps<CalendarStackParams, 'EventDetail'>

type EventDraft = {
  title: string
  startTime: string
  endTime: string
  isAllDay: boolean
  timezone: string
  location: string
  description: string
}

function getDeviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

function draftFromEvent(event: CalendarEvent): EventDraft {
  return {
    title: event.title,
    startTime: event.start_time,
    endTime: event.end_time,
    isAllDay: event.is_all_day,
    timezone: event.timezone || getDeviceTimeZone(),
    location: event.location ?? '',
    description: event.description ?? '',
  }
}

function formatEventTime(event: CalendarEvent): string {
  if (event.is_all_day) {
    return `${format(new Date(event.start_time), 'EEEE, MMM d')} all day`
  }
  return `${format(new Date(event.start_time), 'EEEE, MMM d HH:mm')} - ${format(new Date(event.end_time), 'HH:mm')}`
}

function parseInputTime(value: string): string | null {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return null
  }
  return parsed.toISOString()
}

export default function EventDetailScreen({ route, navigation }: Props) {
  const { eventId } = route.params
  const storeEvent = useCalendarStore((s) => s.events.find((item) => item.id === eventId) ?? null)
  const updateEvent = useCalendarStore((s) => s.updateEvent)
  const deleteEvent = useCalendarStore((s) => s.deleteEvent)
  const [event, setEvent] = useState<CalendarEvent | null>(storeEvent)
  const [draft, setDraft] = useState<EventDraft | null>(storeEvent ? draftFromEvent(storeEvent) : null)
  const [loading, setLoading] = useState(!storeEvent)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let isMounted = true
    setLoading(true)
    setLoadError(null)
    calendarEventApi
      .get(eventId)
      .then((data) => {
        if (!isMounted) return
        setEvent(data.event)
        setDraft(draftFromEvent(data.event))
      })
      .catch((error: unknown) => {
        if (!isMounted) return
        const message = error instanceof Error ? error.message : String(error)
        setLoadError(`Failed to load this event. ${message}`)
        setEvent(null)
        setDraft(null)
      })
      .finally(() => {
        if (isMounted) setLoading(false)
      })
    return () => {
      isMounted = false
    }
  }, [eventId, reloadNonce])

  const validationError = useMemo(() => {
    if (!draft) return 'Event not loaded.'
    if (!draft.title.trim()) return 'Title is required.'
    if (!draft.timezone.trim()) return 'Timezone is required.'
    const startIso = parseInputTime(draft.startTime)
    const endIso = parseInputTime(draft.endTime)
    if (!startIso || !endIso) return 'Start and end must be valid dates.'
    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) return 'End must be after start.'
    return null
  }, [draft])

  const handleSave = async () => {
    if (!draft || validationError) return
    const startTime = parseInputTime(draft.startTime)
    const endTime = parseInputTime(draft.endTime)
    if (!startTime || !endTime) return

    setSaving(true)
    try {
      const updated = await updateEvent(eventId, {
        title: draft.title.trim(),
        start_time: startTime,
        end_time: endTime,
        is_all_day: draft.isAllDay,
        timezone: draft.timezone.trim(),
        location: draft.location.trim() || null,
        description: draft.description.trim() || null,
      })
      setEvent(updated)
      setDraft(draftFromEvent(updated))
      navigation.setParams({ title: updated.title })
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = () => {
    Alert.alert('Delete Event', 'Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await deleteEvent(eventId)
          navigation.goBack()
        },
      },
    ])
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#6f7cf7" />
      </View>
    )
  }

  if (loadError || !event || !draft) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorTitle}>Event unavailable</Text>
        <Text style={styles.errorMessage}>{loadError ?? 'This event could not be loaded.'}</Text>
        <TouchableOpacity style={styles.retryBtn} onPress={() => setReloadNonce((value) => value + 1)}>
          <Text style={styles.retryBtnText}>Retry</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.label}>Title</Text>
      <TextInput
        value={draft.title}
        onChangeText={(title) => setDraft({ ...draft, title })}
        style={styles.input}
        placeholder="Event title"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.summary}>{formatEventTime(event)}</Text>

      <View style={styles.switchRow}>
        <View>
          <Text style={styles.switchLabel}>All day</Text>
          <Text style={styles.helpText}>Backend stores all-day events as local-midnight UTC bounds.</Text>
        </View>
        <Switch
          value={draft.isAllDay}
          onValueChange={(isAllDay) => setDraft({ ...draft, isAllDay })}
          trackColor={{ false: '#2a2d36', true: '#3f4bc0' }}
          thumbColor={draft.isAllDay ? '#ffffff' : '#c4c7cc'}
        />
      </View>

      <Text style={styles.label}>Start</Text>
      <TextInput
        value={draft.startTime}
        onChangeText={(startTime) => setDraft({ ...draft, startTime })}
        style={styles.input}
        autoCapitalize="none"
        placeholder="2026-05-17T09:00:00.000Z"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>End</Text>
      <TextInput
        value={draft.endTime}
        onChangeText={(endTime) => setDraft({ ...draft, endTime })}
        style={styles.input}
        autoCapitalize="none"
        placeholder="2026-05-17T10:00:00.000Z"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Timezone</Text>
      <TextInput
        value={draft.timezone}
        onChangeText={(timezone) => setDraft({ ...draft, timezone })}
        style={styles.input}
        autoCapitalize="none"
        placeholder={getDeviceTimeZone()}
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Location</Text>
      <TextInput
        value={draft.location}
        onChangeText={(location) => setDraft({ ...draft, location })}
        style={styles.input}
        placeholder="Location"
        placeholderTextColor="#8b8f96"
      />

      <Text style={styles.label}>Notes</Text>
      <TextInput
        value={draft.description}
        onChangeText={(description) => setDraft({ ...draft, description })}
        style={[styles.input, styles.multiline]}
        multiline
        placeholder="Notes"
        placeholderTextColor="#8b8f96"
      />

      {validationError ? <Text style={styles.error}>{validationError}</Text> : null}

      <TouchableOpacity
        style={[styles.saveBtn, validationError ? styles.disabledBtn : null]}
        disabled={Boolean(validationError) || saving}
        onPress={() => { void handleSave() }}
      >
        <Text style={styles.saveBtnText}>{saving ? 'Saving...' : 'Save changes'}</Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.deleteBtn} onPress={handleDelete}>
        <Text style={styles.deleteBtnText}>Delete Event</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0d0f12' },
  content: { padding: 20 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0d0f12' },
  errorTitle: { color: '#e8eaed', fontSize: 18, fontWeight: '700', marginBottom: 8 },
  errorMessage: { color: '#8b8f96', fontSize: 14, lineHeight: 20, maxWidth: 280, textAlign: 'center' },
  retryBtn: { marginTop: 16, borderRadius: 8, backgroundColor: '#6f7cf7', paddingHorizontal: 16, paddingVertical: 10 },
  retryBtnText: { color: '#ffffff', fontSize: 14, fontWeight: '700' },
  label: { color: '#8b8f96', fontSize: 12, fontWeight: '700', marginBottom: 6, marginTop: 12, textTransform: 'uppercase' },
  input: { borderWidth: 1, borderColor: '#2a2d36', borderRadius: 8, backgroundColor: '#1a1c23', color: '#e8eaed', fontSize: 15, paddingHorizontal: 12, paddingVertical: 10 },
  multiline: { minHeight: 110, textAlignVertical: 'top' },
  summary: { color: '#6f7cf7', fontSize: 14, marginTop: 12 },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderWidth: 1, borderColor: '#2a2d36', borderRadius: 8, backgroundColor: '#1a1c23', marginTop: 16, padding: 12, gap: 12 },
  switchLabel: { color: '#e8eaed', fontSize: 15, fontWeight: '600' },
  helpText: { color: '#8b8f96', fontSize: 12, marginTop: 3, maxWidth: 240 },
  error: { color: '#ff4444', fontSize: 13, marginTop: 12 },
  saveBtn: { marginTop: 20, paddingVertical: 12, paddingHorizontal: 20, borderRadius: 8, backgroundColor: '#6f7cf7', alignItems: 'center' },
  disabledBtn: { opacity: 0.45 },
  saveBtnText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  deleteBtn: { marginTop: 12, paddingVertical: 12, paddingHorizontal: 20, borderRadius: 8, backgroundColor: '#2a1215', alignItems: 'center' },
  deleteBtnText: { color: '#ff4444', fontSize: 15, fontWeight: '600' },
})
