import { browserDraftLease, browserRequest, browserSessionGuard, BrowserRequestError, type BrowserDraftLease } from './browserSession'
import { draftKey, handoffDraft, listDrafts, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { DraftCheckpoint } from './draftCheckpoint'
import { invalidateBrowserEntities } from './browserRepository'
import { dateKeyAt } from '../utils/calendarModel'
import { validDateTimeValue, isDateValue } from '../utils/civilDate'
import type { Habit } from '../types/workspace'

export type HabitPeriod = 'daily' | 'weekly' | 'monthly'
export type HabitUnit = 'sessions' | 'quantity' | 'minutes'
export type HabitException = { kind: 'rest' | 'grace' | 'pause'; start: string; end: string }
export type HabitSchedule = { period: HabitPeriod; timezone: string; unit: HabitUnit; unit_label: string
  target: string; weekdays: number[]; exceptions: HabitException[] }
export type HabitVersion = { id: string; version: number; effective_from: string; configuration: HabitSchedule }
export type HabitProfile = { id: string; vault_id: string; name: string; revision: string; history_version: number
  versions: HabitVersion[]; adherence: { state: 'unavailable'; reason: string } | { state: 'available'; current_streak: number; longest_streak: number
    completed_periods: number; assessed_periods: number; from: string | null; as_of: string; scope: string
    versions: { schedule_id: string; version: number; period: string; timezone: string; completed_periods: number }[] }
  legacy: { completion_count: number; current_streak: number; longest_streak: number; scope: string
    retained_total?: number; counter_provenance?: 'before_adoption' | 'retained_after_adoption' | 'retained_current' } }
export type HabitReward = { basis: 'difficulty' | 'duration'; effort: 'light' | 'standard' | 'demanding'
  completed_minutes: number | null; activity_weight: string }
export type HabitRewardSnapshot = HabitReward & { version: 1; award: string }
export type HabitSession = { id: string; schedule_id: string; version: number; completed_at: string
  completed_date: string; timezone: string; unit: HabitUnit; unit_label: string; amount: string; award: string
  reward: HabitRewardSnapshot; revision: string; reversed_at: string | null }
export type HabitPeriodReading = { schedule_id: string; version: number; period_key: string; start: string; end: string
  unit: HabitUnit; unit_label: string; target: string; amount: string; sessions: number
  state: 'completed' | 'rest' | 'grace' | 'pause' | 'unscheduled' | 'missed' | 'in_progress' | 'upcoming' | 'retired_open' }
export type HabitHistory = { items: HabitSession[]; next_cursor: string | null; periods: HabitPeriodReading[]
  legacy: { items: { id: string; completed_date: string; timezone: string; is_deleted: boolean; award: null }[]; more: boolean; notice: string }
  streak_scope: string }
export type HabitSessionForm = { title: string; revision: string; requestId: string; kind: 'schedule' | 'session'; scheduleId: string | null
  fields: { period: string; timezone: string; unit: string; unitLabel: string; target: string; weekdays: number[]
    exceptions: HabitException[]; effectiveFrom: string; completedAt: string; amount: string; basis: string
    effort: string; minutes: string; weight: string } }
type Common = { operation_id: string; expected_revision: string }
export type ScheduleRequest = Common & { effective_from: string; configuration: HabitSchedule; review_digest?: string }
export type SessionRequest = Common & { schedule_id: string; completed_at: string; completed_date: string
  amount: string; reward: HabitReward; review_digest?: string }
export type HabitIntent = { kind: 'schedule'; body: ScheduleRequest; expectedVersion?: number } | { kind: 'session'; body: SessionRequest; award?: string }
  | { kind: 'undo'; body: Common; sessionId: string; award: string }
export type HabitReview = { review_digest: string; notice: string; next_version?: number; version?: number
  affected?: { recorded_sessions: number; first_recorded_date: string | null; last_recorded_date: string | null; legacy_completions: number }
  reward?: HabitRewardSnapshot; amount?: string; completed_date?: string; timezone?: string }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]+$/
