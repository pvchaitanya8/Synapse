import { browserDraftLease, browserRequest, browserSessionGuard, type BrowserDraftLease } from './browserSession'
import { DraftCheckpoint } from './draftCheckpoint'
import { draftKey, handoffDraft, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import { invalidateBrowserCalendar } from './browserRepository'
import { dateTimeLocalValue, resolveCalendarSchedule } from '../utils/calendarModel'
import type { TimeBlock } from '../types/workspace'

export const TIME_BLOCKS_SAVED = 'synapse-time-blocks-saved'

export type TimeBlockForm = {
  id: string
  title: string
  from: string
  through: string
  startOffset: string | null
  endOffset: string | null
  baseline: string | null
  zone: string
}
type Schedule = { title: string; start_time: string; end_time: string }
type BlockSelection = Schedule & { operation_id: string; expected_revision: string | null }
type BlockConfirmation = BlockSelection & { preview_digest: string }
export type TimeBlockReview = { id: string; previous: Schedule | null; schedule: Schedule; confirmation: BlockConfirmation }

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]{1,128}$/
const digest = /^[a-f0-9]{64}$/
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const bounded = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && Array.from(value).length <= limit
    && !value.includes(String.fromCharCode(0)) && !/[\uD800-\uDFFF]/u.test(value)
const nullable = (value: unknown, limit: number) => value === null || bounded(value, limit)
const identity = (value: unknown): value is string => typeof value === 'string' && uuid.test(value)
const baseline = (value: unknown): value is string | null => value === null || typeof value === 'string' && hlc.test(value)
const formKey = (user: string, vault: string, id: string, editor: string) => draftKey(user, vault, 'time_block_review', id, editor)
const operationKey = (user: string, vault: string, id: string) => draftKey(user, vault, 'time_block_review', id, 'confirm')
const path = (vault: string, id: string) =>
  `/vaults/${encodeURIComponent(vault)}/time-blocks/${encodeURIComponent(id)}/reviewed/`

export function openTimeBlockForm(zone: string, start: string, end: string, block?: TimeBlock): TimeBlockForm {
  const safeInput = (instant: string) => {
    try { return dateTimeLocalValue(instant, zone) } catch { return '' }
  }
  return { id: block?.id ?? crypto.randomUUID(), title: block?.title ?? '', baseline: block?.hlc_timestamp ?? null,
    from: safeInput(block?.start_time ?? start), through: safeInput(block?.end_time ?? end), zone,
    startOffset: block?.start_time ?? null, endOffset: block?.end_time ?? null }
}

function validForm(value: unknown): value is TimeBlockForm {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'baseline,endOffset,from,id,startOffset,through,title,zone'
    || !identity(value.id) || !bounded(value.title, 200) || !bounded(value.from, 24) || !bounded(value.through, 24)
    || !nullable(value.startOffset, 48) || !nullable(value.endOffset, 48) || !baseline(value.baseline) || !bounded(value.zone, 80)) return false
  try { new Intl.DateTimeFormat(undefined, { timeZone: value.zone }); return true } catch { return false }
}

export function readTimeBlockForm(draft: RecoveryDraft): TimeBlockForm {
  const value = draft.payload.form
  if (draft.workflow !== 'time_block_form' || draft.entityType !== 'time_block_review' || draft.schemaVersion !== 2
    || !draft.generation || !draft.editorId || !validForm(value) || draft.entityId !== value.id || draft.baseRevision !== value.baseline
    || !identity(draft.vaultId) || draft.key !== formKey(draft.userId, draft.vaultId, draft.entityId, draft.editorId)
    || draft.operationId || draft.pendingOperationId) throw new Error('This time-block form cannot be verified. Export it to preserve the input.')
  return structuredClone(value)
}

