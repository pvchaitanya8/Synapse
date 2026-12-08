import { invoke } from '../platform/invoke'
import { create } from 'zustand'
import type { Habit, HabitCompletion } from '../types/workspace'
import { useAuthStore } from './authStore'
import { useNotificationStore } from './notificationStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { workspaceSessionGuard } from './workspaceMutation'
import { isDesktop } from '../platform/runtime'
import { validateHabitFields } from '../utils/habitValidation'
import { listDrafts } from '../platform/drafts'

type HabitFrequency = Habit['target_frequency']
type EffectiveFrequency = 'daily' | 'weekly' | 'monthly'
type PeriodCounts = Record<string, number>

type CreateHabitOptions = {
  formIdentity?: { id: string; createdAt: string }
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
  savingHabitIds: Record<string, boolean>
  completionErrors: Record<string, string>
  activeHabitId: string | null
  isLoading: boolean
  error: string | null

  loadHabits: (vaultId: string) => Promise<void>
  loadCompletions: (habitId: string) => Promise<void>
  setActiveHabitId: (habitId: string | null) => void
  clearError: () => void

  createHabit: (vaultId: string, name: string, options?: CreateHabitOptions) => Promise<Habit>
  updateHabit: (habitId: string, updates: HabitUpdate, baseline?: Habit) => Promise<Habit>
  deleteHabit: (habitId: string) => Promise<void>
  completeHabit: (habitId: string, completedAt?: Date) => Promise<Habit>
}

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeTargetCount(value: number | undefined): number {
  if (value === undefined) return 1
  if (!Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new Error('Habit target count must be a positive whole number within the supported range')
  }
  return value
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

type HabitAttempt = {
  signature: string
  baseline: Habit | null
  value: Habit
  completion?: HabitCompletion
  operationId: string
  guard: () => void
  running: Promise<Habit> | null
}
const attempts = new Map<string, HabitAttempt>()
const completionReads = new Map<string, { revision: string; promise: Promise<void> }>()
let scopeVersion = 0
let readVersion = 0
let writeVersion = 0

function retainedHistory(state: HabitState, habits: Habit[]) {
  const previous = new Map(state.habits.map(habit => [habit.id, habit]))
  const unchanged = new Set(habits.filter(habit => !habit.is_deleted &&
    previous.get(habit.id)?.hlc_timestamp === habit.hlc_timestamp).map(habit => habit.id))
  return {
    completionsByHabitId: Object.fromEntries(Object.entries(state.completionsByHabitId)
      .filter(([id]) => unchanged.has(id))),
    completionErrors: Object.fromEntries(Object.entries(state.completionErrors)
      .filter(([id]) => unchanged.has(id))),
  }
}

function habitGuard(vaultId: string | null): () => void {
  if (!vaultId) throw new Error('This habit has no vault. Reopen an assigned habit before editing it.')
  const session = workspaceSessionGuard(), scope = scopeVersion
  return () => {
    session()
    if (useAuthStore.getState().isLocked) throw new Error('Unlock the workspace before accessing habits.')
    if (scope !== scopeVersion || useWorkspaceStore.getState().activeVaultId !== vaultId) {
      throw new Error('The habit workspace changed. Reopen the original vault.')
    }
  }
}

/** Freeze uncertain writes; publish only acknowledged rows, never an old store snapshot. */
async function saveHabit(key: string, signature: string, prepare: () => Omit<HabitAttempt, 'signature' | 'running'>,
  command: 'create_habit' | 'update_habit' | 'delete_habit' | 'complete_habit'): Promise<Habit> {
  const owned = attempts.get(key) ?? { ...prepare(), signature, running: null }
  owned.guard()
  if (owned.signature !== signature) throw new Error('Retry the original habit action unchanged, or review its Recovery draft before another action.')
  if (owned.running) return owned.running
  attempts.set(key, owned)
  writeVersion++
  const running = (async () => {
    const current = useHabitStore.getState().habits.find(row => row.id === owned.value.id)
    if (isDesktop() && owned.baseline && current?.hlc_timestamp !== owned.baseline.hlc_timestamp) {
      throw new Error('This habit changed after submission. Review its saved version instead of replaying the action.')
    }
    const args = command === 'delete_habit' ? { habitId: owned.value.id, hlc: owned.value.hlc_timestamp, baseline: owned.baseline }
      : { habit: owned.value, baseline: owned.baseline,
        ...(owned.completion ? { completion: owned.completion, operationId: owned.operationId } : {}) }
    const result = await invoke<Habit | { habit: Habit; completion: HabitCompletion } | undefined>(command, args)
    owned.guard()
    const saved = result && 'habit' in result ? result.habit : result
    const acknowledged = saved?.id === owned.value.id && saved.vault_id === owned.value.vault_id
      && typeof saved.hlc_timestamp === 'string' ? saved : owned.value
    const completion = result && 'completion' in result ? result.completion : owned.completion
    writeVersion++
    useHabitStore.setState(state => {
      const live = state.habits.find(row => row.id === owned.value.id)
      // Another read/edit may already have a newer saved version. Never replace it.
      if (owned.baseline ? live?.hlc_timestamp !== owned.baseline.hlc_timestamp : live !== undefined) return {}
      const habits = owned.baseline ? state.habits.map(row => row.id === acknowledged.id ? acknowledged : row)
        : [...state.habits, acknowledged]
      const history = retainedHistory(state, habits)
      return { habits, error: null, ...history,
        ...(completion ? { completionsByHabitId: { ...history.completionsByHabitId,
          [acknowledged.id]: [...(state.completionsByHabitId[acknowledged.id] ?? [])
            .filter(row => row.id !== completion.id && row.completed_date !== completion.completed_date), completion] },
          completionErrors: { ...history.completionErrors, [acknowledged.id]: '' } } : {}),
        ...(command === 'delete_habit' && state.activeHabitId === acknowledged.id ? { activeHabitId: null } : {}) }
    })
    if (attempts.get(key) === owned) attempts.delete(key)
    if (command === 'complete_habit') {
      // A notification refresh failure cannot turn an acknowledged completion into a failed write.
      void useNotificationStore.getState().fetchNotifications().catch(() => undefined)
    }
    return acknowledged
  })()
  owned.running = running
  if (command !== 'create_habit') useHabitStore.setState(state => ({ savingHabitIds: { ...state.savingHabitIds, [owned.value.id]: true },
    ...(command === 'complete_habit' ? { completingHabitIds: { ...state.completingHabitIds, [owned.value.id]: true } } : {}) }))
  try { return await running } finally {
    if (owned.running === running) owned.running = null
    try {
      owned.guard()
      useHabitStore.setState(state => ({ savingHabitIds: { ...state.savingHabitIds, [owned.value.id]: false },
        completingHabitIds: { ...state.completingHabitIds, [owned.value.id]: false } }))
    } catch { /* Retired requests must not repopulate private state. */ }
  }
}

export const useHabitStore = create<HabitState>((set, get) => ({
  habits: [],
  completionsByHabitId: {},
  completingHabitIds: {},
  savingHabitIds: {},
  completionErrors: {},
  activeHabitId: null,
  isLoading: false,
  error: null,

  clearError: () => set({ error: null }),

  setActiveHabitId: (habitId) => set({ activeHabitId: habitId }),

  loadHabits: async (vaultId) => {
    const guard = habitGuard(vaultId), version = ++readVersion, writes = writeVersion
    guard()
    set({ isLoading: true, error: null })
    try {
      const habits = (await invoke<Habit[]>('get_habits', { vaultId })).map(normalizeHabit)
      guard()
      const drafts = !isDesktop() && attempts.size ? await listDrafts(resolveUserId()).catch(() => null) : null
      guard()
      if (version === readVersion) {
        if (writes === writeVersion) {
          if (drafts !== null) {
            for (const [key, attempt] of attempts) {
              if (!attempt.running && attempt.value.vault_id === vaultId && !drafts.some(draft =>
                draft.entityType === 'habit' && draft.entityId === attempt.value.id && draft.vaultId === vaultId)) {
                attempts.delete(key)
              }
            }
          }
          set(state => ({ habits, isLoading: false, ...retainedHistory(state, habits) }))
        } else set({ isLoading: false })
      }
    } catch (error) {
      try { guard(); if (version === readVersion) set({ isLoading: false, error: String(error) }) } catch { /* Retired read. */ }
      throw error
    }
  },

  loadCompletions: async (habitId) => {
    const habit = get().habits.find(row => row.id === habitId && !row.is_deleted)
    if (!habit) throw new Error('This habit is unavailable.')
    const guard = habitGuard(habit.vault_id)
    guard()
    const existingRead = completionReads.get(habitId)
    if (existingRead?.revision === habit.hlc_timestamp) return existingRead.promise
    const reading = (async () => {
      try {
        const completions = await invoke<HabitCompletion[]>('get_habit_completions', { habitId })
        guard()
        const live = get().habits.find(row => row.id === habitId && !row.is_deleted)
        if (!live) return
        if (live.hlc_timestamp !== habit.hlc_timestamp) return
        set(state => ({ completionsByHabitId: { ...state.completionsByHabitId, [habitId]: completions },
          completionErrors: { ...state.completionErrors, [habitId]: '' } }))
      } catch (error) {
        try {
          guard()
          if (get().habits.some(row => row.id === habitId && !row.is_deleted && row.hlc_timestamp === habit.hlc_timestamp)) {
            set(state => ({ completionErrors: { ...state.completionErrors, [habitId]: String(error) } }))
          }
        } catch { /* Retired read. */ }
        throw error
      }
    })()
    const ownedRead = { revision: habit.hlc_timestamp, promise: reading }
    completionReads.set(habitId, ownedRead)
    try { await reading } finally { if (completionReads.get(habitId) === ownedRead) completionReads.delete(habitId) }
  },

  createHabit: async (vaultId, name, options = {}) => {
    return saveHabit(`create:${vaultId}`, JSON.stringify([name.trim(), options]), () => {
    if (options.formIdentity && (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.formIdentity.id)
      || !Number.isFinite(Date.parse(options.formIdentity.createdAt)))) throw new Error('The original Habit form identity is invalid.')
    const timestamp = options.formIdentity?.createdAt ?? nowIso()
    const timezone = assertValidTimezone(options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC')
    const habit: Habit = normalizeHabit({
      id: options.formIdentity?.id ?? crypto.randomUUID(),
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

      validateHabitFields(habit)
      return { value: habit, baseline: null, operationId: crypto.randomUUID(), guard: habitGuard(vaultId) }
    }, 'create_habit')
  },

  updateHabit: async (habitId, updates, baseline) => {
    return saveHabit(habitId, JSON.stringify(['update', updates]), () => {
    const existing = baseline ?? get().habits.find((habit) => habit.id === habitId && !habit.is_deleted)
    if (!existing || existing.id !== habitId || existing.is_deleted) {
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

      habit.name = habit.name.trim()
      validateHabitFields(habit)
      return { value: habit, baseline: structuredClone(existing), operationId: crypto.randomUUID(), guard: habitGuard(existing.vault_id) }
    }, 'update_habit')
  },

  deleteHabit: async (habitId) => {
    await saveHabit(habitId, 'delete', () => {
      const existing = get().habits.find(row => row.id === habitId && !row.is_deleted)
      if (!existing) throw new Error('This habit is unavailable.')
      return { baseline: structuredClone(existing), value: { ...existing, is_deleted: true, hlc_timestamp: generateHlc(), updated_at: nowIso() },
        operationId: crypto.randomUUID(), guard: habitGuard(existing.vault_id) }
    }, 'delete_habit')
  },

  completeHabit: async (habitId, completedAt) => {
    const previous = attempts.get(habitId)
    if (previous) return saveHabit(habitId, completedAt ? `complete:${completedAt.toISOString()}` : 'complete:today',
      () => previous, 'complete_habit')
    const existing = get().habits.find(row => row.id === habitId && !row.is_deleted)
    if (!existing) throw new Error('This habit is unavailable.')
    const guard = habitGuard(existing.vault_id)
    guard()
    if (!get().completionsByHabitId[habitId]) await get().loadCompletions(habitId)
    guard()
    return saveHabit(habitId, completedAt ? `complete:${completedAt.toISOString()}` : 'complete:today', () => {
      const date = completedAt ?? new Date()
      const habit = normalizeHabit(existing)
      const completedDate = localDateKey(date, habit.timezone)
      const knownCompletions = get().completionsByHabitId[habitId]
      if (!knownCompletions) throw new Error('Completion history changed. Reload this habit before completing it.')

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
        completed_at: date.toISOString(),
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

      return { value: updatedHabit, baseline: structuredClone(existing), completion, operationId: crypto.randomUUID(), guard }
    }, 'complete_habit')
  },
}))

function resetHabits() {
  scopeVersion++; readVersion++; writeVersion++
  attempts.clear(); completionReads.clear()
  useHabitStore.setState({ habits: [], completionsByHabitId: {}, completingHabitIds: {}, savingHabitIds: {},
    completionErrors: {}, activeHabitId: null, isLoading: false, error: null })
}

useAuthStore.subscribe((state, previous) => {
  if (state.user?.id !== previous.user?.id || state.isAuthenticated !== previous.isAuthenticated || state.isLocked !== previous.isLocked) resetHabits()
})

let previousVaultId = useWorkspaceStore.getState().activeVaultId

useWorkspaceStore.subscribe((state) => {
  const nextVaultId = state.activeVaultId
  if (nextVaultId === previousVaultId) {
    return
  }

  previousVaultId = nextVaultId

  resetHabits()

  if (nextVaultId) {
    // loadHabits records the failure for the UI; background loading has no caller.
    void useHabitStore.getState().loadHabits(nextVaultId).catch(() => undefined)
  }
})
