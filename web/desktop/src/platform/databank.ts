import { BrowserRequestError, browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { pendingCaptureArchive } from './capturePending'
import { draftKey, handoffDraft, listDrafts, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { invalidateBrowserEntities } from './browserRepository'

export type PropertyKind = 'text' | 'number' | 'date' | 'select' | 'checkbox' | 'relation' | 'formula' | 'rollup'
export type PropertyValue = string | string[] | number | boolean | null
export type PropertyValues = Record<string, PropertyValue>

export type FormulaBinaryOperator = 'add' | 'subtract' | 'multiply' | 'divide' | 'equal' | 'not_equal' | 'less' | 'less_equal' | 'greater' | 'greater_equal'
export type FormulaExpression =
  | { op: 'constant'; value: number | boolean | null }
  | { op: 'property'; property_id: string }
  | { op: FormulaBinaryOperator; left: FormulaExpression; right: FormulaExpression }
  | { op: 'if'; condition: FormulaExpression; when_true: FormulaExpression; when_false: FormulaExpression }
export interface FormulaDefinition { version: 1; result_kind: 'number' | 'checkbox'; expression: FormulaExpression }
export interface RollupDefinition {
  version: 1; relation_property_id: string; operator: 'count' | 'sum' | 'min' | 'max' | 'average'
  target_property_id?: string
}
export interface ComputedReading {
  value: number | boolean | null
  error: string | null
  partial: boolean
  source_revision: string
  ai_excluded: boolean
  inputs: {
    record_id: string; property_id: string | null; property_name: string; record_title: string
    value: number | boolean | null; page_revision: string; record_revision: number; schema_revision: number
  }[]
}

export interface PropertyDefinition {
  id: string
  name: string
  kind: PropertyKind
  options: { id: string; label: string }[]
  target_collection_id: string | null
  target_kind?: 'page' | 'canvas' | null
  multiple?: boolean
  formula?: FormulaDefinition | null
  rollup?: RollupDefinition | null
}

export interface Collection {
  id: string
  vault_id: string
  name: string
  properties: PropertyDefinition[]
  revision: number
  schema_revision: number
  is_deleted: boolean
}

export interface CollectionRecord {
  id: string
  title: string
  page_revision: string
  revision: number
  values: PropertyValues
  unavailable_relations: string[]
  historical_value_count: number
  has_capture_source: boolean
  computed?: Record<string, ComputedReading>
}

export interface RecordHistory {
  values: {
    property_id: string
    property_name: string
    kind: PropertyKind
    value: PropertyValue
    from_schema_revision: number
    unavailable: boolean
  }[]
  before: number | null
}

export interface FilingPreview {
  capture_id: string
  capture_revision: string
  title: string
  body: string
}

export type CaptureDisposition = 'keep' | 'archive'

export interface CaptureReference {
  capture_id: string
  capture_revision: string
  disposition: CaptureDisposition
  available: boolean
  title: string | null
}

export interface ViewFilter {
  property_id: string
  operator: 'equals' | 'contains' | 'greater' | 'less' | 'empty'
  value: PropertyValue
}

export interface ViewSort {
  property_id: string | null
  direction: 'asc' | 'desc'
}

export interface ViewFilterGroup {
  operator: 'and' | 'or'
  filters: ViewFilter[]
}

export interface ViewConfiguration {
  layout: 'table' | 'board' | 'calendar'
  group_property_id: string | null
  date_property_id: string | null
  filters: ViewFilter[]
  sort: ViewSort
  additional_sorts?: ViewSort[]
  filter_operator?: 'and' | 'or' | null
  filter_groups?: ViewFilterGroup[]
}

export interface SavedCollectionView {
  id: string
  name: string
  revision: number
  schema_revision: number
  config: ViewConfiguration
  needs_review: boolean
}

export interface SchemaReview {
  review_fingerprint: string
  affected_records: number
  preserved_values: number
  converted_values: number
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
type CollectionMutation = 'create' | 'rename' | 'lifecycle' | 'schema'
type DatabankMutation = CollectionMutation | 'record-create' | 'record-update' | 'view-create' | 'view-update' | 'view-archive' | 'record-capture'
const mutations: Record<DatabankMutation, 'POST' | 'PUT' | 'PATCH'> = {
  create: 'PUT', rename: 'PATCH', lifecycle: 'POST', schema: 'PUT',
  'record-create': 'PUT', 'record-update': 'PATCH', 'record-capture': 'PUT',
  'view-create': 'PUT', 'view-update': 'PATCH', 'view-archive': 'POST',
}

function collectionRoot(vaultId: string) {
  return '/vaults/' + encodeURIComponent(vaultId) + '/databank/collections'
}

function collectionPath(vaultId: string, collectionId: string) {
  return collectionRoot(vaultId) + '/' + encodeURIComponent(collectionId)
}

interface PageQuery {
  after?: string; signal?: AbortSignal; schemaRevision?: number
  view?: { id: string; revision: number }
  dateFrom?: string
  dateTo?: string
  afterCursor?: string
}

export function listCollections(vaultId: string, deleted: boolean, query: PageQuery = {}) {
  const params = new URLSearchParams({ deleted: String(deleted), limit: '50' })
  if (query.after) params.set('after', query.after)
  return browserRequest<Collection[]>(collectionRoot(vaultId) + '?' + params.toString(), { signal: query.signal, cache: 'no-store' })
}

export function loadCollection(vaultId: string, collectionId: string, signal?: AbortSignal) {
  return browserRequest<Collection>(collectionPath(vaultId, collectionId), { signal, cache: 'no-store' })
}

export function listSavedViews(vaultId: string, collectionId: string, query: PageQuery = {}) {
  const suffix = query.after ? '?after=' + encodeURIComponent(query.after) : ''
  return browserRequest<SavedCollectionView[]>(collectionPath(vaultId, collectionId) + '/views' + suffix,
    { signal: query.signal, cache: 'no-store' })
}

export function loadSavedView(vaultId: string, collectionId: string, viewId: string, signal?: AbortSignal) {
  return browserRequest<SavedCollectionView>(
    collectionPath(vaultId, collectionId) + '/views/' + encodeURIComponent(viewId), { signal, cache: 'no-store' },
  )
}

export function loadCollectionSnapshot(vaultId: string, collectionId: string, query: PageQuery = {}) {
  const params = new URLSearchParams({ limit: '50' })
  if (query.after) params.set('after', query.after)
  if (query.schemaRevision) params.set('schema_revision', String(query.schemaRevision))
  if (query.view) {
    params.set('view_id', query.view.id)
    params.set('view_revision', String(query.view.revision))
    if (query.afterCursor) params.set('after_cursor', query.afterCursor)
  }
  if (query.dateFrom && query.dateTo) {
    params.set('date_from', query.dateFrom)
    params.set('date_to', query.dateTo)
  }
  return browserRequest<{ collection: Collection; records: CollectionRecord[]; active_view: SavedCollectionView | null; after_cursor: string | null }>(
    collectionPath(vaultId, collectionId) + '/records?' + params.toString(), { signal: query.signal, cache: 'no-store' },
  )
}

export function previewCollectionSchema(vaultId: string, collectionId: string, revision: number,
                                        properties: PropertyDefinition[], signal?: AbortSignal) {
  return browserRequest<SchemaReview>(collectionPath(vaultId, collectionId) + '/schema/preview', {
    method: 'POST', body: JSON.stringify({ expected_revision: revision, properties }), signal, cache: 'no-store',
  })
}

export function listRecordOptions(vaultId: string, collectionId: string, query: PageQuery & { current?: string } = {}) {
  const params = new URLSearchParams()
  if (query.after) params.set('after', query.after)
  if (query.current) params.set('current', query.current)
  return browserRequest<{ id: string; title: string }[]>(
    collectionPath(vaultId, collectionId) + '/record-options?' + params.toString(),
    { signal: query.signal, cache: 'no-store' },
  )
}

export function listRelationOptions(vaultId: string, collectionId: string, propertyId: string,
                                    query: PageQuery & { current?: string } = {}) {
  const params = new URLSearchParams()
  if (query.after) params.set('after', query.after)
  if (query.current) params.set('current', query.current)
  return browserRequest<{ id: string; title: string }[]>(
    collectionPath(vaultId, collectionId) + '/relation-options/' + encodeURIComponent(propertyId) + '?' + params.toString(),
    { signal: query.signal, cache: 'no-store' },
  )
}

export function loadRecordHistory(vaultId: string, collectionId: string, recordId: string,
                                  before?: number, signal?: AbortSignal) {
  const suffix = before === undefined ? '' : '?before=' + before
  return browserRequest<RecordHistory>(
    collectionPath(vaultId, collectionId) + '/records/' + encodeURIComponent(recordId) + '/history' + suffix,
    { signal, cache: 'no-store' },
  )
}

export function loadFilingPreview(vaultId: string, captureId: string, signal?: AbortSignal) {
  return browserRequest<FilingPreview>(
    collectionRoot(vaultId) + '/capture-preview/' + encodeURIComponent(captureId),
    { signal, cache: 'no-store' },
  )
}

export function inspectCaptureReference(vaultId: string, collectionId: string, recordId: string, signal?: AbortSignal) {
  return browserRequest<CaptureReference>(
    collectionPath(vaultId, collectionId) + '/records/' + encodeURIComponent(recordId) + '/capture-source',
    { signal, cache: 'no-store' },
  )
}

function mutationFor(value: unknown): DatabankMutation | null {
  if (typeof value !== 'string' || !Object.hasOwn(mutations, value)) return null
  return value as DatabankMutation
}

function requestFor(draft: RecoveryDraft) {
  const kind = mutationFor(draft.payload.kind)
  const collectionId = draft.payload.collectionId
  const body = draft.payload.body
  if (draft.workflow !== 'databank_operation' || !kind || draft.payload.outcome !== 'pending' ||
      typeof collectionId !== 'string' || !uuid.test(collectionId) || !uuid.test(draft.vaultId) ||
      !uuid.test(draft.entityId) || !draft.operationId || !uuid.test(draft.operationId) || typeof body !== 'string') {
    throw new Error('This saved Databank operation cannot be verified.')
  }
  const decoded: unknown = JSON.parse(body)
  if (!decoded || typeof decoded !== 'object' || !('operation_id' in decoded) || decoded.operation_id !== draft.operationId) {
    throw new Error('The saved Databank operation identifier changed.')
  }
  let captureId: string | undefined
  let path = collectionPath(draft.vaultId, collectionId)
  if (kind === 'record-create' || kind === 'record-update' || kind === 'record-capture') {
    path += '/records/' + encodeURIComponent(draft.entityId)
    if (kind === 'record-capture') {
      if (!('capture_id' in decoded) || typeof decoded.capture_id !== 'string' || !uuid.test(decoded.capture_id)) {
        throw new Error('The saved source Capture could not be verified.')
      }
      captureId = decoded.capture_id
      path += '/from-capture'
    }
  } else if (kind === 'view-create' || kind === 'view-update' || kind === 'view-archive') {
    path += '/views/' + encodeURIComponent(draft.entityId)
    if (kind === 'view-archive') path += '/archive'
  } else {
    if (collectionId !== draft.entityId) throw new Error('The saved Collection identifier changed.')
    if (kind === 'lifecycle' || kind === 'schema') path += '/' + kind
  }
  return { path, method: mutations[kind], body, captureId }
}

export async function stageDatabankChange(
  vaultId: string, collectionId: string, entityId: string, kind: DatabankMutation, title: string,
  fields: Record<string, unknown>,
  source?: RecoveryDraft,
) {
  const lease = browserDraftLease()
  if (!lease || lease.isExpired()) throw new Error('Unlock the workspace before saving.')
  const guard = browserSessionGuard()
  const operationId = crypto.randomUUID()
  const draft: RecoveryDraft = {
    workflow: 'databank_operation', schemaVersion: 2, generation: crypto.randomUUID(),
    key: draftKey(lease.userId, vaultId, 'databank', entityId), userId: lease.userId,
    vaultId, entityType: 'databank', entityId, title, operationId, baseRevision: null,
    payload: { kind, collectionId, outcome: 'pending', body: JSON.stringify({ ...fields, operation_id: operationId }) },
    savedAt: new Date().toISOString(),
  }
  const { captureId } = requestFor(draft)
  if (captureId && await pendingCaptureArchive(lease.userId, vaultId, captureId)) {
    throw new Error('Check the original Archive request in Recovery before filing this Capture.')
  }
  guard()
  if (source) {
    if (kind !== 'schema' || source.workflow !== 'databank_schema_form' || source.userId !== lease.userId
      || source.vaultId !== vaultId || source.entityId !== collectionId || !source.editorId
      || source.key !== draftKey(lease.userId, vaultId, 'databank', collectionId, source.editorId)) {
      throw new Error('Reopen the original schema form before saving.')
    }
    await handoffDraft(source, draft, lease.isCurrent)
  } else await saveDraft(draft, null, lease.isCurrent)
  guard()
  return draft
}

export async function pendingDatabankChanges(vaultId: string): Promise<RecoveryDraft[]> {
  const lease = browserDraftLease()
  if (!lease || lease.isExpired()) return []
  const guard = browserSessionGuard()
  const drafts = await listDrafts(lease.userId)
  guard()
  return drafts.filter(draft => draft.workflow === 'databank_operation' && draft.vaultId === vaultId)
}

export async function submitDatabankChange(draft: RecoveryDraft) {
  const lease = browserDraftLease()
  if (!lease || lease.userId !== draft.userId || lease.isExpired()) {
    throw new Error('Open the original workspace before retrying this change.')
  }
  const guard = browserSessionGuard()
  const { captureId, path, method, body } = requestFor(draft)
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.userId !== draft.userId ||
      current.payload.kind !== draft.payload.kind || current.payload.collectionId !== draft.payload.collectionId ||
      current.operationId !== draft.operationId || current.payload.body !== draft.payload.body || current.payload.outcome !== 'pending') {
    throw new Error('The local operation changed. Reopen Databank before retrying.')
  }
  if (captureId && await pendingCaptureArchive(draft.userId, draft.vaultId, captureId)) {
    throw new Error('Check the original Archive request in Recovery before filing this Capture.')
  }
  guard()
  let saved: { id: string; revision: number }
  try {
    saved = await browserRequest<{ id: string; revision: number }>(path, { method, body, cache: 'no-store' })
  } catch (failure) {
    guard()
    // Permission and lookup failures can occur before receipt lookup. They
    // cannot prove that a previous submission did not commit.
    if (failure instanceof BrowserRequestError && [400, 409, 422].includes(failure.status)) {
      await saveDraft({ ...draft, payload: { ...draft.payload, outcome: 'rejected' } }, draft.generation, lease.isCurrent)
    }
    throw failure
  }
  guard()
  if (saved?.id !== draft.entityId || !Number.isInteger(saved.revision) || saved.revision < 1) {
    throw new Error('The acknowledgment could not be verified. Retry the original change.')
  }
  if (draft.payload.kind === 'record-create' || draft.payload.kind === 'record-capture') invalidateBrowserEntities()
  const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
  guard()
  return { saved, cleanupWarning: cleared ? null : 'The change was saved. Its local receipt can be checked again.' }
}
