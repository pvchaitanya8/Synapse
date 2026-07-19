import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import type { Habit, HabitCompletion } from '../types/workspace'
import { useAuthStore } from './authStore'
import { useNotificationStore } from './notificationStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'

type HabitFrequency = Habit['target_frequency']
type EffectiveFrequency = 'daily' | 'weekly' | 'monthly'
type PeriodCounts = Record<string, number>

type CreateHabitOptions = {
  iconEmoji?: string | null
  targetFrequency?: HabitFrequency
  targetCount?: number
  recurrenceRule?: string | null
  timezone?: string
  color?: string
}

type HabitUpdate = Partial<
  Pick<Habit, 'name' | 'icon_emoji' | 'target_frequency' | 'target_count' | 'recurrence_rule' | 'timezone' | 'color'>
>

type StreakSnapshot = {
  current_streak: number
  longest_streak: number
  total_completions: number
}

type HabitState = {
  habits: Habit[]
  completionsByHabitId: Record<string, HabitCompletion[]>
  completingHabitIds: Record<string, boolean>
  activeHabitId: string | null
  isLoading: boolean
  error: string | null

  loadHabits: (vaultId: string) => Promise<void>
  loadCompletions: (habitId: string) => Promise<void>
  setActiveHabitId: (habitId: string | null) => void
  clearError: () => void

  createHabit: (vaultId: string, name: string, options?: CreateHabitOptions) => Promise<Habit>
  updateHabit: (habitId: string, updates: HabitUpdate) => Promise<Habit>
  deleteHabit: (habitId: string) => Promise<void>
  completeHabit: (habitId: string, completedAt?: Date) => Promise<Habit>
}

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeTargetCount(value: number | undefined): number {
  if (value === undefined) return 1
  if (!Number.isFinite(value) || value < 1) {
    throw new Error('Habit target count must be greater than zero')
  }
  return Math.floor(value)
}

function assertValidTimezone(timezone: string): string {
  const trimmed = timezone.trim() || 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).format(new Date())
  } catch {
    throw new Error(`Invalid habit timezone: ${trimmed}`)
  }
  return trimmed
}

function resolveUserId(): string {
  const authUserId = useAuthStore.getState().user?.id
  if (authUserId) return authUserId

  const fallbackUserId = useWorkspaceStore.getState().vaults[0]?.user_id
  if (fallbackUserId) return fallbackUserId

  throw new Error('Cannot create habit without a resolved user id')
}

function localDateKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = parts.find((part) => part.type === 'year')?.value
  const month = parts.find((part) => part.type === 'month')?.value
  const day = parts.find((part) => part.type === 'day')?.value
  if (!year || !month || !day) {
    throw new Error('Unable to resolve habit completion date')
  }
  return `${year}-${month}-${day}`
}

function parseDateKey(day: string): Date {
  return new Date(`${day}T12:00:00.000Z`)
}

function shiftDay(day: string, delta: number): string {
  const date = parseDateKey(day)
  date.setUTCDate(date.getUTCDate() + delta)
  return date.toISOString().slice(0, 10)
}

function shiftMonth(period: string, delta: number): string {
  const [yearText, monthText] = period.split('-')
  const year = Number(yearText)
  const month = Number(monthText)
  const absoluteMonth = year * 12 + (month - 1) + delta
  const nextYear = Math.floor(absoluteMonth / 12)
  const nextMonth = (absoluteMonth % 12) + 1
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`
}

function isoWeekPeriod(day: string): string {
  const date = parseDateKey(day)
  const dayNumber = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - dayNumber)
  const isoYear = date.getUTCFullYear()
  const yearStart = new Date(Date.UTC(isoYear, 0, 1))
  const week = Math.ceil(((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${String(isoYear).padStart(4, '0')}-W${String(week).padStart(2, '0')}`
}

function shiftWeek(period: string, delta: number): string {
  const [yearText, weekText] = period.split('-W')
  const isoYear = Number(yearText)
  const isoWeek = Number(weekText)
  const janFourth = new Date(Date.UTC(isoYear, 0, 4))
  const janFourthDay = janFourth.getUTCDay() || 7
  const monday = new Date(janFourth)
  monday.setUTCDate(janFourth.getUTCDate() - janFourthDay + 1 + (isoWeek - 1 + delta) * 7)
  return isoWeekPeriod(monday.toISOString().slice(0, 10))
}

function effectiveFrequency(habit: Pick<Habit, 'target_frequency' | 'recurrence_rule'>): EffectiveFrequency {
  if (habit.target_frequency !== 'custom') {
    return habit.target_frequency === 'monthly' ? 'monthly' : habit.target_frequency === 'weekly' ? 'weekly' : 'daily'
  }

  const freq = habit.recurrence_rule
    ?.split(';')
    .map((part) => part.split('='))
    .find(([key]) => key?.trim().toUpperCase() === 'FREQ')?.[1]
    ?.trim()
    .toUpperCase()

  if (freq === 'MONTHLY') return 'monthly'
  if (freq === 'WEEKLY') return 'weekly'
  return 'daily'
}

