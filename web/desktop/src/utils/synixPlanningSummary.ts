import type { SynixCalendarPlanningSummary, SynixMessage } from '../types/synix'
import { Temporal } from 'temporal-polyfill'
import { readCalendarWindow } from './synixCalendarWindow'

export function readPlanningSummary(raw: unknown): SynixCalendarPlanningSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  const keys = ['schema_version', 'vault_id', 'window', 'scope', 'coverage', 'limit_reasons', 'occurrence_count', 'snapshot_revision', 'captured_at', 'unavailable_capabilities']
  if (Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))
    || value.schema_version !== 1 || typeof value.vault_id !== 'string' || !value.vault_id
    || value.scope !== 'ai_eligible_calendar_only' || typeof value.coverage !== 'string' || !['complete_for_eligible_calendar', 'limited'].includes(value.coverage)
    || typeof value.occurrence_count !== 'number' || !Number.isInteger(value.occurrence_count) || value.occurrence_count < 0 || value.occurrence_count > 250
    || typeof value.snapshot_revision !== 'string' || !/^[0-9a-f]{64}$/.test(value.snapshot_revision)
    || typeof value.captured_at !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value.captured_at) || !Number.isFinite(Date.parse(value.captured_at))
    || !Array.isArray(value.limit_reasons) || new Set(value.limit_reasons).size !== value.limit_reasons.length
    || value.limit_reasons.some(reason => typeof reason !== 'string' || !['record_limit', 'occurrence_limit', 'expansion_limit'].includes(reason))
    || (value.coverage === 'limited') !== Boolean(value.limit_reasons.length)
    || !Array.isArray(value.unavailable_capabilities) || value.unavailable_capabilities.length !== 2
    || !value.unavailable_capabilities.includes('complete_free_busy') || !value.unavailable_capabilities.includes('time_blocks')) return null
  try {
    Temporal.Instant.from(value.captured_at)
    return { schema_version: 1, vault_id: value.vault_id, window: readCalendarWindow(value.window), scope: 'ai_eligible_calendar_only',
      coverage: value.coverage as SynixCalendarPlanningSummary['coverage'], limit_reasons: value.limit_reasons as SynixCalendarPlanningSummary['limit_reasons'],
      occurrence_count: value.occurrence_count, snapshot_revision: value.snapshot_revision, captured_at: value.captured_at,
      unavailable_capabilities: ['complete_free_busy', 'time_blocks'] }
  } catch { return null }
}

export function normalizePlanningSummary(message: SynixMessage): SynixMessage {
  const { planning_context: raw, planning_context_status: status, ...rest } = message
  if (message.role !== 'assistant' || (raw == null && status == null)) return rest
  const summary = readPlanningSummary(raw)
  return summary && status === 'available' ? { ...rest, planning_context: summary, planning_context_status: 'available' }
    : { ...rest, planning_context: null, planning_context_status: 'unavailable' }
}
