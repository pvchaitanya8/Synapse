import type { RecoveryDraft } from './drafts'

export type RecoveryChoice = 'draft' | 'saved'
export function recoveryLabel(key: string) { return key.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase()) }
export interface RecoveryField {
  key: string
  original: unknown
  draft: unknown
  saved: unknown
  conflict: boolean
  editable: boolean
  choice: RecoveryChoice | null
}
export interface RecoverySnapshot {
  state: 'available' | 'deleted' | 'missing'
  entity: Record<string, unknown> | null
  revision: string | null
  editable_fields: string[]
}

// Object key order is not meaningful; array order and opaque content are.
export function equalRecoveryValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => equalRecoveryValue(value, right[index]))
  }
  const a = left as Record<string, unknown>
  const b = right as Record<string, unknown>
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && equalRecoveryValue(a[key], b[key]))
}

export function compareRecovery(draft: RecoveryDraft, current: RecoverySnapshot): RecoveryField[] {
  const baselineKnown = draft.schemaVersion === 2 && draft.baseline !== undefined
  const saved = current.entity ?? {}
  return Object.keys(draft.payload).filter(key => !equalRecoveryValue(draft.payload[key], saved[key])).map(key => {
    const original = draft.baseline?.[key]
    const localChanged = !baselineKnown || !equalRecoveryValue(draft.payload[key], original)
    const savedChanged = !baselineKnown || !equalRecoveryValue(saved[key], original)
    const editable = current.editable_fields.includes(key)
    const conflict = editable && localChanged && savedChanged
    return { key, original, draft: draft.payload[key], saved: saved[key], editable, conflict, choice: !editable || !localChanged ? 'saved' : conflict ? null : 'draft' }
  })
}

export function retainRecoveryChoices(fields: RecoveryField[], previous: RecoveryField[]): RecoveryField[] {
  return fields.map(field => {
    const retained = previous.find(item => item.key === field.key && equalRecoveryValue(item.draft, field.draft))
    return field.editable && retained?.choice ? { ...field, choice: retained.choice } : field
  })
}

export function mergeRecovery(current: RecoverySnapshot, fields: RecoveryField[]): Record<string, unknown> {
  if (current.state !== 'available' || !current.entity) throw new Error('This item must be restored before recovery.')
  const result = structuredClone(current.entity)
  for (const field of fields) {
    if (!field.editable) continue
    if (!field.choice) throw new Error('Choose a version for every conflicting field.')
    if (field.choice === 'draft') result[field.key] = structuredClone(field.draft)
  }
  return result
}
