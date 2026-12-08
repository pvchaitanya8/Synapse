import type { Habit } from '../types/workspace'
import type { HabitDraft } from '../utils/habitDraft'
import type { BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue } from './recoveryMerge'

export type HabitFormIdentity = { id: string; createdAt: string; timezone: string }
export type HabitFormRecord = { fields: HabitDraft; identity: HabitFormIdentity; baseline: Habit | null }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:]+$/
function record(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) }

export function newHabitFormIdentity(): HabitFormIdentity {
  return { id: crypto.randomUUID(), createdAt: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }
}

export function habitEditForm(habit: Habit): HabitFormRecord {
  return { fields: { name: habit.name, targetFrequency: habit.target_frequency, targetCount: String(habit.target_count),
    recurrenceRule: habit.recurrence_rule ?? '', colorKey: habit.color || 'default' }, baseline: structuredClone(habit),
    identity: { id: habit.id, createdAt: habit.created_at, timezone: habit.timezone } }
}

/** Validate envelope ownership/shape, not the user's still-invalid raw input. */
export function readHabitForm(draft: RecoveryDraft): HabitFormRecord {
  const { fields, identity } = draft.payload, baseline = draft.baseline
  if (draft.workflow !== 'habit_form' || draft.schemaVersion !== 2 || !draft.generation
    || draft.entityType !== 'habit' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.operationId || draft.pendingOperationId || !record(fields) || !record(identity)
    || identity.id !== draft.entityId || typeof identity.createdAt !== 'string' || !Number.isFinite(Date.parse(identity.createdAt))
    || typeof identity.timezone !== 'string' || !identity.timezone.trim()
    || Object.keys(identity).some(key => !['id', 'createdAt', 'timezone'].includes(key))
    || Object.keys(draft.payload).some(key => !['fields', 'identity'].includes(key))
    || !['name', 'targetFrequency', 'targetCount', 'recurrenceRule', 'colorKey'].every(key => typeof fields[key] === 'string')
    || Object.keys(fields).some(key => !['name', 'targetFrequency', 'targetCount', 'recurrenceRule', 'colorKey'].includes(key))
    || !['daily', 'weekly', 'monthly', 'custom'].includes(String(fields.targetFrequency))
    || (baseline === null && draft.baseRevision !== null)
    || (baseline !== null && (!record(baseline) || baseline.id !== draft.entityId || baseline.vault_id !== draft.vaultId
      || baseline.user_id !== draft.userId || baseline.is_deleted !== false || typeof baseline.name !== 'string'
      || typeof baseline.hlc_timestamp !== 'string' || !hlc.test(baseline.hlc_timestamp) || baseline.hlc_timestamp !== draft.baseRevision
      || baseline.created_at !== identity.createdAt || baseline.timezone !== identity.timezone
      || !Number.isInteger(baseline.target_count) || Number(baseline.target_count) < 1
      || !['daily', 'weekly', 'monthly', 'custom'].includes(String(baseline.target_frequency))))) {
    throw new Error('This Habit form cannot be edited by this version. Export it to preserve its input.')
  }
  try { new Intl.DateTimeFormat('en-US', { timeZone: identity.timezone }).format(new Date()) }
  catch { throw new Error('The original Habit timezone is unavailable. Export this form instead.') }
  return structuredClone({ fields, identity, baseline }) as unknown as HabitFormRecord
}

export async function keepHabitForm(options: {
  lease: BrowserDraftLease; vaultId: string; editorId: string; values: HabitFormRecord
  previous?: RecoveryDraft | null; isCurrent: () => boolean
}): Promise<RecoveryDraft> {
  const { lease, vaultId, editorId, values, previous, isCurrent } = options
  const current = () => lease.isCurrent() && isCurrent()
  if (!current()) throw new Error('The workspace session changed.')
  const key = draftKey(lease.userId, vaultId, 'habit', values.identity.id, editorId)
  const draft: RecoveryDraft = { key, workflow: 'habit_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
    userId: lease.userId, vaultId, entityType: 'habit', entityId: values.identity.id,
    title: values.fields.name.trim() || values.baseline?.name || 'New habit', savedAt: new Date().toISOString(),
    baseline: values.baseline ? { ...values.baseline } : null, baseRevision: values.baseline?.hlc_timestamp ?? null,
    payload: { fields: { ...values.fields }, identity: { ...values.identity } } }
  readHabitForm(draft)
  if (previous) {
    const original = readHabitForm(previous)
    if (previous.key !== key || previous.userId !== lease.userId || previous.vaultId !== vaultId || previous.editorId !== editorId
      || !equalRecoveryValue(original.identity, values.identity) || !equalRecoveryValue(original.baseline, values.baseline)) {
      throw new Error('Reopen the original Habit form before keeping new changes.')
    }
  }
  await saveDraft(draft, previous?.generation ?? null, current, lease.writer)
  if (!current()) throw new Error('The workspace session changed.')
  return draft
}

export class HabitFormCheckpoint extends DraftCheckpoint<HabitFormRecord> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null = null,
    editorId = previous?.editorId ?? `habit-form-${crypto.randomUUID()}`) {
    super(lease, previous, (values, retained, current) => keepHabitForm({ lease, vaultId, editorId,
      values, previous: retained, isCurrent: current }))
  }
}