const numeric = /^\d{1,32}(?:\.\d{1,6})?$/
const rawDecimal = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,6})?$/
const hash = /^[a-f0-9]{64}$/
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const text = (value: unknown): value is string => typeof value === 'string'
const identity = (value: unknown): value is string => text(value) && uuid.test(value)
const revision = (value: unknown): value is string => text(value) && hlc.test(value)
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const instant = (value: unknown): value is string => text(value) && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
const decimal = (value: unknown): value is string => text(value) && numeric.test(value)
const exact = (value: string) => { const [whole, fraction = ''] = value.split('.'); return BigInt(whole + fraction.padEnd(6, '0')) }
const root = (id: string) => { if (!uuid.test(id)) throw new Error('This Habit identity is unavailable.'); return '/habits/' + encodeURIComponent(id) }
const operationKey = (user: string, vault: string, id: string) => draftKey(user, vault, 'habit', id, 'session-operation')
export const HABIT_SESSIONS_CHANGED = 'synapse-habit-sessions-changed'

function schedule(value: unknown): value is HabitSchedule {
  return record(value) && ['daily', 'weekly', 'monthly'].includes(String(value.period))
    && ['sessions', 'quantity', 'minutes'].includes(String(value.unit)) && text(value.timezone) && value.timezone.length <= 100
    && text(value.unit_label) && value.unit_label.length <= 40 && decimal(value.target) && exact(value.target) > 0n
    && Array.isArray(value.weekdays) && value.weekdays.length > 0 && value.weekdays.length <= 7
    && new Set(value.weekdays).size === value.weekdays.length
    && value.weekdays.every(day => Number.isInteger(day) && typeof day === 'number' && day >= 0 && day <= 6)
    && Array.isArray(value.exceptions) && value.exceptions.length <= 1000
    && value.exceptions.every(item => record(item) && ['rest', 'grace', 'pause'].includes(String(item.kind))
      && text(item.start) && isDateValue(item.start) && text(item.end) && isDateValue(item.end))
}
function reward(value: unknown): value is HabitRewardSnapshot {
  return record(value) && value.version === 1 && ['difficulty', 'duration'].includes(String(value.basis))
    && ['light', 'standard', 'demanding'].includes(String(value.effort)) && decimal(value.activity_weight) && decimal(value.award)
    && (value.basis === 'duration' ? count(value.completed_minutes) && value.completed_minutes > 0 && value.completed_minutes <= 1440 : value.completed_minutes === null)
}
export async function loadHabitProfile(id: string, vaultId: string, signal?: AbortSignal): Promise<HabitProfile> {
  const value = await browserRequest<unknown>(root(id) + '/session-profile', { signal, cache: 'no-store' })
  if (!record(value) || value.id !== id || value.vault_id !== vaultId || !text(value.name) || !revision(value.revision)
    || typeof value.history_version !== 'number' || ![1, 2].includes(value.history_version) || !Array.isArray(value.versions) || value.versions.length > 1000
    || value.versions.some(row => !record(row) || !identity(row.id) || !count(row.version) || row.version < 1
      || !text(row.effective_from) || !isDateValue(row.effective_from) || !schedule(row.configuration))
    || new Set(value.versions.map(row => row.id)).size !== value.versions.length
    || !record(value.legacy) || !count(value.legacy.completion_count) || !count(value.legacy.current_streak)
    || !count(value.legacy.longest_streak) || !text(value.legacy.scope)
    || (value.legacy.retained_total !== undefined && !count(value.legacy.retained_total))
    || (value.legacy.counter_provenance !== undefined && !['before_adoption', 'retained_after_adoption', 'retained_current']
      .includes(String(value.legacy.counter_provenance)))) throw new Error('Habit schedule is unavailable. Refresh its current history.')
  const adherence = value.adherence
  if (!record(adherence) || (adherence.state === 'unavailable' ? !text(adherence.reason)
    : adherence.state !== 'available' || !count(adherence.current_streak) || !count(adherence.longest_streak)
      || !count(adherence.completed_periods) || !count(adherence.assessed_periods) || !text(adherence.scope)
      || !text(adherence.as_of) || !(adherence.from === null || text(adherence.from) && isDateValue(adherence.from))
      || !Array.isArray(adherence.versions) || adherence.versions.length > 1000
      || adherence.versions.some(row => !record(row) || !identity(row.schedule_id) || !count(row.version)
        || !count(row.completed_periods) || !text(row.period) || !text(row.timezone)))) throw new Error('Versioned Habit adherence is unavailable. Refresh its current history.')
  return value as HabitProfile
}
export async function loadHabitHistory(id: string, start: string, end: string, cursor?: string, signal?: AbortSignal): Promise<HabitHistory> {
  const query = new URLSearchParams({ start, end, ...(cursor ? { cursor } : {}) })
  const value = await browserRequest<unknown>(root(id) + '/session-history?' + query, { signal, cache: 'no-store' })
  if (!record(value) || !Array.isArray(value.items) || value.items.length > 100
    || !(value.next_cursor === null || text(value.next_cursor) && value.next_cursor.length <= 600)
    || !Array.isArray(value.periods) || value.periods.length > 2367 || !text(value.streak_scope)
    || !record(value.legacy) || !Array.isArray(value.legacy.items) || value.legacy.items.length > 100
    || typeof value.legacy.more !== 'boolean' || !text(value.legacy.notice)) throw new Error('Habit history could not be verified.')
  for (const item of value.items) {
    if (!record(item) || !identity(item.id) || !identity(item.schedule_id) || !count(item.version)
      || !instant(item.completed_at) || !text(item.completed_date) || !isDateValue(item.completed_date)
      || !text(item.timezone) || !text(item.unit_label) || !['sessions', 'quantity', 'minutes'].includes(String(item.unit))
      || !decimal(item.amount) || !decimal(item.award) || !reward(item.reward)
      || exact(item.award) !== exact(item.reward.award) || !revision(item.revision)
      || !(item.reversed_at === null || instant(item.reversed_at))) throw new Error('A recorded Habit session could not be verified.')
  }
  for (const period of value.periods) {
    if (!record(period) || !identity(period.schedule_id) || !count(period.version) || !text(period.period_key)
      || !text(period.start) || !isDateValue(period.start) || !text(period.end) || !isDateValue(period.end)
      || !['sessions', 'quantity', 'minutes'].includes(String(period.unit)) || !text(period.unit_label)
      || !decimal(period.target) || !decimal(period.amount) || !count(period.sessions)
      || !['completed', 'rest', 'grace', 'pause', 'unscheduled', 'missed', 'in_progress', 'upcoming', 'retired_open'].includes(String(period.state))) throw new Error('A Habit period could not be verified.')
  }
  for (const item of value.legacy.items) {
    if (!record(item) || !identity(item.id) || !text(item.completed_date) || !text(item.timezone)
      || typeof item.is_deleted !== 'boolean' || item.award !== null) throw new Error('Retained Habit history could not be verified.')
  }
  return value as HabitHistory
}

