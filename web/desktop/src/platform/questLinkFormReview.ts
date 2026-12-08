import { browserInvoke, inspectBrowserDraft } from './browserRepository'
import { browserRequest, browserSessionGuard, currentBrowserSession, loadBrowserSession } from './browserSession'
import { listDrafts, readDraft, removeDraft, type RecoveryDraft } from './drafts'
import { readQuestLinkForm, type QuestLinkForm } from './questLinkFormRecovery'
import type { RecoverySnapshot } from './recoveryMerge'

export type QuestLinkReview = { draft: RecoveryDraft; form: QuestLinkForm; parent: RecoverySnapshot
  state: 'new' | 'already_saved' | 'already_linked' | 'deleted_parent' | 'deleted_target' | 'deleted_link' | 'unavailable' | 'pending'
  target?: RecoverySnapshot; link?: RecoverySnapshot; submitted?: RecoveryDraft; duplicateId?: string }
const sourceTypes = { page: 'page', canvas: 'canvas', calendar_event: 'calendar_event', q_card: 'capture_item' } as const

function creationInstant(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)) return NaN
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`)
}

export async function inspectQuestLinkForm(draft: RecoveryDraft): Promise<QuestLinkReview> {
  const form = readQuestLinkForm(draft), guard = browserSessionGuard()
  const session = currentBrowserSession() ?? await loadBrowserSession()
  guard()
  if (!session || session.user.id !== draft.userId) throw new Error('Sign in with the account that owns this link selection.')
  const stored = await readDraft(draft.key)
  guard()
  if (!stored || stored.generation !== draft.generation) throw new Error('This link selection changed. Reopen Recovery drafts.')
  const parent = await browserRequest<RecoverySnapshot>(`/recovery/quest/${encodeURIComponent(form.questId)}`)
  guard()
  const result = { draft, form, parent }
  if (!parent.entity || parent.entity.id !== form.questId || parent.entity.vault_id !== draft.vaultId) return { ...result, state: 'unavailable' }
  if (parent.state === 'deleted' && parent.entity.is_deleted === true) return { ...result, state: 'deleted_parent' }
  if (parent.state !== 'available' || parent.entity.is_deleted !== false || !parent.revision
    || parent.entity.hlc_timestamp !== parent.revision) throw new Error('The original task could not be verified. Retry its review.')
  const drafts = await listDrafts(draft.userId)
  guard()
  const submitted = drafts.find(item => item.key !== draft.key && item.vaultId === draft.vaultId
    && item.entityType === 'quest_attachment' && item.entityId === draft.entityId && (item.operationId || item.pendingOperationId))
  if (submitted) return { ...result, state: 'pending', submitted }
  const link = await inspectBrowserDraft(draft)
  guard()
  const key = `synapse-link://${form.target.type}/${form.target.id}`
  if (link.entity && (link.entity.id !== draft.entityId || link.entity.quest_id !== form.questId
    || link.entity.storage_key !== key || link.entity.mime_type !== 'application/x-synapse-link'
    || link.entity.upload_status !== 'linked' || link.entity.size_bytes !== 0
    || creationInstant(link.entity.created_at) !== creationInstant(form.identity.createdAt))) return { ...result, link, state: 'unavailable' }
  if (link.state === 'deleted') return { ...result, link, state: 'deleted_link' }
  if (link.state === 'available' && link.entity && link.entity.is_deleted === false && link.revision
    && link.entity.hlc_timestamp === link.revision) return { ...result, link, state: 'already_saved' }
  if (link.state !== 'missing' || link.entity || link.revision !== null) throw new Error('The saved link could not be verified. Retry its review.')
  const target = await browserRequest<RecoverySnapshot>(`/recovery/${sourceTypes[form.target.type]}/${encodeURIComponent(form.target.id)}`)
  guard()
  if (!target.entity || target.entity.id !== form.target.id || target.entity.vault_id !== draft.vaultId) return { ...result, target, link, state: 'unavailable' }
  if (target.state === 'deleted' && target.entity.is_deleted === true) return { ...result, target, link, state: 'deleted_target' }
  if (target.state !== 'available' || target.entity.is_deleted !== false || !target.revision
    || target.entity.hlc_timestamp !== target.revision) throw new Error('The linked item could not be verified. Retry its review.')
  const attachments = await browserRequest<Array<{ id: string; storage_key: string; mime_type: string; is_deleted: boolean }>>(`/quests/${encodeURIComponent(form.questId)}/attachments`)
  guard()
  const duplicate = attachments.find(item => item.storage_key === key && item.mime_type === 'application/x-synapse-link' && !item.is_deleted)
  return duplicate ? { ...result, target, link, state: 'already_linked', duplicateId: duplicate.id } : { ...result, target, link, state: 'new' }
}

export async function recoverQuestLinkForm(review: QuestLinkReview): Promise<void> {
  const guard = browserSessionGuard(), prepared = await inspectQuestLinkForm(review.draft)
  guard()
  if (prepared.state !== 'new' || review.state !== 'new' || prepared.parent.revision !== review.parent.revision
    || !prepared.target?.revision || prepared.target.revision !== review.target?.revision) {
    throw new Error('The task or source changed. Review their current versions before creating the link.')
  }
  const { form } = prepared
  const title = String(prepared.target.entity?.title || form.target.title || 'Untitled link')
  await browserInvoke('upsert_quest_attachment', { creating: true,
    linkRevisions: { quest_hlc: prepared.parent.revision, target_hlc: prepared.target.revision }, attachment: {
      id: form.identity.id, quest_id: form.questId, user_id: review.draft.userId, filename: title,
      mime_type: 'application/x-synapse-link', storage_key: `synapse-link://${form.target.type}/${form.target.id}`,
      size_bytes: 0, upload_status: 'linked', is_deleted: false, hlc_timestamp: '',
      created_at: form.identity.createdAt, updated_at: form.identity.createdAt,
      is_link: true, linked_entity_type: form.target.type, linked_entity_id: form.target.id, linked_entity_title: title,
    } })
  guard()
  if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('The link is saved, but a newer local selection remains. Review it before finishing; do not create the link again.')
  guard()
}

export async function finishQuestLinkForm(review: QuestLinkReview): Promise<void> {
  const guard = browserSessionGuard(), prepared = await inspectQuestLinkForm(review.draft)
  guard()
  if (!['already_saved', 'already_linked'].includes(review.state) || prepared.state !== review.state
    || prepared.link?.revision !== review.link?.revision || prepared.duplicateId !== review.duplicateId) {
    throw new Error('Review the current saved link before finishing this local selection.')
  }
  if (!await removeDraft(prepared.draft.key, prepared.draft.generation)) throw new Error('A newer link selection remains. Reopen it before finishing.')
  guard()
}