function periodKeyForDay(day: string, frequency: EffectiveFrequency): string {
  if (frequency === 'weekly') return isoWeekPeriod(day)
  if (frequency === 'monthly') return day.slice(0, 7)
  return day
}

function previousPeriod(period: string, frequency: EffectiveFrequency): string {
  if (frequency === 'weekly') return shiftWeek(period, -1)
  if (frequency === 'monthly') return shiftMonth(period, -1)
  return shiftDay(period, -1)
}

function sortedPeriods(periods: Iterable<string>, frequency: EffectiveFrequency): string[] {
  if (frequency === 'weekly') {
    return [...periods].sort((left, right) => {
      const [leftYear, leftWeek] = left.split('-W').map(Number)
      const [rightYear, rightWeek] = right.split('-W').map(Number)
      return leftYear === rightYear ? leftWeek - rightWeek : leftYear - rightYear
    })
  }
  return [...periods].sort((left, right) => left.localeCompare(right))
}

function successfulPeriods(habit: Habit, completions: HabitCompletion[]): Set<string> {
  const frequency = effectiveFrequency(habit)
  const completedDates = new Set(
    completions.filter((completion) => !completion.is_deleted).map((completion) => completion.completed_date),
  )

  if (frequency === 'daily') {
    return completedDates
  }

  const counts = [...completedDates].reduce<PeriodCounts>((acc, day) => {
    const period = periodKeyForDay(day, frequency)
    acc[period] = (acc[period] ?? 0) + 1
    return acc
  }, {})

  return new Set(Object.entries(counts).filter(([, count]) => count >= habit.target_count).map(([period]) => period))
}

function calculateStreakSnapshot(habit: Habit, completions: HabitCompletion[], asOfDay: string): StreakSnapshot {
  const frequency = effectiveFrequency(habit)
  const successes = successfulPeriods(habit, completions)
  const currentPeriod = periodKeyForDay(asOfDay, frequency)
  let anchor = successes.has(currentPeriod) ? currentPeriod : previousPeriod(currentPeriod, frequency)

  let currentStreak = 0
  while (successes.has(anchor)) {
    currentStreak += 1
    anchor = previousPeriod(anchor, frequency)
  }

  let longestStreak = 0
  let runningStreak = 0
  let previous: string | null = null
  for (const period of sortedPeriods(successes, frequency)) {
    runningStreak = previous && previousPeriod(period, frequency) === previous ? runningStreak + 1 : 1
    longestStreak = Math.max(longestStreak, runningStreak)
    previous = period
  }

  const totalCompletions = new Set(
    completions.filter((completion) => !completion.is_deleted).map((completion) => completion.completed_date),
  ).size

  return {
    current_streak: currentStreak,
    longest_streak: longestStreak,
    total_completions: totalCompletions,
  }
}

function normalizeHabit(habit: Habit): Habit {
  return {
    ...habit,
    timezone: habit.timezone || 'UTC',
    target_frequency: habit.target_frequency || 'daily',
    target_count: normalizeTargetCount(habit.target_count),
    recurrence_rule: habit.recurrence_rule ?? null,
    icon_emoji: habit.icon_emoji ?? null,
    color: habit.color || 'default',
  }
}

