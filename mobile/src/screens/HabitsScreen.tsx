import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useHabitStore } from '../store/habitStore'
import type { Habit, HabitCompletion, StreakResponse } from '../store/habitStore'

type Frequency = Habit['target_frequency']
type DayStatus = 'complete' | 'missed' | 'pending' | 'neutral'

type HabitForm = {
  name: string
  iconEmoji: string
  frequency: Frequency
  targetCount: string
  recurrenceRule: string
}

const COLORS = {
  bg: '#0d0f12',
  surface: '#171a21',
  surfaceAlt: '#20242d',
  border: '#2d3340',
  text: '#eef2f8',
  muted: '#9aa4b2',
  accent: '#6f7cf7',
  success: '#46d38a',
  warning: '#f0b75d',
  danger: '#ff5d5d',
  white: '#ffffff',
}

const FREQUENCY_LABELS: Record<Frequency, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  custom: 'Custom',
}

const FREQUENCIES: Frequency[] = ['daily', 'weekly', 'monthly', 'custom']

const EMPTY_FORM: HabitForm = {
  name: '',
  iconEmoji: '',
  frequency: 'daily',
  targetCount: '1',
  recurrenceRule: '',
}

const getDeviceTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'

const dateKeyInTimezone = (date: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  const values = parts.reduce<Record<string, string>>((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value
    return acc
  }, {})

  return `${values.year}-${values.month}-${values.day}`
}

const parseDateKey = (dateKey: string) => new Date(`${dateKey}T12:00:00Z`)