export function timeBlockCheckpoint(lease: BrowserDraftLease, vault: string, editor: string, previous: RecoveryDraft | null) {
  return new DraftCheckpoint<TimeBlockForm>(lease, previous, async (values, retained, current) => {
    const saved: RecoveryDraft = { key: formKey(lease.userId, vault, values.id, editor), userId: lease.userId, vaultId: vault,
      entityId: values.id, entityType: 'time_block_review', workflow: 'time_block_form', schemaVersion: 2,
      generation: crypto.randomUUID(), editorId: editor, baseRevision: values.baseline, baseline: null,
      title: values.title.trim() || 'Time block', payload: { form: structuredClone(values) }, savedAt: new Date().toISOString() }
    readTimeBlockForm(saved)
    if (retained && retained.key !== saved.key) throw new Error('Reopen the original time-block form before keeping changes.')
    await saveDraft(saved, retained?.generation ?? null, current, lease.writer)
    return saved
  })
}

function schedule(value: unknown): value is Schedule & Record<string, unknown> {
  return object(value) && bounded(value.title, 200) && bounded(value.start_time, 48)
    && bounded(value.end_time, 48) && Date.parse(value.end_time) > Date.parse(value.start_time)
}

export async function previewTimeBlock(vault: string, form: TimeBlockForm, signal: AbortSignal): Promise<TimeBlockReview> {
  if (!validForm(form) || !form.title.trim()) throw new Error('Name the time block and choose its interval.')
  const time = resolveCalendarSchedule(form.from, form.through, form.zone, false, { start: form.startOffset, end: form.endOffset })
  if (time.error !== null) throw new Error(time.error)
  const selection: BlockSelection = { operation_id: crypto.randomUUID(), expected_revision: form.baseline,
    title: form.title.trim(), start_time: time.start, end_time: time.end }
  const response = await browserRequest<unknown>(path(vault, form.id) + 'preview', {
    method: 'POST', body: JSON.stringify(selection), signal,
  })
  if (!object(response) || response.id !== form.id || response.operation_id !== selection.operation_id
    || response.expected_revision !== selection.expected_revision || !schedule(response.schedule)
    || response.schedule.title !== selection.title || Date.parse(response.schedule.start_time) !== Date.parse(selection.start_time)
    || Date.parse(response.schedule.end_time) !== Date.parse(selection.end_time)
    || !(response.previous === null || schedule(response.previous))
    || typeof response.preview_digest !== 'string' || !digest.test(response.preview_digest)) {
    throw new Error('The exact time-block preview could not be verified.')
  }
  return { id: form.id, previous: response.previous, schedule: response.schedule,
    confirmation: { ...selection, preview_digest: response.preview_digest } }
}

export function readTimeBlockOperation(draft: RecoveryDraft): BlockConfirmation {
  const failure = () => new Error('This original time-block request could not be verified. Export it to preserve the input.')
  if (draft.workflow !== 'time_block_review' || draft.entityType !== 'time_block_review' || draft.schemaVersion !== 2
    || !draft.generation || !identity(draft.entityId) || !identity(draft.vaultId) || draft.pendingOperationId
    || draft.key !== operationKey(draft.userId, draft.vaultId, draft.entityId) || typeof draft.payload.body !== 'string') throw failure()
  let raw: unknown
  try { raw = JSON.parse(draft.payload.body) } catch { throw failure() }
  if (!object(raw) || Object.keys(raw).sort().join(',') !== 'end_time,expected_revision,operation_id,preview_digest,start_time,title'
    || !schedule(raw) || !identity(raw.operation_id) || draft.operationId !== raw.operation_id
    || !baseline(raw.expected_revision) || raw.expected_revision !== draft.baseRevision
    || typeof raw.preview_digest !== 'string' || !digest.test(raw.preview_digest)) throw failure()
  return { title: raw.title, start_time: raw.start_time, end_time: raw.end_time,
    expected_revision: raw.expected_revision, operation_id: raw.operation_id, preview_digest: raw.preview_digest }
}