export const useHabitStore = create<HabitState>((set, get) => ({
  habits: [],
  completionsByHabitId: {},
  completingHabitIds: {},
  activeHabitId: null,
  isLoading: false,
  error: null,

  clearError: () => set({ error: null }),

  setActiveHabitId: (habitId) => set({ activeHabitId: habitId }),

  loadHabits: async (vaultId) => {
    set({ isLoading: true, error: null })
    try {
      const habits = ((await invoke('get_habits', { vaultId: vaultId })) as Habit[]).map(normalizeHabit)
      set({ habits, isLoading: false })
    } catch (error) {
      set({ isLoading: false, error: String(error) })
      throw error
    }
  },

  loadCompletions: async (habitId) => {
    const completions = (await invoke('get_habit_completions', { habitId: habitId })) as HabitCompletion[]
    set((state) => ({
      completionsByHabitId: {
        ...state.completionsByHabitId,
        [habitId]: completions,
      },
    }))
  },

  createHabit: async (vaultId, name, options = {}) => {
    const previousState = get()
    const timestamp = nowIso()
    const timezone = assertValidTimezone(options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC')
    const habit: Habit = normalizeHabit({
      id: crypto.randomUUID(),
      user_id: resolveUserId(),
      vault_id: vaultId,
      name: name.trim(),
      icon_emoji: options.iconEmoji ?? null,
      target_frequency: options.targetFrequency ?? 'daily',
      target_count: normalizeTargetCount(options.targetCount),
      recurrence_rule: options.recurrenceRule ?? null,
      timezone,
      current_streak: 0,
      longest_streak: 0,
      total_completions: 0,
      color: options.color ?? 'default',
      hlc_timestamp: generateHlc(),
      is_deleted: false,
      created_at: timestamp,
      updated_at: timestamp,
    })

    if (!habit.name) {
      throw new Error('Habit name is required')
    }

    set({ habits: [...previousState.habits, habit], error: null })
    try {
      await invoke('create_habit', { habit })
      return habit
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  updateHabit: async (habitId, updates) => {
    const previousState = get()
    const existing = previousState.habits.find((habit) => habit.id === habitId)
    if (!existing) {
      throw new Error(`Habit ${habitId} not found`)
    }

    const nextTimezone = updates.timezone === undefined ? existing.timezone : assertValidTimezone(updates.timezone)
    const habit: Habit = normalizeHabit({
      ...existing,
      ...updates,
      timezone: nextTimezone,
      target_count: normalizeTargetCount(updates.target_count ?? existing.target_count),
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    })

    set({
      habits: previousState.habits.map((item) => (item.id === habit.id ? habit : item)),
      error: null,
    })

    try {
      await invoke('update_habit', { habit })
      return habit
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  deleteHabit: async (habitId) => {
    const previousState = get()
    const hlc = generateHlc()
    const completionsByHabitId = { ...previousState.completionsByHabitId }
    delete completionsByHabitId[habitId]
    set({
      habits: previousState.habits.filter((habit) => habit.id !== habitId),
      completionsByHabitId,
      activeHabitId: previousState.activeHabitId === habitId ? null : previousState.activeHabitId,
      error: null,
    })

    try {
      await invoke('delete_habit', { habitId: habitId, hlc })
    } catch (error) {
      set(previousState)
      throw error
    }
  },

  completeHabit: async (habitId, completedAt = new Date()) => {
    const previousState = get()
    if (previousState.completingHabitIds[habitId]) {
      throw new Error('Habit completion is already in progress')
    }

    set({
      completingHabitIds: {
        ...previousState.completingHabitIds,
        [habitId]: true,
      },
    })

    const existing = previousState.habits.find((habit) => habit.id === habitId)
    if (!existing) {
      set({
        completingHabitIds: {
          ...previousState.completingHabitIds,
          [habitId]: false,
        },
      })
      throw new Error(`Habit ${habitId} not found`)
    }

    try {
      const habit = normalizeHabit(existing)
      const completedDate = localDateKey(completedAt, habit.timezone)
      const knownCompletions = previousState.completionsByHabitId[habitId]
        ?? ((await invoke('get_habit_completions', { habitId: habitId })) as HabitCompletion[])

      if (knownCompletions.some((completion) => !completion.is_deleted && completion.completed_date === completedDate)) {
        throw new Error('Habit already has a completion for this local day')
      }

      const timestamp = nowIso()
      const frequency = effectiveFrequency(habit)
      const completion: HabitCompletion = {
        id: crypto.randomUUID(),
        habit_id: habit.id,
        user_id: habit.user_id,
        completed_date: completedDate,
        completed_at: completedAt.toISOString(),
        timezone: habit.timezone,
        period_key: periodKeyForDay(completedDate, frequency),
        hlc_timestamp: generateHlc(),
        is_deleted: false,
        created_at: timestamp,
        updated_at: timestamp,
      }

      const nextCompletions = [...knownCompletions, completion]
      const snapshot = calculateStreakSnapshot(habit, nextCompletions, localDateKey(new Date(), habit.timezone))
      const updatedHabit: Habit = {
        ...habit,
        ...snapshot,
        hlc_timestamp: generateHlc(),
        updated_at: timestamp,
      }

      set({
        habits: previousState.habits.map((item) => (item.id === updatedHabit.id ? updatedHabit : item)),
        completionsByHabitId: {
          ...previousState.completionsByHabitId,
          [habitId]: nextCompletions,
        },
        error: null,
      })

      await invoke('complete_habit', { habit: updatedHabit, completion })
      await useNotificationStore.getState().fetchNotifications()
      return updatedHabit
    } catch (error) {
      set(previousState)
      throw error
    } finally {
      set((state) => ({
        completingHabitIds: {
          ...state.completingHabitIds,
          [habitId]: false,
        },
      }))
    }
  },
}))

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId

  useHabitStore.setState({
    habits: [],
    completionsByHabitId: {},
    completingHabitIds: {},
    activeHabitId: null,
    error: null,
  })

  if (nextVaultId) {
    void useHabitStore.getState().loadHabits(nextVaultId)
  }
})
