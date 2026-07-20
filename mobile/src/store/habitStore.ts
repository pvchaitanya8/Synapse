import { create } from 'zustand'
import { habitApi } from '../api/endpoints'
import type {
  CompleteHabitPayload,
  CreateHabitPayload,
  HabitReminderPayload,
  HabitReminderResponse,
  StreakResponse,
  UpdateHabitPayload,
} from '../api/endpoints'
import { mmkvCache } from '../cache/mmkvCache'
import type { Habit, HabitCompletion } from '../types/workspace'
import { useNotificationStore } from './notificationStore'

export type { Habit, HabitCompletion, StreakResponse }
export type {
  CompleteHabitPayload,
  CreateHabitPayload,
  HabitReminderPayload,
  HabitReminderResponse,
  UpdateHabitPayload,
}

const HABITS_CACHE_KEY = 'hab:items'
const COMPLETIONS_CACHE_KEY = 'hab:completions'
const STREAKS_CACHE_KEY = 'hab:streaks'

type CompletionMap = Record<string, HabitCompletion[]>
type StreakMap = Record<string, StreakResponse>

type HabitState = {
  habits: Habit[]
  completionsByHabitId: CompletionMap
  streaksByHabitId: StreakMap
  isLoading: boolean
  loadingHabitDetails: Record<string, boolean>
  completingHabitIds: Record<string, boolean>
  error: string | null

  loadHabits: () => Promise<void>
  loadHabitDetails: (habitId: string) => Promise<void>
  loadCompletions: (habitId: string) => Promise<void>
  loadStreak: (habitId: string) => Promise<void>
  createHabit: (data: CreateHabitPayload) => Promise<Habit>
  updateHabit: (habitId: string, data: UpdateHabitPayload) => Promise<Habit>
  deleteHabit: (habitId: string) => Promise<void>
  completeHabit: (habitId: string, data?: CompleteHabitPayload) => Promise<Habit>
  setHabitReminder: (habitId: string, data: HabitReminderPayload) => Promise<HabitReminderResponse>
  deleteHabitReminder: (habitId: string) => Promise<void>
}

const getErrorMessage = (err: unknown, fallback: string) =>
  err instanceof Error ? err.message : fallback

const cacheHabits = (habits: Habit[]) => {
  mmkvCache.set(HABITS_CACHE_KEY, habits)
}

const cacheCompletions = (completionsByHabitId: CompletionMap) => {
  mmkvCache.set(COMPLETIONS_CACHE_KEY, completionsByHabitId)
}

const cacheStreaks = (streaksByHabitId: StreakMap) => {
  mmkvCache.set(STREAKS_CACHE_KEY, streaksByHabitId)
}

const upsertHabit = (habits: Habit[], habit: Habit) => {
  const found = habits.some((item) => item.id === habit.id)
  if (!found) return [habit, ...habits]
  return habits.map((item) => (item.id === habit.id ? habit : item))
}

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

const parseCompletedAt = (value: string | undefined) => {
  if (value === undefined) return new Date()
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('completed_at must be a valid ISO 8601 datetime')
  }
  return parsed
}

const hasCompletionForDay = (completions: HabitCompletion[], completedDate: string) =>
  completions.some(
    (completion) => !completion.is_deleted && completion.completed_date === completedDate
  )