const toDateKey = (date: Date) => {
  const year = date.getUTCFullYear()
  const month = `${date.getUTCMonth() + 1}`.padStart(2, '0')
  const day = `${date.getUTCDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

const shiftDayKey = (dateKey: string, amount: number) => {
  const date = parseDateKey(dateKey)
  date.setUTCDate(date.getUTCDate() + amount)
  return toDateKey(date)
}

const compareDateKeys = (left: string, right: string) => left.localeCompare(right)

const monthPeriodKey = (dateKey: string) => dateKey.slice(0, 7)

const weekPeriodKey = (dateKey: string) => {
  const date = parseDateKey(dateKey)
  const dayOffset = (date.getUTCDay() + 6) % 7
  date.setUTCDate(date.getUTCDate() - dayOffset)
  return toDateKey(date)
}

const periodKeyForDate = (dateKey: string, frequency: Frequency) => {
  if (frequency === 'monthly') return monthPeriodKey(dateKey)
  if (frequency === 'weekly') return weekPeriodKey(dateKey)
  return dateKey
}

const activeCompletions = (completions: HabitCompletion[]) =>
  completions.filter((completion) => !completion.is_deleted)

const completionDateSet = (completions: HabitCompletion[]) =>
  new Set(activeCompletions(completions).map((completion) => completion.completed_date))

const countCompletionsInPeriod = (
  completions: HabitCompletion[],
  frequency: Frequency,
  todayKey: string
) => {
  const targetPeriod = periodKeyForDate(todayKey, frequency)
  return activeCompletions(completions).filter(
    (completion) => periodKeyForDate(completion.completed_date, frequency) === targetPeriod
  ).length
}

const getRecentDateKeys = (todayKey: string) =>
  Array.from({ length: 7 }, (_, index) => shiftDayKey(todayKey, index - 6))

const getDayStatus = (
  habit: Habit,
  dateKey: string,
  todayKey: string,
  completions: HabitCompletion[]
): DayStatus => {
  const dates = completionDateSet(completions)
  if (dates.has(dateKey)) return 'complete'
  if (habit.target_frequency === 'daily' && compareDateKeys(dateKey, todayKey) < 0) {
    return 'missed'
  }
  if (dateKey === todayKey) return 'pending'
  return 'neutral'
}

const getStreak = (habit: Habit, streak?: StreakResponse) => ({
  current: streak?.current_streak ?? habit.current_streak,
  longest: streak?.longest_streak ?? habit.longest_streak,
  total: streak?.total_completions ?? habit.total_completions,
  lastCompleted: streak?.last_completed_date ?? null,
})

const formatTarget = (habit: Habit) => {
  const unit = habit.target_count === 1 ? 'completion' : 'completions'
  return `${habit.target_count} ${unit} / ${FREQUENCY_LABELS[habit.target_frequency].toLowerCase()}`
}

const sanitizeTargetCount = (value: string) => {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1
}

export default function HabitsScreen() {
  const habits = useHabitStore((state) => state.habits)
  const completionsByHabitId = useHabitStore((state) => state.completionsByHabitId)
  const streaksByHabitId = useHabitStore((state) => state.streaksByHabitId)
  const loadingHabitDetails = useHabitStore((state) => state.loadingHabitDetails)
  const isLoading = useHabitStore((state) => state.isLoading)
  const error = useHabitStore((state) => state.error)
  const loadHabits = useHabitStore((state) => state.loadHabits)
  const loadHabitDetails = useHabitStore((state) => state.loadHabitDetails)
  const createHabit = useHabitStore((state) => state.createHabit)
  const updateHabit = useHabitStore((state) => state.updateHabit)
  const completeHabit = useHabitStore((state) => state.completeHabit)
  const deleteHabit = useHabitStore((state) => state.deleteHabit)

  const [refreshing, setRefreshing] = useState(false)
  const [formVisible, setFormVisible] = useState(false)
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null)
  const [form, setForm] = useState<HabitForm>(EMPTY_FORM)
  const [submitting, setSubmitting] = useState(false)
  const [completingId, setCompletingId] = useState<string | null>(null)

  const activeHabits = useMemo(
    () => habits.filter((habit) => !habit.is_deleted),
    [habits]
  )

  useEffect(() => {
    void loadHabits()
  }, [loadHabits])

  useEffect(() => {
    activeHabits.forEach((habit) => {
      if (!completionsByHabitId[habit.id] || !streaksByHabitId[habit.id]) {
        void loadHabitDetails(habit.id)
      }
    })
  }, [activeHabits, completionsByHabitId, loadHabitDetails, streaksByHabitId])

  const resetForm = useCallback(() => {
    setForm(EMPTY_FORM)
    setEditingHabitId(null)
    setFormVisible(false)
  }, [])

  const startCreate = useCallback(() => {
    setForm(EMPTY_FORM)
    setEditingHabitId(null)
    setFormVisible(true)
  }, [])

  const startEdit = useCallback((habit: Habit) => {
    setForm({
      name: habit.name,
      iconEmoji: habit.icon_emoji ?? '',
      frequency: habit.target_frequency,
      targetCount: String(habit.target_count),
      recurrenceRule: habit.recurrence_rule ?? '',
    })
    setEditingHabitId(habit.id)
    setFormVisible(true)
  }, [])

  const onRefresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await loadHabits()
      await Promise.all(activeHabits.map((habit) => loadHabitDetails(habit.id)))
    } finally {
      setRefreshing(false)
    }
  }, [activeHabits, loadHabitDetails, loadHabits])

  const handleSubmit = useCallback(async () => {
    const name = form.name.trim()
    if (!name) return

    const targetCount = sanitizeTargetCount(form.targetCount)
    const recurrenceRule = form.frequency === 'custom'
      ? form.recurrenceRule.trim() || null
      : null

    setSubmitting(true)
    try {
      const payload = {
        name,
        icon_emoji: form.iconEmoji.trim() || null,
        target_frequency: form.frequency,
        target_count: targetCount,
        recurrence_rule: recurrenceRule,
        timezone: getDeviceTimeZone(),
      }

      if (editingHabitId) {
        await updateHabit(editingHabitId, payload)
      } else {
        await createHabit(payload)
      }
      resetForm()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to save habit'
      Alert.alert('Error', message)
    } finally {
      setSubmitting(false)
    }
  }, [createHabit, editingHabitId, form, resetForm, updateHabit])

  const handleComplete = useCallback(async (habit: Habit) => {
    setCompletingId(habit.id)
    try {
      await completeHabit(habit.id, { timezone: habit.timezone || getDeviceTimeZone() })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to complete habit'
      Alert.alert('Error', message)
    } finally {
      setCompletingId(null)
    }
  }, [completeHabit])

  const handleDelete = useCallback((habit: Habit) => {
    Alert.alert('Delete Habit', `Delete "${habit.name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteHabit(habit.id)
            if (editingHabitId === habit.id) resetForm()
          } catch {
            Alert.alert('Error', 'Failed to delete habit')
          }
        },
      },
    ])
  }, [deleteHabit, editingHabitId, resetForm])

  const renderForm = () => {
    if (!formVisible) return null

    return (
      <View style={styles.formPanel}>
        <Text style={styles.formTitle}>
          {editingHabitId ? 'Edit habit' : 'New habit'}
        </Text>
        <View style={styles.formRow}>
          <TextInput
            style={[styles.input, styles.iconInput]}
            placeholder="Icon"
            placeholderTextColor={COLORS.muted}
            value={form.iconEmoji}
            onChangeText={(iconEmoji) => setForm((current) => ({ ...current, iconEmoji }))}
            maxLength={4}
          />
          <TextInput
            style={styles.input}
            placeholder="Habit name"
            placeholderTextColor={COLORS.muted}
            value={form.name}
            onChangeText={(name) => setForm((current) => ({ ...current, name }))}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void handleSubmit()}
          />
        </View>

        <View style={styles.segmentRow}>
          {FREQUENCIES.map((frequency) => {
            const selected = form.frequency === frequency
            return (
              <TouchableOpacity
                key={frequency}
                style={[styles.segment, selected && styles.segmentSelected]}
                onPress={() => setForm((current) => ({ ...current, frequency }))}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                  {FREQUENCY_LABELS[frequency]}
                </Text>
              </TouchableOpacity>
            )
          })}
        </View>

        <View style={styles.formRow}>
          <View style={styles.targetField}>
            <Text style={styles.fieldLabel}>Target count</Text>
            <TextInput
              style={styles.input}
              value={form.targetCount}
              onChangeText={(targetCount) => setForm((current) => ({ ...current, targetCount }))}
              keyboardType="number-pad"
              placeholder="1"
              placeholderTextColor={COLORS.muted}
            />
          </View>
          {form.frequency === 'custom' ? (
            <View style={styles.ruleField}>
              <Text style={styles.fieldLabel}>Recurrence rule</Text>
              <TextInput
                style={styles.input}
                value={form.recurrenceRule}
                onChangeText={(recurrenceRule) => setForm((current) => ({ ...current, recurrenceRule }))}
                placeholder="RRULE:FREQ=..."
                placeholderTextColor={COLORS.muted}
                autoCapitalize="characters"
              />
            </View>
          ) : null}
        </View>

        <View style={styles.formActions}>
          <TouchableOpacity
            style={[styles.primaryButton, submitting && styles.disabledButton]}
            onPress={() => void handleSubmit()}
            disabled={submitting}
          >
            {submitting ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <Text style={styles.primaryButtonText}>
                {editingHabitId ? 'Save' : 'Add'}
              </Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryButton} onPress={resetForm}>
            <Text style={styles.secondaryButtonText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      </View>
    )
  }

  const renderHabitItem = useCallback(({ item }: { item: Habit }) => {
    const completions = completionsByHabitId[item.id] ?? []
    const streak = getStreak(item, streaksByHabitId[item.id])
    const timeZone = item.timezone || getDeviceTimeZone()
    const todayKey = dateKeyInTimezone(new Date(), timeZone)
    const todayCompleted = completionDateSet(completions).has(todayKey)
    const progressCount = countCompletionsInPeriod(
      completions,
      item.target_frequency,
      todayKey
    )
    const progressRatio = Math.min(progressCount / Math.max(item.target_count, 1), 1)
    const recentDays = getRecentDateKeys(todayKey)
    const isCompleting = completingId === item.id
    const isDetailLoading = loadingHabitDetails[item.id]

    return (
      <View style={styles.card}>
        <View style={styles.cardTopRow}>
          <TouchableOpacity
            style={[
              styles.completeButton,
              todayCompleted && styles.completeButtonDone,
              isCompleting && styles.disabledButton,
            ]}
            onPress={() => void handleComplete(item)}
            disabled={todayCompleted || isCompleting}
          >
            {isCompleting ? (
              <ActivityIndicator size="small" color={COLORS.white} />
            ) : (
              <Text style={[
                styles.completeButtonText,
                todayCompleted && styles.completeButtonTextDone,
              ]}>
                {todayCompleted ? 'Done' : 'Mark'}
              </Text>
            )}
          </TouchableOpacity>

          <View style={styles.habitTitleBlock}>
            <View style={styles.habitNameRow}>
              {item.icon_emoji ? <Text style={styles.habitEmoji}>{item.icon_emoji}</Text> : null}
              <Text style={styles.habitName} numberOfLines={2}>{item.name}</Text>
            </View>
            <Text style={styles.habitMeta}>
              {formatTarget(item)}
              {item.recurrence_rule ? ` · ${item.recurrence_rule}` : ''}
            </Text>
          </View>
        </View>

        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progressRatio * 100}%` }]} />
        </View>
        <Text style={styles.progressText}>
          {progressCount}/{item.target_count} this {FREQUENCY_LABELS[item.target_frequency].toLowerCase()} period
        </Text>

        <View style={styles.daysRow}>
          {recentDays.map((dateKey) => {
            const status = getDayStatus(item, dateKey, todayKey, completions)
            return (
              <View key={dateKey} style={styles.dayCell}>
                <View style={[styles.dayDot, styles[`${status}Day`]]} />
                <Text style={styles.dayLabel}>{dateKey.slice(8)}</Text>
              </View>
            )
          })}
        </View>

        <View style={styles.metricsRow}>
          <View style={styles.metric}>
            <Text style={styles.metricValue}>{streak.current}</Text>
            <Text style={styles.metricLabel}>Current</Text>
          </View>
          <View style={styles.metric}>
            <Text style={styles.metricValue}>{streak.longest}</Text>
            <Text style={styles.metricLabel}>Best</Text>
          </View>
          <View style={styles.metric}>
            <Text style={styles.metricValue}>{streak.total}</Text>
            <Text style={styles.metricLabel}>Total</Text>
          </View>
          <View style={styles.metricWide}>
            <Text style={styles.metricValueSmall}>
              {streak.lastCompleted ?? 'None'}
            </Text>
            <Text style={styles.metricLabel}>Last done</Text>
          </View>
        </View>

        <View style={styles.cardActions}>
          <Text style={styles.cacheText}>
            {isDetailLoading ? 'Syncing habit details...' : item.timezone}
          </Text>
          <View style={styles.actionButtons}>
            <TouchableOpacity style={styles.actionButton} onPress={() => startEdit(item)}>
              <Text style={styles.actionText}>Edit</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.actionButton} onPress={() => handleDelete(item)}>
              <Text style={styles.dangerText}>Delete</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    )
  }, [
    completingId,
    completionsByHabitId,
    handleComplete,
    handleDelete,
    loadingHabitDetails,
    startEdit,
    streaksByHabitId,
  ])

  const keyExtractor = useCallback((item: Habit) => item.id, [])

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.headerTitle}>Habits</Text>
          <Text style={styles.headerSubtitle}>Targets, streaks, and completion history</Text>
        </View>
        <TouchableOpacity style={styles.headerButton} onPress={startCreate}>
          <Text style={styles.headerButtonText}>Add</Text>
        </TouchableOpacity>
      </View>

      {error ? <Text style={styles.errorBanner}>{error}</Text> : null}
      {renderForm()}

      {isLoading && habits.length === 0 ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={COLORS.accent} />
          <Text style={styles.loadingText}>Loading habits...</Text>
        </View>
      ) : (
        <FlatList
          data={activeHabits}
          keyExtractor={keyExtractor}
          renderItem={renderHabitItem}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={COLORS.accent}
            />
          }
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Text style={styles.emptyTitle}>No habits yet</Text>
              <Text style={styles.emptySubtitle}>Create a habit to start tracking streaks.</Text>
            </View>
          }
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  header: {
    alignItems: 'center',
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: 16,
    paddingTop: 56,
  },
  headerTitle: { color: COLORS.text, fontSize: 22, fontWeight: '700' },
  headerSubtitle: { color: COLORS.muted, fontSize: 12, marginTop: 3 },
  headerButton: {
    backgroundColor: COLORS.accent,
    borderRadius: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  headerButtonText: { color: COLORS.white, fontSize: 14, fontWeight: '700' },
  errorBanner: {
    backgroundColor: COLORS.surface,
    color: COLORS.danger,
    fontSize: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  formPanel: {
    backgroundColor: COLORS.surface,
    borderBottomColor: COLORS.border,
    borderBottomWidth: 1,
    gap: 12,
    padding: 16,
  },
  formTitle: { color: COLORS.text, fontSize: 16, fontWeight: '700' },
  formRow: { flexDirection: 'row', gap: 10 },
  input: {
    backgroundColor: COLORS.bg,
    borderColor: COLORS.border,
    borderRadius: 6,
    borderWidth: 1,
    color: COLORS.text,
    flex: 1,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  iconInput: { flex: 0, minWidth: 72, textAlign: 'center' },
  segmentRow: { flexDirection: 'row', gap: 8 },
  segment: {
    borderColor: COLORS.border,
    borderRadius: 6,
    borderWidth: 1,
    flex: 1,
    paddingVertical: 9,
  },
  segmentSelected: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  segmentText: { color: COLORS.muted, fontSize: 12, fontWeight: '700', textAlign: 'center' },
  segmentTextSelected: { color: COLORS.white },
  targetField: { flex: 0.35, gap: 5 },
  ruleField: { flex: 0.65, gap: 5 },
  fieldLabel: { color: COLORS.muted, fontSize: 11, fontWeight: '700' },
  formActions: { flexDirection: 'row', gap: 10 },
  primaryButton: {
    alignItems: 'center',
    backgroundColor: COLORS.accent,
    borderRadius: 6,
    flex: 1,
    justifyContent: 'center',
    paddingVertical: 11,
  },
  primaryButtonText: { color: COLORS.white, fontSize: 14, fontWeight: '700' },
  secondaryButton: {
    alignItems: 'center',
    borderColor: COLORS.border,
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  secondaryButtonText: { color: COLORS.muted, fontSize: 14, fontWeight: '700' },
  disabledButton: { opacity: 0.6 },
  loadingContainer: {
    alignItems: 'center',
    flex: 1,
    gap: 12,
    justifyContent: 'center',
  },
  loadingText: { color: COLORS.muted, fontSize: 14 },
  listContent: { padding: 16, paddingBottom: 32 },
  card: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.border,
    borderRadius: 8,
    borderWidth: 1,
    gap: 12,
    marginBottom: 12,
    padding: 14,
  },
  cardTopRow: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  completeButton: {
    alignItems: 'center',
    borderColor: COLORS.accent,
    borderRadius: 6,
    borderWidth: 1,
    minWidth: 62,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  completeButtonDone: {
    backgroundColor: COLORS.success,
    borderColor: COLORS.success,
  },
  completeButtonText: { color: COLORS.accent, fontSize: 12, fontWeight: '800' },
  completeButtonTextDone: { color: COLORS.bg },
  habitTitleBlock: { flex: 1 },
  habitNameRow: { alignItems: 'center', flexDirection: 'row', gap: 7 },
  habitEmoji: { fontSize: 18 },
  habitName: { color: COLORS.text, flex: 1, fontSize: 16, fontWeight: '700' },
  habitMeta: { color: COLORS.muted, fontSize: 12, marginTop: 3 },
  progressTrack: {
    backgroundColor: COLORS.surfaceAlt,
    borderRadius: 4,
    height: 7,
    overflow: 'hidden',
  },
  progressFill: {
    backgroundColor: COLORS.accent,
    borderRadius: 4,
    height: 7,
  },
  progressText: { color: COLORS.muted, fontSize: 12 },
  daysRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  dayCell: { alignItems: 'center', gap: 4, width: 34 },
  dayDot: {
    borderRadius: 5,
    height: 18,
    width: 18,
  },
  completeDay: { backgroundColor: COLORS.success },
  missedDay: { backgroundColor: COLORS.danger },
  pendingDay: { backgroundColor: COLORS.warning },
  neutralDay: { backgroundColor: COLORS.surfaceAlt },
  dayLabel: { color: COLORS.muted, fontSize: 10 },
  metricsRow: {
    backgroundColor: COLORS.bg,
    borderRadius: 6,
    flexDirection: 'row',
    paddingVertical: 10,
  },
  metric: {
    alignItems: 'center',
    borderRightColor: COLORS.border,
    borderRightWidth: 1,
    flex: 1,
  },
  metricWide: { alignItems: 'center', flex: 1.5 },
  metricValue: { color: COLORS.text, fontSize: 17, fontWeight: '800' },
  metricValueSmall: { color: COLORS.text, fontSize: 12, fontWeight: '800' },
  metricLabel: { color: COLORS.muted, fontSize: 10, marginTop: 3 },
  cardActions: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  cacheText: { color: COLORS.muted, flex: 1, fontSize: 11 },
  actionButtons: { flexDirection: 'row', gap: 8 },
  actionButton: {
    borderColor: COLORS.border,
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  actionText: { color: COLORS.text, fontSize: 12, fontWeight: '700' },
  dangerText: { color: COLORS.danger, fontSize: 12, fontWeight: '700' },
  emptyContainer: {
    alignItems: 'center',
    gap: 8,
    justifyContent: 'center',
    paddingTop: 80,
  },
  emptyTitle: { color: COLORS.text, fontSize: 18, fontWeight: '700' },
  emptySubtitle: { color: COLORS.muted, fontSize: 14, textAlign: 'center' },
})
