import { Temporal } from 'temporal-polyfill'
import { BrowserRequestError, browserDraftAuthority, browserDraftLease, browserRequest, browserSessionGuard, type BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, handoffDraft, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { invalidateBrowserEntities } from './browserRepository'
import { questScheduleInstant } from '../utils/questSchedule'
import { isDateValue } from '../utils/civilDate'

export interface PageQuestSource { id: string; vault_id: string; title: string; revision: string; exclude_from_ai: boolean }
export interface PageQuestForm {
  identity: { id: string; operationId: string; linkId: string }
  source: PageQuestSource
  title: string; description: string; priority: 'none' | 'low' | 'medium' | 'high' | 'urgent'
  dueLocal: string; timeZone: string; collectionId: string | null; addToMyDay: boolean
  steps: { id: string; title: string }[]
}
export interface PageQuestRequest {
  operation_id: string; source_page_id: string; expected_source_revision: string; link_id: string
  title: string; description: string | null; priority: PageQuestForm['priority']; due_date: string | null
  my_day_date: string | null; collection_id: string | null; steps: { id: string; title: string }[]
}
export interface PageQuestReceipt { id: string; revision: string; link_id: string; step_ids: string[] }
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const revision = /^\d{13}:\d{6}:[^:\s]{1,128}$/
const priorities = new Set(['none', 'low', 'medium', 'high', 'urgent'])
const staleSource = 'The source Page changed. Refresh the preview before saving.'
function object(value: unknown): value is Record<string, unknown> { return Boolean(value && typeof value === 'object' && !Array.isArray(value)) }
function keys(value: Record<string, unknown>, expected: string[]) { return Object.keys(value).every(key => expected.includes(key)) }
function raw(value: unknown, size: number): value is string {
  return typeof value === 'string' && Array.from(value).length <= size && !/[\uD800-\uDFFF]/u.test(value)
}
function identity(value: unknown): value is string { return typeof value === 'string' && uuid.test(value) }
function source(value: unknown): value is PageQuestSource {
  return object(value) && keys(value, ['id', 'vault_id', 'title', 'revision', 'exclude_from_ai'])
    && identity(value.id) && identity(value.vault_id) && raw(value.title, 16_000)
    && typeof value.revision === 'string' && revision.test(value.revision) && typeof value.exclude_from_ai === 'boolean'
}
function form(value: unknown): value is PageQuestForm {
  if (!object(value) || !keys(value, ['identity', 'source', 'title', 'description', 'priority', 'dueLocal', 'timeZone', 'collectionId', 'addToMyDay', 'steps'])
    || !object(value.identity) || !keys(value.identity, ['id', 'operationId', 'linkId'])
    || ![value.identity.id, value.identity.operationId, value.identity.linkId].every(identity)
    || !source(value.source) || !raw(value.title, 200) || !raw(value.description, 16_000)
    || typeof value.priority !== 'string' || !priorities.has(value.priority) || !raw(value.dueLocal, 64)
    || !raw(value.timeZone, 80) || !(value.collectionId === null || identity(value.collectionId))
    || typeof value.addToMyDay !== 'boolean' || !Array.isArray(value.steps) || value.steps.length > 64
    || value.steps.some(step => !object(step) || !keys(step, ['id', 'title']) || !identity(step.id) || !raw(step.title, 200))) return false
  const ids = [value.identity.id, value.identity.operationId, value.identity.linkId, ...value.steps.map(step => step.id)]
  if (new Set(ids).size !== ids.length || ids.includes(value.source.id)) return false
  try { new Intl.DateTimeFormat(undefined, { timeZone: value.timeZone }); return true } catch { return false }
}
function originalOwner(draft: RecoveryDraft) {
  return draft.schemaVersion === 2 && Boolean(draft.generation && draft.editorId) && draft.entityType === 'page_quest'
    && identity(draft.vaultId) && identity(draft.entityId) && draft.baseRevision === null && draft.baseline === null && !draft.pendingOperationId
}
export function newPageQuestForm(current: PageQuestSource): PageQuestForm {
  return { identity: { id: crypto.randomUUID(), operationId: crypto.randomUUID(), linkId: crypto.randomUUID() },
    source: structuredClone(current), title: Array.from(current.title).slice(0, 200).join(''), description: '', priority: 'none',
    dueLocal: '', timeZone: Temporal.Now.timeZoneId(), collectionId: null, addToMyDay: false, steps: [] }
}
export function readPageQuestForm(draft: RecoveryDraft): PageQuestForm {
  const value = draft.payload.form
  if (draft.workflow !== 'page_quest_form' || !originalOwner(draft) || draft.operationId
    || !keys(draft.payload, ['form']) || !form(value) || value.identity.id !== draft.entityId || value.source.vault_id !== draft.vaultId
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'page_quest', draft.entityId, draft.editorId)) {
    throw new Error('This private Quest preview cannot be edited by this version. Export it to preserve the input.')
  }
  return structuredClone(value)
}
function rawDraft(userId: string, vaultId: string, editorId: string, value: PageQuestForm): RecoveryDraft {
  return { key: draftKey(userId, vaultId, 'page_quest', value.identity.id, editorId),
    userId, vaultId, entityType: 'page_quest', entityId: value.identity.id, editorId,
    workflow: 'page_quest_form', schemaVersion: 2, generation: crypto.randomUUID(), baseline: null, baseRevision: null,
    title: (value.title.trim() || 'Private Quest') + ' · Preview', payload: { form: structuredClone(value) }, savedAt: new Date().toISOString() }
}
export class PageQuestCheckpoint extends DraftCheckpoint<PageQuestForm> {
  constructor(lease: BrowserDraftLease, vaultId: string, previous: RecoveryDraft | null, editorId: string) {
    super(lease, previous, async (value, retained, current) => {
      const draft = rawDraft(lease.userId, vaultId, editorId, value)
      readPageQuestForm(draft)
      if (retained && (retained.key !== draft.key || retained.userId !== lease.userId
        || JSON.stringify(readPageQuestForm(retained).source) !== JSON.stringify(value.source))) {
        throw new Error('Reopen the original Page-to-Quest preview before keeping it.')
      }
      await saveDraft(draft, retained?.generation ?? null, current, lease.writer)
      return draft
    })
  }
}
export async function loadPageQuestSource(vaultId: string, pageId: string, signal?: AbortSignal) {
  const value = await browserRequest<unknown>(`/vaults/${encodeURIComponent(vaultId)}/page-quests/sources/${encodeURIComponent(pageId)}`, { signal, cache: 'no-store' })
  if (!source(value) || value.id !== pageId || value.vault_id !== vaultId) throw new Error('The source Page could not be verified.')
  return value
}
export function pageQuestRequest(value: PageQuestForm, current: PageQuestSource): PageQuestRequest {
  if (!form(value) || !source(current) || current.id !== value.source.id || current.vault_id !== value.source.vault_id) throw new Error('Reopen the original Page before reviewing this Quest.')
  if (!value.title.trim() || [value.title, value.description, ...value.steps.map(step => step.title)].some(text => text.includes('\0'))
    || value.steps.some(step => !step.title.trim())) throw new Error('Name the Quest and each step, and remove unsupported control characters.')
  return { operation_id: value.identity.operationId, source_page_id: current.id, expected_source_revision: current.revision,
    link_id: value.identity.linkId, title: value.title.trim(), description: value.description || null, priority: value.priority,
    due_date: questScheduleInstant(value.dueLocal, value.timeZone),
    my_day_date: value.addToMyDay ? Temporal.Now.plainDateISO(value.timeZone).toString() : null,
    collection_id: value.collectionId, steps: value.steps.map(step => ({ id: step.id, title: step.title.trim() })) }
}
function readOperation(draft: RecoveryDraft): { body: PageQuestRequest; form: PageQuestForm; source: PageQuestSource } {
  const value = draft.payload.form, current = draft.payload.source
  if (draft.workflow !== 'page_quest_operation' || !originalOwner(draft) || !form(value) || !source(current)
    || draft.key !== draftKey(draft.userId, draft.vaultId, 'page_quest', draft.entityId)
    || !identity(draft.operationId) || value.identity.operationId !== draft.operationId || value.identity.id !== draft.entityId
    || value.source.vault_id !== draft.vaultId || current.id !== value.source.id || current.vault_id !== draft.vaultId
    || !['pending', 'rejected'].includes(String(draft.payload.outcome)) || typeof draft.payload.body !== 'string'
    || !keys(draft.payload, ['form', 'source', 'body', 'outcome', 'rejection'])) throw new Error('The original Quest save could not be verified. Export its recovery record.')
  const body: unknown = JSON.parse(draft.payload.body)
  if (!object(body) || !keys(body, ['operation_id', 'source_page_id', 'expected_source_revision', 'link_id', 'title', 'description', 'priority', 'due_date', 'my_day_date', 'collection_id', 'steps'])
    || body.operation_id !== draft.operationId || body.source_page_id !== current.id || body.expected_source_revision !== current.revision
    || body.link_id !== value.identity.linkId || body.title !== value.title.trim() || body.description !== (value.description || null)
    || body.priority !== value.priority || body.collection_id !== value.collectionId
    || JSON.stringify(body.steps) !== JSON.stringify(value.steps.map(step => ({ id: step.id, title: step.title.trim() })))
    || (value.dueLocal === '' ? body.due_date !== null : typeof body.due_date !== 'string' || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(body.due_date) || !Number.isFinite(Date.parse(body.due_date)))
    || (value.addToMyDay ? typeof body.my_day_date !== 'string' || !isDateValue(body.my_day_date) : body.my_day_date !== null)) {
    throw new Error('The original Quest request changed. Export it before starting another preview.')
  }
  return { body: body as unknown as PageQuestRequest, form: structuredClone(value), source: structuredClone(current) }
}
export async function stagePageQuest(raw: RecoveryDraft, current: PageQuestSource, approved: PageQuestRequest) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== raw.userId || lease.isExpired()) throw new Error('Unlock the original workspace before saving.')
  const value = readPageQuestForm(raw)
  const body = pageQuestRequest(value, current)
  if (JSON.stringify(body) !== JSON.stringify(approved)) throw new Error('The preview changed, including its My Day date. Review it again.')
  const draft: RecoveryDraft = { ...raw, key: draftKey(raw.userId, raw.vaultId, 'page_quest', raw.entityId),
    workflow: 'page_quest_operation', generation: crypto.randomUUID(), operationId: value.identity.operationId,
    title: value.title.trim(), payload: { form: value, source: structuredClone(current), body: JSON.stringify(body), outcome: 'pending' }, savedAt: new Date().toISOString() }
  readOperation(draft)
  await handoffDraft(raw, draft, lease.isCurrent)
  guard()
  return draft
}
export async function submitPageQuest(draft: RecoveryDraft) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || lease.isExpired()) throw new Error('Open the original workspace before checking this save.')
  const request = readOperation(draft), stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation || stored.userId !== draft.userId || stored.vaultId !== draft.vaultId
    || stored.operationId !== draft.operationId || stored.entityId !== draft.entityId || JSON.stringify(stored.payload) !== JSON.stringify(draft.payload)) {
    throw new Error('The saved operation changed. Reopen Recovery drafts before retrying.')
  }
  readOperation(stored)
  let result: PageQuestReceipt
  try {
    result = await browserRequest<PageQuestReceipt>(`/vaults/${encodeURIComponent(draft.vaultId)}/page-quests/${encodeURIComponent(draft.entityId)}`, {
      method: 'PUT', body: String(draft.payload.body), cache: 'no-store',
    })
  } catch (failure) {
    guard()
    if (failure instanceof BrowserRequestError && failure.status === 409 && failure.message === staleSource) {
      await saveDraft({ ...draft, generation: crypto.randomUUID(), payload: { ...draft.payload, outcome: 'rejected', rejection: 'source_changed' } }, draft.generation, lease.isCurrent)
    }
    throw failure
  }
  guard()
  if (result?.id !== draft.entityId || !revision.test(result.revision) || result.link_id !== request.body.link_id
    || JSON.stringify(result.step_ids) !== JSON.stringify(request.body.steps.map(step => step.id))) throw new Error('The acknowledgment could not be verified. Check the unchanged original save.')
  invalidateBrowserEntities()
  const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
  guard()
  return { saved: result, cleanupWarning: cleared ? null : 'The Quest was saved. Its local receipt can be checked again.' }
}
export function inspectPageQuestOperation(draft: RecoveryDraft) { return readOperation(draft) }
export async function exportPageQuestOperation(draft: RecoveryDraft, download: (verified: RecoveryDraft) => void) {
  const authority = browserDraftAuthority(draft.userId)
  await authority.verify()
  const stored = await readDraft(draft.key)
  authority.assertCurrent()
  if (!stored || stored.userId !== draft.userId || stored.vaultId !== draft.vaultId || stored.entityId !== draft.entityId
    || stored.operationId !== draft.operationId || stored.generation !== draft.generation
    || JSON.stringify(stored.payload) !== JSON.stringify(draft.payload)) throw new Error('This save record changed. Reopen Recovery drafts before exporting.')
  readOperation(stored)
  download(stored)
}
export async function reopenRejectedPageQuest(draft: RecoveryDraft) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || lease.isExpired()) throw new Error('Open the original workspace before reviewing this save.')
  const prior = readOperation(draft)
  if (draft.payload.outcome !== 'rejected' || draft.payload.rejection !== 'source_changed') throw new Error('Resolve the original operation before editing its request.')
  const value = { ...prior.form, identity: { ...prior.form.identity, operationId: crypto.randomUUID() } }
  const next = rawDraft(draft.userId, draft.vaultId, draft.editorId!, value)
  readPageQuestForm(next)
  await handoffDraft(draft, next, lease.isCurrent)
  guard()
  return next
}