export const useHabitStore = create<HabitState>((set, get) => ({
  habits: mmkvCache.get<Habit[]>(HABITS_CACHE_KEY) ?? [],
  completionsByHabitId: mmkvCache.get<CompletionMap>(COMPLETIONS_CACHE_KEY) ?? {},
  streaksByHabitId: mmkvCache.get<StreakMap>(STREAKS_CACHE_KEY) ?? {},
  isLoading: false,
  loadingHabitDetails: {},
  completingHabitIds: {},
  error: null,

  loadHabits: async () => {
    set({ isLoading: true, error: null })
    try {
      const habits = await habitApi.list()
      set({ habits })
      cacheHabits(habits)
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to load habits') })
    } finally {
      set({ isLoading: false })
    }
  },

  loadCompletions: async (habitId) => {
    set({ error: null })
    try {
      const completions = await habitApi.completions(habitId)
      set((state) => {
        const completionsByHabitId = {
          ...state.completionsByHabitId,
          [habitId]: completions,
        }
        cacheCompletions(completionsByHabitId)
        return { completionsByHabitId }
      })
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to load habit completions') })
    }
  },

  loadStreak: async (habitId) => {
    set({ error: null })
    try {
      const streak = await habitApi.streaks(habitId)
      set((state) => {
        const streaksByHabitId = {
          ...state.streaksByHabitId,
          [habitId]: streak,
        }
        cacheStreaks(streaksByHabitId)
        return { streaksByHabitId }
      })
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to load habit streaks') })
    }
  },

  loadHabitDetails: async (habitId) => {
    set((state) => ({
      error: null,
      loadingHabitDetails: { ...state.loadingHabitDetails, [habitId]: true },
    }))
    try {
      const [completions, streak] = await Promise.all([
        habitApi.completions(habitId),
        habitApi.streaks(habitId),
      ])

      set((state) => {
        const completionsByHabitId = {
          ...state.completionsByHabitId,
          [habitId]: completions,
        }
        const streaksByHabitId = {
          ...state.streaksByHabitId,
          [habitId]: streak,
        }
        cacheCompletions(completionsByHabitId)
        cacheStreaks(streaksByHabitId)
        return { completionsByHabitId, streaksByHabitId }
      })
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to load habit details') })
    } finally {
      set((state) => ({
        loadingHabitDetails: { ...state.loadingHabitDetails, [habitId]: false },
      }))
    }
  },

  createHabit: async (data) => {
    set({ error: null })
    try {
      const habit = await habitApi.create(data)
      set((state) => {
        const habits = upsertHabit(state.habits, habit)
        cacheHabits(habits)
        return { habits }
      })
      await get().loadHabitDetails(habit.id)
      return habit
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to create habit') })
      throw err
    }
  },

  updateHabit: async (habitId, data) => {
    set({ error: null })
    try {
      const habit = await habitApi.update(habitId, data)
      set((state) => {
        const habits = upsertHabit(state.habits, habit)
        cacheHabits(habits)
        return { habits }
      })
      await get().loadHabitDetails(habit.id)
      return habit
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to update habit') })
      throw err
    }
  },

  deleteHabit: async (habitId) => {
    set({ error: null })
    try {
      await habitApi.delete(habitId)
      set((state) => {
        const habits = state.habits.filter((habit) => habit.id !== habitId)
        const completionsByHabitId = { ...state.completionsByHabitId }
        const streaksByHabitId = { ...state.streaksByHabitId }
        delete completionsByHabitId[habitId]
        delete streaksByHabitId[habitId]
        cacheHabits(habits)
        cacheCompletions(completionsByHabitId)
        cacheStreaks(streaksByHabitId)
        return { habits, completionsByHabitId, streaksByHabitId }
      })
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to delete habit') })
      throw err
    }
  },

  completeHabit: async (habitId, data) => {
    set({ error: null })
    if (get().completingHabitIds[habitId]) {
      throw new Error('Habit completion is already in progress.')
    }

    try {
      set((state) => ({
        completingHabitIds: { ...state.completingHabitIds, [habitId]: true },
      }))

      const existingHabit = get().habits.find((habit) => habit.id === habitId)
      const habitTimezone = existingHabit?.timezone ?? data?.timezone ?? 'UTC'
      const completedDate = dateKeyInTimezone(parseCompletedAt(data?.completed_at), habitTimezone)
      let completions = get().completionsByHabitId[habitId]
      if (completions === undefined) {
        completions = await habitApi.completions(habitId)
        set((state) => {
          const completionsByHabitId = {
            ...state.completionsByHabitId,
            [habitId]: completions,
          }
          cacheCompletions(completionsByHabitId)
          return { completionsByHabitId }
        })
      }
      if (hasCompletionForDay(completions, completedDate)) {
        throw new Error('Habit already has a completion for this local day.')
      }

      const habit = await habitApi.complete(habitId, {
        ...data,
        timezone: habitTimezone,
      })
      set((state) => {
        const habits = upsertHabit(state.habits, habit)
        cacheHabits(habits)
        return { habits }
      })
      await get().loadHabitDetails(habitId)
      await useNotificationStore.getState().fetchNotifications()
      return habit
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to complete habit') })
      throw err
    } finally {
      set((state) => ({
        completingHabitIds: { ...state.completingHabitIds, [habitId]: false },
      }))
    }
  },

  setHabitReminder: async (habitId, data) => {
    set({ error: null })
    try {
      const reminder = await habitApi.setReminder(habitId, data)
      await useNotificationStore.getState().fetchNotifications()
      return reminder
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to set habit reminder') })
      throw err
    }
  },

  deleteHabitReminder: async (habitId) => {
    set({ error: null })
    try {
      await habitApi.deleteReminder(habitId)
      await useNotificationStore.getState().fetchNotifications()
    } catch (err) {
      set({ error: getErrorMessage(err, 'Failed to delete habit reminder') })
      throw err
    }
  },
}))
