import type { NativeCaptureCloudComparison } from './nativeCaptureTriage'
import { equalRecoveryValue, type RecoveryField } from './recoveryMerge'

type Row = Readonly<Record<string, unknown>> | null
export interface CaptureComparisonSection {
  key: 'capture' | 'page' | 'block' | 'quest'
  label: string
  original: Row
  local: Row
  saved: Row
  fields: RecoveryField[]
}

const preferred = ['title', 'body', 'description', 'content', 'status', 'priority', 'due_date', 'start_date',
  'collection_id', 'folder_id', 'properties', 'is_deleted', 'is_triaged', 'triaged_to_type', 'triaged_to_id']

export function captureComparisonFields(original: object, local: object | null, saved: Row): RecoveryField[] {
  const before = Object.fromEntries(Object.entries(original)), current = local ? Object.fromEntries(Object.entries(local)) : null
  const keys = new Set([...Object.keys(before), ...Object.keys(current ?? {}), ...Object.keys(saved ?? {})])
  const ordered = [...preferred.filter(key => keys.delete(key)), ...keys]
  return ordered.filter(key => !equalRecoveryValue(before[key], current?.[key]) || !equalRecoveryValue(before[key], saved?.[key]))
    .map(key => ({ key, original: before[key], draft: current?.[key], saved: saved?.[key],
      editable: false, conflict: false, choice: null }))
}

/** Display whole values only. Comparison never prepares a merge or another filing. */
export function captureComparisonSections(comparison: NativeCaptureCloudComparison): CaptureComparisonSection[] {
  const { local, saved } = comparison
  const operation = local.entry.operation
  const section = (key: CaptureComparisonSection['key'], label: string, original: object, local: object | null, saved: Row): CaptureComparisonSection => {
    const before = Object.fromEntries(Object.entries(original)), current = local ? Object.fromEntries(Object.entries(local)) : null
    const fields = captureComparisonFields(original,local,saved)
    return { key, label, original: before, local: current, saved, fields }
  }
  const source = section('capture', 'Capture', operation.capture, local.capture, saved.capture)
  return operation.destination.kind === 'page'
    ? [source, section('page', 'Page', operation.destination.page, local.page, saved.page),
      section('block', 'Page block', operation.destination.block, local.block, saved.block)]
    : [source, section('quest', 'Quest', operation.destination.quest, local.quest, saved.quest)]
}