export async function stageTimeBlock(vault: string, review: TimeBlockReview, source: RecoveryDraft): Promise<RecoveryDraft> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || !lease.isCurrent() || source.userId !== lease.userId || source.vaultId !== vault
    || source.entityId !== review.id || readTimeBlockForm(source).baseline !== review.confirmation.expected_revision) {
    throw new Error('Open the protected original time-block form before saving.')
  }
  const original = source.payload.form
  if (!validForm(original)) throw new Error('The protected time-block form could not be verified.')
  const selected = resolveCalendarSchedule(original.from, original.through, original.zone, false,
    { start: original.startOffset, end: original.endOffset })
  if (selected.error !== null || selected.start !== review.confirmation.start_time || selected.end !== review.confirmation.end_time
    || original.title.trim() !== review.confirmation.title) throw new Error('Keep and review the current schedule before confirming.')
  const draft: RecoveryDraft = { key: operationKey(lease.userId, vault, review.id), userId: lease.userId, vaultId: vault,
    entityId: review.id, entityType: 'time_block_review', workflow: 'time_block_review', schemaVersion: 2,
    generation: crypto.randomUUID(), operationId: review.confirmation.operation_id,
    title: review.confirmation.title, baseRevision: review.confirmation.expected_revision, baseline: null,
    payload: { body: JSON.stringify(review.confirmation) }, savedAt: new Date().toISOString() }
  readTimeBlockOperation(draft)
  await handoffDraft(source, draft, lease.isCurrent)
  guard()
  return draft
}

async function sendTimeBlockRequest(draft: RecoveryDraft, endpoint: 'confirm' | 'receipt') {
  const body = readTimeBlockOperation(draft), lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease || lease.userId !== draft.userId || !lease.isCurrent()) throw new Error('Open the original time-block account to retry.')
  const current = await readDraft(draft.key)
  guard()
  if (!current || current.generation !== draft.generation || current.payload.body !== draft.payload.body) {
    throw new Error('The original request changed. Open Recovery drafts again.')
  }
  const response = await browserRequest<unknown>(path(draft.vaultId, draft.entityId) + endpoint, {
    method: 'POST', body: String(current.payload.body),
  })
  guard()
  return { response, operation: body.operation_id, guard }
}

async function settleTimeBlock(draft: RecoveryDraft, response: unknown, operation: string, guard: () => void) {
  if (!object(response) || response.id !== draft.entityId || response.operation_id !== operation
    || typeof response.revision !== 'string' || !hlc.test(response.revision)) throw new Error('The time-block acknowledgment could not be verified.')
  invalidateBrowserCalendar()
  window.dispatchEvent(new CustomEvent(TIME_BLOCKS_SAVED, { detail: draft.vaultId }))
  try {
    const cleaned = await removeDraft(draft.key, draft.generation)
    guard()
    return cleaned ? null : 'The time block was saved. A newer local copy remains.'
  } catch {
    guard()
    return 'The time block was saved. Its local copy remains in Recovery.'
  }
}

export async function submitTimeBlock(draft: RecoveryDraft): Promise<string | null> {
  const { response, operation, guard } = await sendTimeBlockRequest(draft, 'confirm')
  return settleTimeBlock(draft, response, operation, guard)
}

export async function checkTimeBlock(draft: RecoveryDraft): Promise<
  { state: 'recorded'; warning: string | null } | { state: 'unrecorded' | 'rejected' }
> {
  const { response, operation, guard } = await sendTimeBlockRequest(draft, 'receipt')
  if (object(response)) {
    if (response.state === 'recorded') {
      const warning = await settleTimeBlock(draft, response.receipt, operation, guard)
      return { state: 'recorded', warning }
    }
    if (response.receipt === null && (response.state === 'unrecorded' || response.state === 'rejected')) return { state: response.state }
  }
  throw new Error('The time-block outcome could not be verified.')
}
