import type { Collection, FormulaExpression, PropertyDefinition } from './databank'
import type { BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, saveDraft, type RecoveryDraft } from './drafts'
import { equalRecoveryValue, type RecoveryField } from './recoveryMerge'

export interface DatabankSchemaFormValues {
  baseline: Collection
  properties: PropertyDefinition[]
  numericInputs: Record<string, string>
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const kinds = new Set(['text', 'number', 'date', 'select', 'checkbox', 'relation', 'formula', 'rollup'])
const binary = new Set(['add', 'subtract', 'multiply', 'divide', 'equal', 'not_equal', 'less', 'less_equal', 'greater', 'greater_equal'])
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every(key => allowed.includes(key))
}
export function numericLiteral(raw: string): number | null {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())) return null
  const value = Number(raw)
  return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : null
}
export function boundedFormulaExpression(value: unknown): value is FormulaExpression {
  const pending = [{ value, depth: 1 }]
  let count = 0
  while (pending.length) {
    const next = pending.pop()!
    if (++count > 128 || next.depth > 16 || !object(next.value)) return false
    const node = next.value
    if (node.op === 'constant') {
      if (!keys(node, ['op', 'value']) || !(node.value === null || typeof node.value === 'boolean'
        || (typeof node.value === 'number' && Number.isFinite(node.value) && Math.abs(node.value) <= Number.MAX_SAFE_INTEGER))) return false
    } else if (node.op === 'property') {
      if (!keys(node, ['op', 'property_id']) || typeof node.property_id !== 'string') return false
    } else {
      const children = node.op === 'if' ? ['condition', 'when_true', 'when_false'] : typeof node.op === 'string' && binary.has(node.op) ? ['left', 'right'] : null
      if (!children || !keys(node, ['op', ...children])) return false
      pending.push(...children.map(key => ({ value: node[key], depth: next.depth + 1 })))
    }
  }
  return true
}
function properties(value: unknown): value is PropertyDefinition[] {
  return Array.isArray(value) && value.length <= 64 && new Set(value.map(item => object(item) ? item.id : '')).size === value.length
    && value.every(item => object(item) && keys(item, ['id', 'name', 'kind', 'options', 'target_collection_id', 'target_kind', 'multiple', 'formula', 'rollup'])
      && typeof item.id === 'string' && uuid.test(item.id) && typeof item.name === 'string' && item.name.length <= 160
      && typeof item.kind === 'string' && kinds.has(item.kind)
      && (item.target_collection_id === null || typeof item.target_collection_id === 'string')
      && (item.target_kind === undefined || item.target_kind === null || item.target_kind === 'page' || item.target_kind === 'canvas')
      && (item.multiple === undefined || typeof item.multiple === 'boolean')
      && Array.isArray(item.options) && item.options.length <= 64
      && item.options.every(option => object(option) && keys(option, ['id', 'label']) && typeof option.id === 'string'
        && uuid.test(option.id) && typeof option.label === 'string' && option.label.length <= 160)
      && (item.formula == null || (object(item.formula) && keys(item.formula, ['version', 'result_kind', 'expression'])
        && item.formula.version === 1 && ['number', 'checkbox'].includes(String(item.formula.result_kind)) && boundedFormulaExpression(item.formula.expression)))
      && (item.rollup == null || (object(item.rollup) && keys(item.rollup, ['version', 'operator', 'relation_property_id', 'target_property_id'])
        && item.rollup.version === 1 && ['count', 'sum', 'min', 'max', 'average'].includes(String(item.rollup.operator))
        && typeof item.rollup.relation_property_id === 'string'
        && (item.rollup.target_property_id === undefined || typeof item.rollup.target_property_id === 'string'))))
}

function numericPaths(fields: PropertyDefinition[]) {
  const paths = new Map<string, number>()
  for (const field of fields) {
    if (!field.formula) continue
    const pending = [{ node: field.formula.expression, path: field.id + ':root' }]
    while (pending.length) {
      const { node, path } = pending.pop()!
      if (node.op === 'constant' && typeof node.value === 'number') paths.set(path, node.value)
      if ('left' in node) pending.push({ node: node.left, path: path + '.left' }, { node: node.right, path: path + '.right' })
      if (node.op === 'if') pending.push({ node: node.condition, path: path + '.condition' },
        { node: node.when_true, path: path + '.when_true' }, { node: node.when_false, path: path + '.when_false' })
    }
  }
  return paths
}

