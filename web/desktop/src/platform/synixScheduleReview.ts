import { invalidateBrowserCalendar } from './browserRepository'
import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { draftKey, readDraft, removeDraft, saveDraft, type RecoveryDraft } from './drafts'
import type { ConnectedQuestion, SynixCalendarPreview } from './synixConnected'
import { TIME_BLOCKS_SAVED } from './timeBlockReview'

const workflow = 'synix_schedule_decision'
export type ScheduleFields = { title: string; start_time: string; end_time: string }
export type SchedulePreview = { turn_id: string; number: number; fields: ScheduleFields; calendar_revision: string;
  eligible_coverage: SynixCalendarPreview['coverage']; expires_at: string; digest: string }
export type ScheduleDecision = { original_question: ConnectedQuestion; fields: ScheduleFields; decision_id: string;
  decision: 'approve' | 'dismiss'; review_digest: string }
type ScheduleReceipt = { turn_id: string; number: number; decision_id: string;
  decision: ScheduleDecision['decision']; time_block_id: string | null }

const endpoint = (vault: string, turn: string, number: number) =>
  `/vaults/${encodeURIComponent(vault)}/synix/connected-turns/${encodeURIComponent(turn)}/schedule-proposals/${number}`

export async function previewSynixSchedule(vault: string, original: ConnectedQuestion, number: number,
  fields: ScheduleFields, signal: AbortSignal) {
  const preview = await browserRequest<SchedulePreview>(endpoint(vault, original.operation_id, number) + '/preview', {
    method: 'POST', signal, body: JSON.stringify({ original_question: original, fields }),
  })
  if (preview.turn_id !== original.operation_id || preview.number !== number
    || preview.calendar_revision !== original.calendar_revision || preview.fields.title !== fields.title
    || Date.parse(preview.fields.start_time) !== Date.parse(fields.start_time)
    || Date.parse(preview.fields.end_time) !== Date.parse(fields.end_time)
    || !/^[a-f0-9]{64}$/.test(preview.digest)) throw new Error('The reviewed schedule could not be verified.')
  return preview
}

export async function stageSynixSchedule(vault: string, original: ConnectedQuestion, preview: SchedulePreview,
  decision: ScheduleDecision['decision']): Promise<RecoveryDraft> {
  const lease = browserDraftLease()
  if (!lease?.isCurrent() || original.intent !== 'schedule_preview' || original.operation_id !== preview.turn_id
    || original.calendar_revision !== preview.calendar_revision) throw new Error('Reopen this exact schedule before confirming.')
  const entityId = `${preview.turn_id}:${preview.number}`
  const input: ScheduleDecision = { original_question: original, fields: preview.fields,
    decision_id: crypto.randomUUID(), decision, review_digest: preview.digest }
  const draft: RecoveryDraft = { key: draftKey(lease.userId, vault, workflow, entityId), userId: lease.userId, vaultId: vault,
    entityType: workflow, workflow, entityId, operationId: input.decision_id, baseRevision: preview.calendar_revision,
    generation: crypto.randomUUID(), schemaVersion: 2, title: 'Original Synix schedule decision',
    payload: { turn: preview.turn_id, number: preview.number, body: JSON.stringify(input) }, savedAt: new Date().toISOString() }
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  if (!lease.isCurrent()) throw new Error('The original schedule decision is protected in Recovery.')
  return draft
}

export async function checkOrSendSynixSchedule(draft: RecoveryDraft, signal: AbortSignal, checkOnly: boolean): Promise<ScheduleReceipt> {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  const { turn, number, body } = draft.payload
  if (!lease?.isCurrent() || lease.userId !== draft.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || typeof turn !== 'string' || typeof number !== 'number' || ![1, 2].includes(number) || typeof body !== 'string'
    || draft.entityId !== `${turn}:${number}` || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId)
    || !draft.operationId || !draft.generation || draft.schemaVersion !== 2) throw new Error('Open the original protected schedule decision.')
  const retained = await readDraft(draft.key)
  guard()
  if (!retained || retained.generation !== draft.generation || retained.operationId !== draft.operationId
    || retained.payload.body !== body) throw new Error('The saved decision changed. Reopen Recovery.')
  const original = JSON.parse(body) as ScheduleDecision
  if (original.decision_id !== draft.operationId || original.original_question.operation_id !== turn
    || original.original_question.calendar_revision !== draft.baseRevision) throw new Error('The original schedule did not match its protected copy.')
  const receipt = await browserRequest<ScheduleReceipt>(endpoint(draft.vaultId, turn, number) + (checkOnly ? '/receipt' : '/decision'),
    { method: 'POST', signal, body })
  guard()
  if (receipt.turn_id !== turn || receipt.number !== number || receipt.decision_id !== draft.operationId
    || receipt.decision !== original.decision || Boolean(receipt.time_block_id) !== (original.decision === 'approve')) {
    throw new Error('The schedule acknowledgment could not be verified.')
  }
  if (receipt.time_block_id) {
    invalidateBrowserCalendar()
    window.dispatchEvent(new CustomEvent(TIME_BLOCKS_SAVED, { detail: draft.vaultId }))
  }
  return receipt
}

export function clearSynixSchedule(draft: RecoveryDraft) {
  return removeDraft(draft.key, draft.generation)
}