export function readHabitSessionForm(draft: RecoveryDraft): HabitSessionForm {
  const value = draft.payload.form
  const fields = record(value) ? value.fields : null
  if (draft.workflow !== 'habit_session_form' || draft.schemaVersion !== 2 || !draft.editorId || !draft.generation
    || draft.entityType !== 'habit' || !identity(draft.entityId) || !identity(draft.vaultId) || draft.operationId
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'habit', draft.entityId, draft.editorId)
    || !record(value) || !text(value.title) || !revision(value.revision) || value.revision !== draft.baseRevision || !identity(value.requestId)
    || !['schedule', 'session'].includes(String(value.kind)) || !(value.scheduleId === null || identity(value.scheduleId))
    || !record(fields) || !['period', 'timezone', 'unit', 'unitLabel', 'target', 'effectiveFrom', 'completedAt', 'amount', 'basis', 'effort', 'minutes', 'weight']
      .every(key => text(fields[key]) && String(fields[key]).length <= 10000)
    || !Array.isArray(fields.weekdays) || fields.weekdays.length > 7
    || fields.weekdays.some(day => typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6)
    || !Array.isArray(fields.exceptions) || fields.exceptions.length > 1000
    || fields.exceptions.some(item => !record(item) || !['rest', 'grace', 'pause'].includes(String(item.kind))
      || !text(item.start) || !text(item.end))) throw new Error('This Habit input cannot be read. Export it before discarding it.')
  return structuredClone(value) as HabitSessionForm
}
export class HabitSessionCheckpoint extends DraftCheckpoint<HabitSessionForm> {
  constructor(lease: BrowserDraftLease, vaultId: string, habitId: string, editorId: string, previous: RecoveryDraft | null) {
    super(lease, previous, async (form, retained, isCurrent) => {
      const draft: RecoveryDraft = { workflow: 'habit_session_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
        key: draftKey(lease.userId, vaultId, 'habit', habitId, editorId), userId: lease.userId, vaultId, entityType: 'habit', entityId: habitId,
        title: form.title, baseRevision: form.revision, payload: { form: structuredClone(form) }, savedAt: new Date().toISOString() }
      readHabitSessionForm(draft)
      if (retained && (retained.key !== draft.key || retained.userId !== lease.userId || retained.vaultId !== vaultId)) throw new Error('Reopen the original Habit input.')
      await saveDraft(draft, retained?.generation ?? null, () => lease.isCurrent() && isCurrent(), lease.writer)
      return draft
    })
  }
}
export async function retainedHabitSession(vaultId: string, habitId: string): Promise<RecoveryDraft | undefined> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease) throw new Error('Unlock protected drafts before recording a Habit session.')
  const original = await readDraft(operationKey(lease.userId, vaultId, habitId))
  guard()
  if (original) { readHabitIntent(original); return original }
  const drafts = await listDrafts(lease.userId)
  guard()
  return drafts.filter(row => row.workflow === 'habit_session_form' && row.vaultId === vaultId && row.entityId === habitId)
    .sort((left, right) => right.savedAt.localeCompare(left.savedAt))[0]
}
export function newHabitSessionForm(profile: HabitProfile, kind: HabitSessionForm['kind'], legacy?: Habit): HabitSessionForm {
  const now = new Date(), today = now.toISOString().slice(0, 10)
  const active = profile.versions.filter(row => row.effective_from <= dateKeyAt(now, row.configuration.timezone))
    .sort((left, right) => right.effective_from.localeCompare(left.effective_from) || right.version - left.version)[0]
  const selected = active ?? [...profile.versions].sort((left, right) => left.effective_from.localeCompare(right.effective_from) || right.version - left.version)[0]
  const config = selected?.configuration
  return { title: profile.name, revision: profile.revision, requestId: crypto.randomUUID(), kind: active ? kind : 'schedule', scheduleId: selected?.id ?? null,
    fields: { period: config?.period ?? (legacy?.target_frequency === 'weekly' || legacy?.target_frequency === 'monthly' ? legacy.target_frequency : 'daily'),
      timezone: config?.timezone ?? legacy?.timezone ?? 'UTC', unit: config?.unit ?? 'sessions', unitLabel: config?.unit_label ?? 'sessions',
      target: config?.target ?? String(legacy?.target_count ?? 1), weekdays: [...(config?.weekdays ?? [0, 1, 2, 3, 4, 5, 6])],
      exceptions: structuredClone(config?.exceptions ?? []), effectiveFrom: selected && !active ? selected.effective_from : config ? dateKeyAt(now, config.timezone) : legacy ? dateKeyAt(now, legacy.timezone) : today,
      completedAt: now.toISOString().slice(0, 16), amount: '1', basis: 'difficulty', effort: 'standard', minutes: '', weight: '1' } }
}
function positive(value: string, label: string): string {
  if (!rawDecimal.test(value) || Number(value) <= 0 || Number(value) > 1000000000) throw new Error('Enter a positive ' + label + ' with at most six decimal places.')
  return value
}
export function habitIntent(form: HabitSessionForm, profile: HabitProfile): HabitIntent {
  if (!identity(form.requestId)) throw new Error('The original session identity is unavailable. Reopen its input.')
  const common = { operation_id: form.requestId, expected_revision: profile.revision }, f = form.fields
  if (form.kind === 'schedule') {
    const configuration = { period: f.period, timezone: f.timezone, unit: f.unit, unit_label: f.unitLabel,
      target: positive(f.target, 'target'), weekdays: [...f.weekdays], exceptions: structuredClone(f.exceptions) }
    if (!schedule(configuration) || !isDateValue(f.effectiveFrom)) throw new Error('Review the period, timezone, target, scheduled days and explicit date intervals.')
    return { kind: 'schedule', body: { ...common, effective_from: f.effectiveFrom, configuration } }
  }
  const selected = profile.versions.find(row => row.id === form.scheduleId)
  if (!selected || !validDateTimeValue(f.completedAt)) throw new Error('Choose a current schedule and valid recorded UTC date and time.')
  const completed = new Date(f.completedAt + ':00.000Z').toISOString()
  if (!['difficulty', 'duration'].includes(f.basis) || !['light', 'standard', 'demanding'].includes(f.effort)
    || !rawDecimal.test(f.weight) || Number(f.weight) > 1000000) throw new Error('Choose one reward basis and a nonnegative activity weight.')
  const minutes = f.basis === 'duration' ? Number(f.minutes) : null
  if (minutes !== null && (!/^\d+$/.test(f.minutes) || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) throw new Error('Confirm one to 1440 completed minutes for the duration basis.')
  return { kind: 'session', body: { ...common, schedule_id: selected.id, completed_at: completed,
    completed_date: dateKeyAt(completed, selected.configuration.timezone), amount: positive(f.amount, 'recorded amount'),
    reward: { basis: f.basis as HabitReward['basis'], effort: f.effort as HabitReward['effort'], completed_minutes: minutes, activity_weight: f.weight } } }
}
export async function previewHabitIntent(id: string, intent: Exclude<HabitIntent, { kind: 'undo' }>): Promise<{ intent: HabitIntent; review: HabitReview }> {
  const value = await browserRequest<unknown>(root(id) + (intent.kind === 'schedule' ? '/schedule/preview' : '/sessions/preview'),
    { method: 'POST', body: JSON.stringify(intent.body) })
  if (!record(value) || !text(value.review_digest) || !hash.test(value.review_digest) || !text(value.notice)
    || (intent.kind === 'session' && (!reward(value.reward) || !decimal(value.amount)))
    || (intent.kind === 'schedule' && (!count(value.next_version) || !record(value.affected)
      || !count(value.affected.recorded_sessions) || !count(value.affected.legacy_completions)))) throw new Error('The Habit preview could not be verified. Review it again before saving.')
  const approved = { ...intent, body: { ...intent.body, review_digest: value.review_digest } }
  return { intent: (intent.kind === 'schedule' ? { ...approved, expectedVersion: value.next_version }
    : { ...approved, award: (value.reward as HabitRewardSnapshot).award }) as HabitIntent, review: value as HabitReview }
}
export function readHabitIntent(draft: RecoveryDraft): HabitIntent {
  const value = draft.payload.intent
  if (draft.workflow !== 'habit_session_operation' || draft.schemaVersion !== 2 || !draft.generation || draft.entityType !== 'habit'
    || !identity(draft.entityId) || !identity(draft.vaultId) || !identity(draft.operationId)
    || draft.key !== operationKey(draft.userId, draft.vaultId, draft.entityId)
    || !['pending', 'rejected'].includes(String(draft.payload.outcome)) || !record(value) || !record(value.body)
    || value.body.operation_id !== draft.operationId || !revision(value.body.expected_revision) || value.body.expected_revision !== draft.baseRevision
    || !['schedule', 'session', 'undo'].includes(String(value.kind))
    || draft.payload.body !== JSON.stringify(value.body)) throw new Error('This original Habit request cannot be verified. Export it from Recovery.')
  const body = value.body
  if (value.kind === 'undo') {
    if (!identity(value.sessionId) || !decimal(value.award) || Object.keys(body).sort().join() !== 'expected_revision,operation_id') throw new Error('This original session reversal is incomplete.')
  } else {
    if (!text(body.review_digest) || !hash.test(body.review_digest)) throw new Error('The original Habit review is unavailable.')
    if (value.kind === 'schedule' && (!count(value.expectedVersion) || value.expectedVersion < 1
      || !text(body.effective_from) || !isDateValue(body.effective_from) || !schedule(body.configuration)
      || Object.keys(body).sort().join() !== 'configuration,effective_from,expected_revision,operation_id,review_digest')) throw new Error('The original schedule cannot be read.')
    if (value.kind === 'session' && (!identity(body.schedule_id) || !instant(body.completed_at) || !text(body.completed_date)
      || !isDateValue(body.completed_date) || !decimal(body.amount) || !decimal(value.award) || !record(body.reward)
      || !reward({ ...body.reward, version: 1, award: value.award })
      || Object.keys(body).sort().join() !== 'amount,completed_at,completed_date,expected_revision,operation_id,review_digest,reward,schedule_id')) throw new Error('The original recorded session cannot be read.')
  }
  return structuredClone(value) as HabitIntent
}
export async function stageHabitIntent(raw: RecoveryDraft, intent: HabitIntent): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== raw.userId || !lease.isCurrent()) throw new Error('Open the original Habit account before approving.')
  readHabitSessionForm(raw)
  const operation: RecoveryDraft = { ...raw, workflow: 'habit_session_operation', editorId: undefined,
    key: operationKey(raw.userId, raw.vaultId, raw.entityId), generation: crypto.randomUUID(),
    operationId: intent.body.operation_id, baseRevision: intent.body.expected_revision,
    payload: { intent: structuredClone(intent), body: JSON.stringify(intent.body), form: raw.payload.form, outcome: 'pending' }, savedAt: new Date().toISOString() }
  readHabitIntent(operation)
  await handoffDraft(raw, operation, lease.isCurrent)
  guard()
  return operation
}
export async function stageHabitUndo(vaultId: string, habitId: string, title: string, session: HabitSession): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || !lease.isCurrent() || session.reversed_at || !identity(session.id) || !revision(session.revision) || !decimal(session.award)) {
    throw new Error('Inspect an active recorded session in the original account before undoing it.')
  }
  const intent: HabitIntent = { kind: 'undo', sessionId: session.id, award: session.award,
    body: { operation_id: crypto.randomUUID(), expected_revision: session.revision } }
  const draft: RecoveryDraft = { workflow: 'habit_session_operation', schemaVersion: 2, generation: crypto.randomUUID(),
    key: operationKey(lease.userId, vaultId, habitId), userId: lease.userId, vaultId, entityType: 'habit', entityId: habitId,
    title, baseRevision: session.revision, operationId: intent.body.operation_id,
    payload: { intent, body: JSON.stringify(intent.body), outcome: 'pending' }, savedAt: new Date().toISOString() }
  readHabitIntent(draft)
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  guard()
  return draft
}
export async function reopenRejectedHabitForm(draft: RecoveryDraft): Promise<RecoveryDraft> {
  readHabitIntent(draft)
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || draft.payload.outcome !== 'rejected' || !record(draft.payload.form)) {
    throw new Error('Resolve the original Habit outcome before entering another request.')
  }
  const form = draft.payload.form, editorId = 'habit-session-' + crypto.randomUUID()
  const next: RecoveryDraft = { ...draft, workflow: 'habit_session_form', operationId: undefined,
    key: draftKey(draft.userId, draft.vaultId, 'habit', draft.entityId, editorId), editorId, generation: crypto.randomUUID(),
    baseRevision: text(form.revision) ? form.revision : null, payload: { form: { ...structuredClone(form), requestId: crypto.randomUUID() } }, savedAt: new Date().toISOString() }
  readHabitSessionForm(next)
  await handoffDraft(draft, next, lease.isCurrent)
  guard()
  return next
}
export async function submitHabitIntent(draft: RecoveryDraft): Promise<{ cleanupWarning: string | null }> {
  const intent = readHabitIntent(draft), lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || !lease.isCurrent() || draft.payload.outcome !== 'pending'
    || draft.payload.body !== JSON.stringify(intent.body)) throw new Error('Review the original Habit request in its account before retrying.')
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body
    || current.payload.outcome !== 'pending') throw new Error('This original Habit record changed. Reopen Recovery.')
  const suffix = intent.kind === 'schedule' ? '/schedule' : intent.kind === 'session' ? '/sessions' : '/sessions/' + encodeURIComponent(intent.sessionId) + '/undo'
  let value: unknown
  try { value = await browserRequest<unknown>(root(draft.entityId) + suffix, { method: 'POST', body: String(draft.payload.body) }); guard() }
  catch (failure) {
    guard()
    if (failure instanceof BrowserRequestError && [409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, lease.isCurrent, lease.writer)
    }
    throw failure
  }
  if (!record(value) || value.operation_id !== intent.body.operation_id || value.habit_id !== draft.entityId || !revision(value.revision)
    || (intent.kind === 'schedule' && (value.schedule_id !== intent.body.operation_id || value.version !== intent.expectedVersion))
    || (intent.kind === 'session' && (value.session_id !== intent.body.operation_id || value.schedule_id !== intent.body.schedule_id
      || !decimal(value.amount) || exact(value.amount) !== exact(intent.body.amount) || !decimal(value.award)
      || !decimal(intent.award) || exact(value.award) !== exact(intent.award)))
    || (intent.kind === 'undo' && (value.session_id !== intent.sessionId || !decimal(value.reversed_xp) || exact(value.reversed_xp) !== exact(intent.award)))) {
    throw new Error('The Habit acknowledgment could not be verified. Keep its original request for retry.')
  }
  invalidateBrowserEntities()
  window.dispatchEvent(new Event(HABIT_SESSIONS_CHANGED))
  try {
    const removed = await removeDraft(draft.key, draft.generation)
    guard()
    return { cleanupWarning: removed ? null : 'The Habit change is saved, but a newer Recovery record remains.' }
  }
  catch { guard(); return { cleanupWarning: 'The Habit change is saved, but its local record could not be cleared. Checking it again uses the original request.' } }
}