/** Raw incomplete forms have no operation identity and cannot be sent as a mutation. */
export function readDatabankSchemaForm(draft: RecoveryDraft): DatabankSchemaFormValues {
  const baseline = draft.baseline
  const { numericInputs, properties: fields } = draft.payload
  const validFields = properties(fields)
  const rawPaths = validFields ? numericPaths(fields) : new Map<string, number>()
  if (draft.workflow !== 'databank_schema_form' || draft.schemaVersion !== 2 || !draft.generation || !draft.editorId
    || draft.entityType !== 'databank' || !uuid.test(draft.entityId) || !uuid.test(draft.vaultId)
    || draft.operationId || draft.pendingOperationId || !keys(draft.payload, ['properties', 'numericInputs'])
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'databank', draft.entityId, draft.editorId)
    || !object(baseline) || baseline.id !== draft.entityId || baseline.vault_id !== draft.vaultId || baseline.is_deleted !== false
    || typeof baseline.name !== 'string' || !Number.isInteger(baseline.revision) || Number(baseline.revision) < 1
    || !Number.isInteger(baseline.schema_revision) || Number(baseline.schema_revision) < 1
    || draft.baseRevision !== String(baseline.revision) || !properties(baseline.properties) || !validFields
    || !object(numericInputs) || Object.keys(numericInputs).length > 8192
    || !Object.entries(numericInputs).every(([key, value]) => key.length <= 256 && typeof value === 'string'
      && value.length <= 256 && rawPaths.has(key) && (numericLiteral(value) === null || numericLiteral(value) === rawPaths.get(key)))) {
    throw new Error('This schema draft cannot be edited by this version. Export it to preserve its values.')
  }
  return structuredClone({ baseline, properties: fields, numericInputs }) as unknown as DatabankSchemaFormValues
}

export class DatabankSchemaCheckpoint extends DraftCheckpoint<DatabankSchemaFormValues> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null, editorId: string) {
    super(lease, previous, async (values, retained, current) => {
      const draft: RecoveryDraft = {
        key: draftKey(lease.userId, vaultId, 'databank', values.baseline.id, editorId),
        workflow: 'databank_schema_form', schemaVersion: 2, generation: crypto.randomUUID(), editorId,
        userId: lease.userId, vaultId, entityType: 'databank', entityId: values.baseline.id,
        title: values.baseline.name + ' · Schema', savedAt: new Date().toISOString(),
        baseRevision: String(values.baseline.revision), baseline: { ...values.baseline },
        payload: { properties: values.properties, numericInputs: values.numericInputs },
      }
      readDatabankSchemaForm(draft)
      if (retained && (retained.key !== draft.key || retained.userId !== lease.userId
        || !equalRecoveryValue(readDatabankSchemaForm(retained).baseline, values.baseline))) {
        throw new Error('Reopen the original schema draft before keeping changes.')
      }
      await saveDraft(draft, retained?.generation ?? null, current, lease.writer)
      return draft
    })
  }
}

/** Merge independent property changes; conflicting edits/deletion need an explicit whole-property choice. */
export function compareDatabankSchema(form: DatabankSchemaFormValues, saved: Collection): RecoveryField[] {
  const original = new Map(form.baseline.properties.map(property => [property.id, property]))
  const local = new Map(form.properties.map(property => [property.id, property]))
  const cloud = new Map(saved.properties.map(property => [property.id, property]))
  return [...new Set([...cloud.keys(), ...local.keys(), ...original.keys()])].map<RecoveryField>(key => {
    const a = original.get(key) ?? null, b = local.get(key) ?? null, c = cloud.get(key) ?? null
    const hasRawInput = Object.keys(form.numericInputs).some(path => path.startsWith(key + ':'))
    const localChanged = hasRawInput || !equalRecoveryValue(a, b), savedChanged = !equalRecoveryValue(a, c)
    const conflict = localChanged && savedChanged && !equalRecoveryValue(b, c)
    return { key, original: a, draft: b, saved: c, conflict, editable: true,
      choice: conflict ? null : localChanged ? 'draft' : 'saved' }
  })
}

export function mergeDatabankSchema(form: DatabankSchemaFormValues, fields: RecoveryField[]): DatabankSchemaFormValues {
  if (fields.some(field => !field.choice)) throw new Error('Choose a version for every conflicting property.')
  const merged = fields.map(field => field[field.choice!]).filter(value => value !== null)
  if (!properties(merged)) throw new Error('The combined schema exceeds the supported limits. Export the draft before editing.')
  const localIds = new Set(fields.filter(field => field.choice === 'draft').map(field => field.key))
  return { ...form, properties: merged, numericInputs: Object.fromEntries(Object.entries(form.numericInputs)
    .filter(([key]) => localIds.has(key.split(':')[0]))) }
}
