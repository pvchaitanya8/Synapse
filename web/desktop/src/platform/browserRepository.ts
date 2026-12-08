import { browserRequest, currentBrowserSession, loadBrowserSession } from './browserSession'
import { draftKey, handoffDraft, listDrafts, readDraft, removeAcknowledgedDraft, removeDraftBatch, saveDraft, saveDraftBatch, type RecoveryDraft } from './drafts'
import { readPageVersionForm } from './pageVersionFormRecovery'
import { groupRecoveryDrafts, orderedAtomicDrafts } from './recoverySet'
import type { RecoverySnapshot } from './recoveryMerge'
import { equalRecoveryValue } from './recoveryMerge'
import { generateInitialRank, generateRankAfter } from '../utils/lexorank'
import { isQuestDetailSnapshot, questDetailValues, submittedQuestDetails } from './questDetailValues'

type Entity = Record<string, unknown> & { id: string; hlc_timestamp: string; is_deleted: boolean }
type Snapshot = Record<string, Entity[]>
type Pull = Record<string, Entity[] | boolean | string | null>
type BrowserCanvasOperation = { operation_id: string; nodes: Entity[]; edges: Entity[] }
let snapshot: Snapshot = {}
let loadedAt = 0
let loading: Promise<Snapshot> | null = null
let epoch = 0
let writes: Promise<unknown> = Promise.resolve()
let hlcCounter = 0
let lastHlcMs = 0
const nodeId = `web-${crypto.randomUUID()}`
let mutationVersion = 0
const historyReads = new Map<string, number>()
const historyPublished = new Map<string, number>()
const attachmentReads = new Map<string, number>()
const attachmentPublished = new Map<string, number>()

const tables: Record<string, string> = {
  vault: 'vaults', folder: 'folders', page: 'pages', block: 'blocks', canvas: 'canvases',
  canvas_node: 'canvas_nodes', canvas_edge: 'canvas_edges', quest: 'quests', quest_collection: 'quest_collections',
  quest_subtask: 'quest_subtasks', quest_reminder: 'quest_reminders', quest_attachment: 'quest_attachments',
  habit: 'habits', habit_completion: 'habit_completions',
  calendar_event: 'calendar_events', event_reminder: 'calendar_event_reminders', time_block: 'time_blocks',
  tag: 'tags', entity_tag: 'entity_tags', edge: 'knowledge_graph_edges', page_version: 'page_versions',
  capture_item: 'capture_items', synix_conversation: 'synix_conversations',
}

export function clearBrowserRepository() { epoch++; snapshot = {}; loadedAt = 0; loading = null; historyReads.clear(); historyPublished.clear(); attachmentReads.clear(); attachmentPublished.clear() }

/** Approved refreshes and reviewed REST acknowledgments invalidate reads, not newer entity values. */
export function invalidateBrowserEntities(): void { mutationVersion++; loadedAt = 0; loading = null }

export const invalidateBrowserCalendar = invalidateBrowserEntities

/** Incorporate an authorized file acknowledgment without sending a second mutation. */
export function acknowledgeBrowserAttachment(value: Record<string, unknown>): Entity | null {
  if (!currentBrowserSession()) return null
  const record = entity(value)
  const existing = snapshot.quest_attachments?.find(row => row.id === record.id)
  if (existing?.is_deleted) return null
  if (existing && existing.hlc_timestamp >= record.hlc_timestamp) return existing
  mutationVersion++
  snapshot.quest_attachments = [...(snapshot.quest_attachments ?? []).filter(row => row.id !== record.id), record]
  // An upload may be the first read in a session; do not mark an incomplete snapshot as loaded.
  if (loadedAt) loadedAt = Date.now()
  return record
}

async function load(): Promise<Snapshot> {
  if (loadedAt && Date.now() - loadedAt < 5000) return snapshot
  if (loading) return loading
  const generation = epoch
  const version = mutationVersion
  const histories = new Map(historyPublished)
  const attachmentVersions = new Map(attachmentPublished)
  loading = (async () => {
    // The initial cloud snapshot is session memory only; recovery drafts are stored separately.
    const data = await browserRequest<Pull>('/sync/pull')
    if (generation !== epoch) throw new Error('The workspace session changed. Please retry.')
    const next: Snapshot = {}
    for (const [key, rows] of Object.entries(data)) if (Array.isArray(rows)) next[key] = rows
    // A request started before a write must not replace the acknowledged write.
    if (version !== mutationVersion) return snapshot
    // A broad read cannot overwrite newer independently revalidated history.
    const changedPages = new Set([...historyPublished].filter(([id, read]) => histories.get(id) !== read).map(([id]) => id))
    if (changedPages.size) next.page_versions = (next.page_versions ?? []).filter(row => !changedPages.has(String(row.page_id)))
      .concat((snapshot.page_versions ?? []).filter(row => changedPages.has(String(row.page_id))))
    const changedQuests = new Set([...attachmentPublished].filter(([id, read]) => attachmentVersions.get(id) !== read).map(([id]) => id))
    if (changedQuests.size) next.quest_attachments = (next.quest_attachments ?? []).filter(row => !changedQuests.has(String(row.quest_id)))
      .concat((snapshot.quest_attachments ?? []).filter(row => changedQuests.has(String(row.quest_id))))
    snapshot = next
    loadedAt = Date.now()
    return snapshot
  })()
  const pending = loading
  try { return await pending } finally { if (generation === epoch && loading === pending) loading = null }
}

function entity(value: unknown): Entity {
  if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') throw new Error('The item is missing its identity.')
  return value as Entity
}

export function nextBrowserRevision(base: string | null) {
  const remote = base?.split(':')
  const remoteMs = remote ? Number(remote[0]) : 0
  const remoteCounter = remote ? Number(remote[1]) : 0
  const now = Math.max(Date.now(), lastHlcMs, Number.isFinite(remoteMs) ? remoteMs : 0)
  hlcCounter = Math.max(now === lastHlcMs ? hlcCounter + 1 : 0, now === remoteMs && Number.isFinite(remoteCounter) ? remoteCounter + 1 : 0)
  lastHlcMs = now
  if (hlcCounter > 999999) { lastHlcMs++; hlcCounter = 0 }
  return `${lastHlcMs.toString().padStart(13, '0')}:${hlcCounter.toString().padStart(6, '0')}:${nodeId}`
}

const nextHlc = nextBrowserRevision

function vaultOf(record: Entity, data: Snapshot): string {
  if (typeof record.vault_id === 'string') return record.vault_id
  if (typeof record.page_id === 'string') return String(data.pages?.find(row => row.id === record.page_id)?.vault_id ?? '')
  if (typeof record.canvas_id === 'string') return String(data.canvases?.find(row => row.id === record.canvas_id)?.vault_id ?? '')
  if (typeof record.quest_id === 'string') return String(data.quests?.find(row => row.id === record.quest_id)?.vault_id ?? '')
  if (typeof record.habit_id === 'string') return String(data.habits?.find(row => row.id === record.habit_id)?.vault_id ?? '')
  if (typeof record.event_id === 'string') return String(data.calendar_events?.find(row => row.id === record.event_id)?.vault_id ?? '')
  return ''
}

function logicalPayload(record: Record<string, unknown>): Record<string, unknown> {
  const comparable = { ...record }
  delete comparable.hlc_timestamp
  delete comparable.updated_at
  delete comparable.content_hash
  return comparable
}

function syncOperation(draft: RecoveryDraft): 'DELETE' | 'UPSERT' | 'RESTORE' | 'TRIAGE_CAPTURE' | 'AUTHOR_PAGE' {
  if (draft.authoredBlankPage) {
    if (draft.entityType !== 'page' || draft.baseRevision !== null || draft.recovery || draft.pendingOperationId) {
      throw new Error('The original blank Page request could not be verified.')
    }
    return 'AUTHOR_PAGE'
  }
  if (draft.captureTriage && draft.entityType === 'capture_item' && draft.pendingOperationId) return 'TRIAGE_CAPTURE'
  if (draft.restore && ['calendar_event', 'capture_item'].includes(draft.entityType)) return 'RESTORE'
  // A new cancellation is a durable exception, not a delete of a nonexistent row.
  const newCancellation = draft.entityType === 'calendar_event' && draft.baseRevision === null
    && typeof draft.payload.external_id === 'string' && draft.payload.external_id.startsWith('recurrence-exception:')
  return draft.payload.is_deleted && !newCancellation ? 'DELETE' : 'UPSERT'
}

export async function inspectBrowserDraft(draft: RecoveryDraft): Promise<RecoverySnapshot> {
  if (draft.workflow && !['capture_form', 'quest_capture', 'collection_form', 'quest_step_form', 'habit_form', 'quest_link_form'].includes(draft.workflow)) throw new Error('Review this request through its dedicated workflow.')
  const current = await loadBrowserSession()
  if (!current || current.user.id !== draft.userId) throw new Error('Sign in with the account that owns this draft.')
  return readRecoverySnapshot(draft)
}

function readRecoverySnapshot(draft: RecoveryDraft): Promise<RecoverySnapshot> {
  const wireType = draft.entityType === 'event_reminder' ? 'calendar_event_reminder' : draft.entityType === 'edge' ? 'knowledge_graph_edge' : draft.entityType
  return browserRequest(`/recovery/${encodeURIComponent(wireType)}/${encodeURIComponent(draft.entityId)}`)
}

export type AtomicDraftReview = { draft: RecoveryDraft; snapshot: RecoverySnapshot; payload?: Record<string, unknown> }

export async function inspectAtomicDrafts(drafts: RecoveryDraft[]): Promise<AtomicDraftReview[]> {
  const current = await loadBrowserSession()
  const members = orderedAtomicDrafts(drafts)
  if (!current || current.user.id !== members[0].userId) throw new Error('Sign in with the account that owns this change set.')
  const generation = epoch
  const result: AtomicDraftReview[] = []
  // Bound concurrent reads so a large board does not flood the API or browser.
  for (let offset = 0; offset < members.length; offset += 4) {
    result.push(...await Promise.all(members.slice(offset, offset + 4).map(async draft => ({
      draft, snapshot: await readRecoverySnapshot(draft),
    }))))
    if (generation !== epoch) throw new Error('The workspace session changed.')
  }
  return result
}

function retainedRecoveryFields(draft: RecoveryDraft, current: RecoverySnapshot): Record<string, unknown> {
  const metadata = new Set(['id', 'user_id', 'vault_id', 'created_at', 'updated_at', 'hlc_timestamp', 'content_hash'])
  return Object.fromEntries(Object.entries(draft.payload).filter(([key, value]) =>
    !metadata.has(key) && !current.editable_fields.includes(key)
    && !equalRecoveryValue(value, current.entity?.[key])
    && (draft.baseline === undefined || !equalRecoveryValue(value, draft.baseline?.[key]))))
}

export async function recoverAtomicDrafts(reviews: AtomicDraftReview[]): Promise<void> {
  if (reviews.some(review => review.draft.captureTriage)) throw new Error('Retry the original filing unchanged. Filing relationships cannot be merged; reopen the saved Capture after resolving this request.')
  const current = await loadBrowserSession()
  const members = orderedAtomicDrafts(reviews.map(review => review.draft))
  if (!current || current.user.id !== members[0].userId) throw new Error('Sign in with the account that owns this change set.')
  await serializeWrite(async () => {
    const generation = epoch
    if (reviews.some(review => review.snapshot.state !== 'available' || !review.snapshot.entity || !review.payload)) {
      throw new Error('Every item must be available before saving a reviewed change set. Restore deleted items through Trash.')
    }
    const stored = await listDrafts(current.user.id)
    if (members.some(member => stored.find(draft => draft.key === member.key)?.generation !== member.generation)) {
      throw new Error('A newer draft exists. Reopen the change set before saving.')
    }
    if (members.every(member => member.operationId && member.recovery
      && reviews.some(review => review.draft.key === member.key && review.snapshot.revision === member.baseRevision
        && equalRecoveryValue(logicalPayload(member.payload), logicalPayload(review.payload ?? {}))))) {
      return sendAtomicDrafts(members, true)
    }
    const operationId = crypto.randomUUID()
    const pending = members.map((member, index): RecoveryDraft => {
      const review = reviews.find(value => value.draft.key === member.key)!
      const retainedFields = retainedRecoveryFields(member, review.snapshot)
      return {
        ...member, baseline: review.snapshot.entity, baseRevision: review.snapshot.revision,
        payload: { ...review.payload, hlc_timestamp: nextHlc(review.snapshot.revision), updated_at: new Date().toISOString() },
        operationId: crypto.randomUUID(), generation: crypto.randomUUID(), recovery: true,
        pendingOperationId: operationId, pendingOperationSize: members.length, pendingOperationIndex: index,
        retainedFields: Object.keys(retainedFields).length ? retainedFields : undefined, savedAt: new Date().toISOString(),
      }
    })
    await saveDraftBatch(pending.map((draft, index) => ({ draft, expectedGeneration: members[index].generation })),
      () => generation === epoch && currentBrowserSession()?.user.id === current.user.id)
    await sendAtomicDrafts(pending, true)
  })
}

export async function recoverBrowserDraft(draft: RecoveryDraft, review?: { payload: Record<string, unknown>; snapshot: RecoverySnapshot }): Promise<void> {
  if (draft.workflow) throw new Error('Review this request through its dedicated workflow.')
  if (draft.restore && draft.entityType === 'capture_item' && review) throw new Error('Retry the original Capture restore unchanged, or return to Trash to review it again.')
  const current = await loadBrowserSession()
  if (!current || current.user.id !== draft.userId) throw new Error('Sign in with the account that owns this draft.')
  await serializeWrite(async () => {
    const stored = await readDraft(draft.key)
    if (!stored || stored.generation !== draft.generation) throw new Error('A newer draft exists. Reopen it before saving.')
    if (draft.pendingOperationId) {
      if (review) throw new Error('Review every member of this change set before saving it together.')
      const members = (await listDrafts(draft.userId)).filter(member => member.pendingOperationId === draft.pendingOperationId)
      const inspection = await inspectAtomicDrafts(members)
      if (inspection.some(member => member.snapshot.state === 'deleted'
        || (member.snapshot.state === 'missing' && member.draft.baseRevision !== null))) {
        throw new Error('Restore unavailable items through Trash before retrying this change set.')
      }
      return sendAtomicDrafts(orderedAtomicDrafts(members), true)
    }
    if (!review) {
      if (!draft.operationId || !draft.generation) throw new Error('Review this legacy draft before recovery.')
      await sendDraft(draft)
    } else {
      if (review.snapshot.state !== 'available' || !review.snapshot.entity) throw new Error('Restore this item before recovering edits.')
      const retainedFields = retainedRecoveryFields(draft, review.snapshot)
      await commit(draft.entityType, entity(review.payload), review.snapshot.revision, { draft, baseline: review.snapshot.entity, retainedFields })
    }
  })
}

async function commit(type: string, record: Entity, expected?: string | null, review?: { draft: RecoveryDraft; baseline: Record<string, unknown>; retainedFields: Record<string, unknown> }, originalBaseline?: Entity | null, linkRevisions?: RecoveryDraft['linkRevisions'], versionForm?: RecoveryDraft, sourceDraft?: unknown, options: { restoreCapture?: boolean; authoredBlankPage?: boolean } = {}): Promise<Entity> {
  const { restoreCapture: restoringCapture, authoredBlankPage } = options
  const current = currentBrowserSession() ?? await loadBrowserSession()
  if (!current) throw new Error('Not authenticated')
  const generation = epoch
  const table = tables[type]
  if (!table) throw new Error('This draft type is not supported.')
  const existing = snapshot[table]?.find(row => row.id === record.id)
  const base = expected === undefined ? existing?.hlc_timestamp ?? null : expected
  const prepared: Entity = { ...record }
  if (type === 'vault') {
    if (prepared.vault_type !== 'cloud') throw new Error('Local encrypted vaults are available in the desktop app.')
    prepared.user_id = current.user.id
  }
  const vaultId = type === 'vault' ? prepared.id : vaultOf(prepared, snapshot)
  if (type === 'capture_item') {
    const pending = (await listDrafts(current.user.id)).filter(draft =>
      draft.entityId === prepared.id && draft.operationId)
    if (pending.some(draft => draft.workflow === 'capture_archive' && draft.vaultId === vaultId)) {
      throw new Error('Check the original Archive request in Recovery before editing this Capture.')
    }
    const captureChanges = pending.filter(draft => draft.entityType === type)
    if (!restoringCapture && captureChanges.some(draft => draft.captureTriage && draft.pendingOperationId)) {
      throw new Error('Resolve the pending filing change set in Recovery before editing this Capture.')
    }
    const sameVaultChanges = restoringCapture ? captureChanges.filter(draft => draft.vaultId === vaultId) : []
    if (sameVaultChanges.length) {
      if (sameVaultChanges.length !== 1 || !sameVaultChanges[0].restore || sameVaultChanges[0].baseRevision !== base
        || !equalRecoveryValue(logicalPayload(sameVaultChanges[0].payload), logicalPayload(prepared))) {
        throw new Error('Resolve the earlier Capture request in Recovery before approving another restore.')
      }
      return sendDraft(sameVaultChanges[0])
    }
  }
  let sourceCheckpoint: RecoveryDraft['sourceCheckpoint']
  if (sourceDraft !== undefined) {
    if (!sourceDraft || typeof sourceDraft !== 'object' || Array.isArray(sourceDraft)) throw new Error('Keep the original task edit before saving.')
    const source = sourceDraft as RecoveryDraft
    try {
      if (type !== 'quest' || !originalBaseline || !isQuestDetailSnapshot(originalBaseline) || !isQuestDetailSnapshot(source.payload)
        || source.userId !== current.user.id || source.vaultId !== vaultId
        || source.entityType !== type || source.entityId !== prepared.id || source.schemaVersion !== 2
        || typeof source.generation !== 'string' || !source.generation.trim() || typeof source.editorId !== 'string'
        || !source.editorId.startsWith('edit-checkpoint-') || source.workflow || source.operationId || source.pendingOperationId
        || source.key !== draftKey(current.user.id, vaultId, type, prepared.id, source.editorId)
        || source.baseRevision !== base || !equalRecoveryValue(source.baseline, originalBaseline)
        || source.payload.is_deleted || source.payload.id !== prepared.id || source.payload.vault_id !== vaultId
        || !equalRecoveryValue(logicalPayload({ ...submittedQuestDetails(originalBaseline,
          questDetailValues(source.payload)) }), logicalPayload(prepared))) {
        throw new Error('Invalid source checkpoint')
      }
      const editable = new Set(Object.keys(questDetailValues(source.payload)))
      if (Object.entries(source.payload).some(([field, value]) => !editable.has(field)
        && !equalRecoveryValue(value, originalBaseline[field]))) throw new Error('Read-only checkpoint fields changed')
      sourceCheckpoint = { key: source.key, generation: source.generation }
    } catch { throw new Error('Keep the original task edit before saving.') }
    const storedSource = await readDraft(sourceCheckpoint.key)
    if (!storedSource || storedSource.userId !== current.user.id || storedSource.vaultId !== vaultId
      || storedSource.entityType !== type || storedSource.entityId !== prepared.id
      || (storedSource.generation === sourceCheckpoint.generation && !equalRecoveryValue(storedSource, source))) {
      throw new Error('Keep the original task edit before saving.')
    }
  }
  if (versionForm) {
    const form = readPageVersionForm(versionForm)
    if (type !== 'page_version' || base !== null || review || versionForm.userId !== current.user.id
      || versionForm.vaultId !== vaultId || form.identity.id !== prepared.id || form.pageId !== prepared.page_id
      || form.identity.createdAt !== prepared.created_at || (form.title.trim() || 'Snapshot') !== prepared.title) {
      throw new Error('The version title and snapshot do not share the same original owner.')
    }
  }
  // Independent tabs retain independent drafts instead of replacing each other's work.
  const key = review?.draft.key ?? draftKey(current.user.id, vaultId, type, prepared.id, nodeId)
  if (generation !== epoch) throw new Error('The workspace session changed.')
  const previous = review ? undefined : await readDraft(key)
  if (previous?.pendingOperationId) throw new Error('Recover the pending change set before editing this item.')
  if (
    previous?.operationId
    && previous.baseRevision === base
    && equalRecoveryValue(logicalPayload(previous.payload), logicalPayload(prepared))
  ) {
    if (!equalRecoveryValue(previous.linkRevisions, linkRevisions)) throw new Error('The original link review changed. Resolve its submitted request before creating another relationship.')
    if (Boolean(previous.authoredBlankPage) !== Boolean(authoredBlankPage)) throw new Error('Resolve the original Page authoring request before starting another.')
    return sendDraft(previous)
  }
  const payload: Entity = { ...prepared, hlc_timestamp: nextHlc(base), updated_at: new Date().toISOString() }
  const pending: RecoveryDraft = { key, userId: current.user.id, vaultId, entityId: prepared.id, entityType: type, payload, baseRevision: base, savedAt: new Date().toISOString(), title: String(prepared.title ?? prepared.name ?? prepared.filename ?? type.replaceAll('_', ' ')), schemaVersion: 2, generation: crypto.randomUUID(), operationId: crypto.randomUUID(), editorId: nodeId, baseline: review?.baseline ?? (originalBaseline === undefined ? existing ?? null : originalBaseline), recovery: Boolean(review) }
  if (restoringCapture) pending.restore = true
  if (authoredBlankPage) pending.authoredBlankPage = true
  if (review && Object.keys(review.retainedFields).length) pending.retainedFields = review.retainedFields
  if (linkRevisions) pending.linkRevisions = structuredClone(linkRevisions)
  if (sourceCheckpoint) pending.sourceCheckpoint = sourceCheckpoint
  else if (review?.draft.sourceCheckpoint && equalRecoveryValue(logicalPayload(review.draft.payload), logicalPayload(prepared))) {
    pending.sourceCheckpoint = structuredClone(review.draft.sourceCheckpoint)
  }
  const isCurrent = () => generation === epoch && currentBrowserSession()?.user.id === current.user.id
  if (versionForm) await handoffDraft(versionForm, pending, isCurrent)
  else await saveDraft(pending, review ? review.draft.generation ?? null : previous?.generation ?? null, isCurrent)
  return sendDraft(pending)
}

async function sendDraft(draft: RecoveryDraft): Promise<Entity> {
  if (draft.pendingOperationId) throw new Error('This item must be saved with its complete change set.')
  const generation = epoch
  const current = currentBrowserSession()
  if (!current || current.user.id !== draft.userId) throw new Error('The workspace session changed.')
  const type = draft.entityType
  const table = tables[type]
  if (!table) throw new Error('This draft type is not supported.')
  const payload = entity(draft.payload)
  if (generation !== epoch) throw new Error('The workspace session changed.')
  if (!navigator.onLine) throw new Error('You are offline. Your changes are kept in recovery drafts.')
  const result = await browserRequest<{ accepted: number; rejected: { reason: string }[] }>('/sync/push', {
    method: 'POST', body: JSON.stringify({ items: [{ id: draft.operationId, entity_type: type === 'edge' ? 'knowledge_graph_edge' : type === 'event_reminder' ? 'calendar_event_reminder' : type, entity_id: draft.entityId, operation: syncOperation(draft), hlc_timestamp: payload.hlc_timestamp, expected_hlc: draft.baseRevision, recovery: draft.recovery ?? false, ...(draft.linkRevisions ? { link_revisions: draft.linkRevisions } : {}), payload }] }),
  })
  if (result.rejected.length || result.accepted !== 1) throw new Error(result.rejected[0]?.reason ?? 'The change could not be saved. Your recovery draft is available.')
  if (generation !== epoch) throw new Error('The workspace session changed.')
  mutationVersion++
  const existing = snapshot[table]?.find(row => row.id === draft.entityId)
  if (!existing || existing.hlc_timestamp <= payload.hlc_timestamp) {
    snapshot[table] = [...(snapshot[table] ?? []).filter(row => row.id !== draft.entityId), payload]
  }
  loadedAt = Date.now()
  if (draft.retainedFields && Object.keys(draft.retainedFields).length) {
    const latest = await readDraft(draft.key)
    if (latest?.generation === draft.generation) {
      await saveDraft({ ...draft, generation: crypto.randomUUID(), payload: { ...payload, ...draft.retainedFields }, baseline: payload, baseRevision: payload.hlc_timestamp, operationId: undefined, retainedFields: undefined, savedAt: new Date().toISOString() }, draft.generation ?? null,
        () => generation === epoch && currentBrowserSession()?.user.id === draft.userId)
    }
  } else {
    await removeAcknowledgedDraft(draft).catch(() => {
      window.dispatchEvent(new Event('synapse-draft-cleanup-failed'))
    })
  }
  return payload
}

function serializeWrite(operation: () => Promise<unknown>) {
  const generation = epoch
  const pending = writes.catch(() => undefined).then(() => {
    if (generation !== epoch) throw new Error('The workspace session changed.')
    return operation()
  })
  writes = pending
  return pending
}

async function commitAtomicEntities(
  operationId: string,
  entries: Array<{ type: string; table: string; record: Entity }>,
  expectedRevisions?: Record<string, string | null>,
  restoreEventIds: string[] = [],
  originalBaselines?: Record<string, Entity | null>,
  captureTriageId?: string,
): Promise<void> {
  if (!entries.length) return
  if (!loadedAt) await load()
  const current = currentBrowserSession() ?? await loadBrowserSession()
  if (!current) throw new Error('Not authenticated')
  const generation = epoch
  if (new Set(entries.map(entry => `${entry.type}:${entry.record.id}`)).size !== entries.length) {
    throw new Error('The change set contains duplicate items.')
  }
  if (new Set(restoreEventIds).size !== restoreEventIds.length || restoreEventIds.some(id => !entries.some(entry => entry.type === 'calendar_event' && entry.record.id === id))) {
    throw new Error('The Calendar restore set is invalid.')
  }
  const pendingSets = groupRecoveryDrafts(await listDrafts(current.user.id)).filter(set => set[0].pendingOperationId)
  const matches = (members: RecoveryDraft[]) => members.length === entries.length && entries.every(entry => {
    const member = members.find(draft => draft.entityType === entry.type && draft.entityId === entry.record.id)
    return member && Boolean(member.restore) === restoreEventIds.includes(entry.record.id)
      && Boolean(member.captureTriage) === (captureTriageId === entry.record.id)
      && equalRecoveryValue(logicalPayload(member.payload), logicalPayload(entry.record))
  })
  const sameIdentity = pendingSets.find(members => members[0].pendingOperationId === operationId)
  if (sameIdentity && !matches(sameIdentity)) throw new Error('This operation ID already has different pending changes. Review the saved change set.')
  const retry = sameIdentity ?? pendingSets.find(matches)
  if (retry) return sendAtomicDrafts(orderedAtomicDrafts(retry))
  const drafts: RecoveryDraft[] = []
  // Child creations can resolve their vault through a parent in this same atomic set.
  const proposed = { ...snapshot }
  for (const entry of entries) proposed[entry.table] = [...(proposed[entry.table] ?? []).filter(row => row.id !== entry.record.id), entry.record]

  for (const [index, entry] of entries.entries()) {
    const existing = snapshot[entry.table]?.find((row) => row.id === entry.record.id)
    const baseRevision = expectedRevisions ? expectedRevisions[entry.record.id] : existing?.hlc_timestamp ?? null
    if (baseRevision === undefined) throw new Error('The change set is missing an original revision.')
    const payload: Entity = {
      ...entry.record,
      hlc_timestamp: nextHlc(baseRevision),
      updated_at: new Date().toISOString(),
    }
    const vaultId = vaultOf(payload, proposed)
    if (!vaultId) throw new Error('The atomic change is not attached to an available vault.')
    if (drafts.length && drafts[0].vaultId !== vaultId) throw new Error('A change set must stay inside one vault.')
    const key = draftKey(current.user.id, vaultId, entry.type, payload.id, nodeId, operationId)
    const draft: RecoveryDraft = {
      key,
      userId: current.user.id,
      vaultId,
      entityId: payload.id,
      entityType: entry.type,
      payload,
      baseRevision,
      savedAt: new Date().toISOString(),
      title: String(payload.title ?? payload.name ?? entry.type.replaceAll('_', ' ')),
      schemaVersion: 2,
      generation: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      editorId: nodeId,
      baseline: originalBaselines && entry.record.id in originalBaselines ? originalBaselines[entry.record.id]
        : existing?.hlc_timestamp === baseRevision ? existing : null,
      pendingOperationId: operationId,
      pendingOperationSize: entries.length,
      pendingOperationIndex: index,
      restore: restoreEventIds.includes(payload.id),
      ...(captureTriageId === payload.id ? { captureTriage: true } : {}),
    }
    drafts.push(draft)
  }
  await saveDraftBatch(drafts.map(draft => ({ draft, expectedGeneration: null })),
    () => generation === epoch && currentBrowserSession()?.user.id === current.user.id)
  return sendAtomicDrafts(drafts)
}

async function sendAtomicDrafts(drafts: RecoveryDraft[], refresh = false): Promise<void> {
  const members = orderedAtomicDrafts(drafts)
  const current = currentBrowserSession()
  const generation = epoch
  if (!current || current.user.id !== members[0].userId) throw new Error('The workspace session changed.')
  for (const member of members) {
    if (!tables[member.entityType]) throw new Error('This draft type is not supported. Export the complete change set.')
    if (!member.operationId) throw new Error('Review this change set before recovery.')
    const latest = await readDraft(member.key)
    if (latest?.generation !== member.generation) throw new Error('A newer draft exists. Reopen the change set before saving.')
  }
  if (generation !== epoch) throw new Error('The workspace session changed.')
  if (!navigator.onLine) throw new Error('You are offline. Your changes are kept in recovery drafts.')
  const result = await browserRequest<{ accepted: number; rejected: { reason: string }[] }>('/sync/push', {
    method: 'POST',
    body: JSON.stringify({
      atomic: true,
      operation_id: members[0].pendingOperationId,
      items: members.map((draft) => ({
        id: draft.operationId,
        entity_type: draft.entityType === 'edge' ? 'knowledge_graph_edge' : draft.entityType === 'event_reminder' ? 'calendar_event_reminder' : draft.entityType,
        entity_id: draft.entityId,
        operation: syncOperation(draft),
        hlc_timestamp: draft.payload.hlc_timestamp,
        expected_hlc: draft.baseRevision,
        recovery: draft.recovery ?? false,
        payload: draft.payload,
      })),
    }),
  })
  if (result.rejected.length || result.accepted !== members.length) {
    throw new Error(result.rejected[0]?.reason ?? 'The atomic change could not be saved. Recovery drafts are available.')
  }
  if (generation !== epoch) throw new Error('The workspace session changed.')

  mutationVersion++
  const readOnlySibling = (draft: RecoveryDraft) => draft.recovery && draft.entityType === 'quest_attachment'
  for (const draft of members) {
    // Atomic recovery validates this sibling without changing its retained row.
    // Its candidate HLC/display projection is not an acknowledged server version.
    if (readOnlySibling(draft)) continue
    const tableName = tables[draft.entityType]
    const existing = snapshot[tableName]?.find(row => row.id === draft.entityId)
    if (existing && existing.hlc_timestamp > String(draft.payload.hlc_timestamp)) continue
    snapshot[tableName] = [
      ...(snapshot[tableName] ?? []).filter((row) => row.id !== draft.entityId),
      entity(draft.payload),
    ]
  }
  loadedAt = refresh || members.some(readOnlySibling) ? 0 : Date.now()
  const residual = members.some(member => member.retainedFields && Object.keys(member.retainedFields).length)
  const cleanup = async () => {
    if (residual) {
      const residualId = crypto.randomUUID()
      await saveDraftBatch(members.map(member => {
        const acknowledged = readOnlySibling(member) ? { ...member.payload, hlc_timestamp: member.baseRevision } : member.payload
        return {
          expectedGeneration: member.generation,
          draft: { ...member, generation: crypto.randomUUID(), operationId: undefined,
            pendingOperationId: residualId, baseline: acknowledged, baseRevision: String(acknowledged.hlc_timestamp),
            payload: { ...acknowledged, ...member.retainedFields }, retainedFields: undefined, savedAt: new Date().toISOString() },
        }
      }), () => generation === epoch && currentBrowserSession()?.user.id === members[0].userId)
    } else if (!await removeDraftBatch(members)) {
      window.dispatchEvent(new Event('synapse-draft-cleanup-failed'))
    }
  }
  await cleanup().catch(() => {
    window.dispatchEvent(new Event('synapse-draft-cleanup-failed'))
  })
}

const readTables: Record<string, string> = {
  get_vaults: 'vaults', get_folders: 'folders', get_deleted_folders: 'folders',
  get_pages_for_vault: 'pages', get_deleted_pages_for_vault: 'pages', get_blocks: 'blocks',
  get_canvases: 'canvases', get_deleted_canvases: 'canvases', get_canvas_nodes_for_canvas: 'canvas_nodes', get_canvas_edges_for_canvas: 'canvas_edges',
  get_quests: 'quests', get_deleted_quests: 'quests', get_quest_collections: 'quest_collections', get_deleted_quest_collections: 'quest_collections',
  get_quest_subtasks: 'quest_subtasks', get_quest_reminders: 'quest_reminders', get_quest_attachments: 'quest_attachments',
  get_habits: 'habits', get_habit_completions: 'habit_completions',
  get_calendar_events: 'calendar_events', get_time_blocks_by_range: 'time_blocks', get_event_reminders: 'calendar_event_reminders',
  get_deleted_calendar_events: 'calendar_events',
  get_tags: 'tags', get_entity_tags: 'entity_tags', get_entities_by_tag: 'entity_tags', get_edges_by_vault: 'knowledge_graph_edges', get_edges_by_entity: 'knowledge_graph_edges',
  get_page_versions: 'page_versions', get_capture_items: 'capture_items', get_deleted_capture_items: 'capture_items', list_synix_conversations: 'synix_conversations',
}

export async function browserInvoke(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (command === 'get_quest_attachments') {
    const questId = String(args.questId ?? '')
    if (!questId) throw new Error('Open a task before checking its links.')
    const generation = epoch, version = mutationVersion
    const sequence = (attachmentReads.get(questId) ?? 0) + 1
    attachmentReads.set(questId, sequence)
    const value = await browserRequest<unknown>(`/quests/${encodeURIComponent(questId)}/attachments`, { cache: 'no-store' })
    if (generation !== epoch) throw new Error('The workspace session changed.')
    if (attachmentReads.get(questId) !== sequence || version !== mutationVersion) throw new Error('Task references changed while loading. Reopen the task to check them again.')
    if (!Array.isArray(value)) throw new Error('Task references returned an invalid response.')
    const rows = value.map(entity)
    if (rows.some(row => row.quest_id !== questId || row.is_deleted !== false)) throw new Error('Task references returned an invalid assignment.')
    snapshot.quest_attachments = (snapshot.quest_attachments ?? []).filter(row => row.quest_id !== questId).concat(rows)
    attachmentPublished.set(questId, sequence)
    return structuredClone(rows)
  }
  if (command === 'get_page_versions') {
    if (typeof args.pageId !== 'string' || !args.pageId) throw new Error('The Page identity is missing.')
    const generation = epoch, version = mutationVersion, pageId = args.pageId
    const sequence = (historyReads.get(pageId) ?? 0) + 1
    historyReads.set(pageId, sequence)
    const value = await browserRequest<unknown>(`/pages/${encodeURIComponent(pageId)}/versions`)
    if (generation !== epoch) throw new Error('The workspace session changed.')
    if (historyReads.get(pageId) !== sequence) throw new Error('A newer history read replaced this request.')
    if (!Array.isArray(value)) throw new Error('Version history returned an invalid response. Retry the history read.')
    const rows = value.map(entity)
    if (rows.some(row => row.page_id !== pageId || row.is_deleted !== false)) throw new Error('Version history returned an invalid Page assignment.')
    if (version !== mutationVersion) throw new Error('History changed while loading. Retry to inspect the saved versions.')
    snapshot.page_versions = (snapshot.page_versions ?? []).filter(row => row.page_id !== pageId).concat(rows)
    historyPublished.set(pageId, sequence)
    return structuredClone(rows)
  }
  const table = readTables[command]
  if (table) {
    const data = await load()
    const deleted = command.startsWith('get_deleted_')
    return (data[table] ?? []).filter(row => {
      const cancellation = command === 'get_calendar_events' && args.includeRecurrenceTombstones === true && typeof row.external_id === 'string' && row.external_id.startsWith('recurrence-exception:')
      if (Boolean(row.is_deleted) !== deleted && !cancellation) return false
      if (command === 'get_deleted_calendar_events' && typeof row.external_id === 'string' && row.external_id.startsWith('recurrence-exception:')) return false
      for (const [argument, field] of Object.entries({ vaultId: 'vault_id', canvasId: 'canvas_id', pageId: 'page_id', questId: 'quest_id', habitId: 'habit_id', eventId: 'event_id', tagId: 'tag_id' })) {
        if (args[argument] !== undefined && row[field] !== args[argument]) return false
      }
      if (command === 'get_edges_by_entity') return (row.source_entity_id === args.entityId && row.source_entity_type === args.entityType) || (row.target_entity_id === args.entityId && row.target_entity_type === args.entityType)
      if (command === 'get_entity_tags') return row.entity_id === args.entityId && row.entity_type === args.entityType
      if (command === 'get_vaults') return row.vault_type === 'cloud'
      return true
    }).map(row => structuredClone(row))
  }
  if (command === 'restore_capture_item') {
    return serializeWrite(async () => {
      if (!loadedAt) await load()
      const baseline = entity(args.baseline)
      if (baseline.is_deleted !== true || typeof baseline.vault_id !== 'string'
        || baseline.user_id !== currentBrowserSession()?.user.id || typeof baseline.hlc_timestamp !== 'string') {
        throw new Error('Refresh Trash and review the deleted Capture before restoring it.')
      }
      return commit('capture_item', { ...baseline, is_deleted: false, reminder_at: null }, baseline.hlc_timestamp,
        undefined, baseline, undefined, undefined, undefined, { restoreCapture: true })
    })
  }
  if (command === 'triage_capture_item') {
    return serializeWrite(async () => {
      const generation = epoch
      const baseline = entity(args.baseline)
      const targetType = args.targetType
      const folderId = args.folderId ?? null, collectionId = args.collectionId ?? null
      if (baseline.user_id !== currentBrowserSession()?.user.id || baseline.is_deleted !== false
        || baseline.is_triaged !== false || typeof baseline.vault_id !== 'string'
        || typeof baseline.hlc_timestamp !== 'string' || typeof baseline.title !== 'string'
        || typeof baseline.body !== 'string' || !['page', 'quest'].includes(String(targetType))
        || (targetType === 'page' && collectionId !== null) || (targetType === 'quest' && folderId !== null)) {
        throw new Error('Reopen an active Capture in this cloud vault before filing it.')
      }
      const current = currentBrowserSession()!
      const pending = (await listDrafts(current.user.id)).filter(draft => draft.operationId && draft.entityId === baseline.id
        && (draft.entityType === 'capture_item' || (draft.workflow === 'capture_archive' && draft.vaultId === baseline.vault_id)))
      if (generation !== epoch || currentBrowserSession()?.user.id !== current.user.id) throw new Error('The workspace session changed.')
      const root = pending.find(draft => draft.captureTriage)
      if (pending.length && !root) throw new Error('Resolve the earlier Capture request in Recovery before filing it.')
      let targetId: string
      if (root) {
        const members = orderedAtomicDrafts((await listDrafts(current.user.id)).filter(draft => draft.pendingOperationId === root.pendingOperationId))
        const target = members.find(draft => draft.entityType === targetType)
        if (!target || root.baseRevision !== baseline.hlc_timestamp
          || !equalRecoveryValue(logicalPayload(root.baseline ?? {}), logicalPayload(baseline))
          || target.payload.folder_id !== (targetType === 'page' ? folderId : undefined)
          || target.payload.collection_id !== (targetType === 'quest' ? collectionId : undefined)) {
          throw new Error('Retry the original filing unchanged, or review its complete Recovery change set.')
        }
        targetId = target.entityId
        await sendAtomicDrafts(members)
      } else {
        if (!loadedAt) await load()
        targetId = crypto.randomUUID()
        const timestamp = new Date().toISOString()
        const lastRank = [...(snapshot.quests ?? [])].filter(row => row.vault_id === baseline.vault_id
          && row.status === 'backlog' && row.collection_id === collectionId)
          .map(row => String(row.ordering_index)).sort((left, right) => left.localeCompare(right)).at(-1)
        const common = { id: targetId, vault_id: baseline.vault_id, title: baseline.title.trim() || 'Untitled Capture',
          is_deleted: false, hlc_timestamp: nextHlc(null), created_at: timestamp, updated_at: timestamp,
          is_pinned: false, exclude_from_ai: false, icon_emoji: null }
        const capture = { ...baseline, is_triaged: true, triaged_to_type: targetType, triaged_to_id: targetId }
        const target = targetType === 'page' ? { ...common, folder_id: folderId, word_count: 0,
          cover_image_url: null, emoji: null, banner_url: null } : { ...common, collection_id: collectionId,
          description: baseline.body, status: 'backlog', priority: 'none', category: null,
          start_date: null, due_date: null, my_day_date: null, estimate_minutes: null, energy_level: null,
          completed_at: null, is_starred: false, rrule: null,
          ordering_index: lastRank ? generateRankAfter(lastRank) : generateInitialRank() }
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(baseline.body))
        const block = targetType === 'page' ? { id: crypto.randomUUID(), page_id: targetId, block_type: 'text',
          content: baseline.body, content_hash: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join(''),
          ordering_index: 'a0', properties: null, is_deleted: false, hlc_timestamp: nextHlc(null),
          created_at: timestamp, updated_at: timestamp } : null
        if (generation !== epoch || currentBrowserSession()?.user.id !== current.user.id) throw new Error('The workspace session changed.')
        await commitAtomicEntities(crypto.randomUUID(), [
          { type: 'capture_item', table: 'capture_items', record: capture },
          { type: String(targetType), table: targetType === 'page' ? 'pages' : 'quests', record: target },
          ...(block ? [{ type: 'block', table: 'blocks', record: block }] : []),
        ], { [baseline.id]: baseline.hlc_timestamp, [targetId]: null, ...(block ? { [block.id]: null } : {}) }, [],
        { [baseline.id]: baseline, [targetId]: null, ...(block ? { [block.id]: null } : {}) }, baseline.id)
      }
      return { capture: structuredClone(snapshot.capture_items?.find(row => row.id === baseline.id)),
        page: targetType === 'page' ? structuredClone(snapshot.pages?.find(row => row.id === targetId)) : null,
        block: targetType === 'page' ? structuredClone(snapshot.blocks?.find(row => row.page_id === targetId)) : null,
        quest: targetType === 'quest' ? structuredClone(snapshot.quests?.find(row => row.id === targetId)) : null }
    })
  }
  if (command === 'apply_quest_capture') {
    return serializeWrite(async () => {
      const quest = entity(args.quest)
      const reminder = args.reminder ? entity(args.reminder) : null
      if (typeof args.operationId !== 'string' || !args.operationId || quest.is_deleted
        || !quest.vault_id || (reminder && (reminder.quest_id !== quest.id || reminder.is_deleted))) {
        throw new Error('The task capture is incomplete.')
      }
      await commitAtomicEntities(args.operationId, [
        { type: 'quest', table: 'quests', record: quest },
        ...(reminder ? [{ type: 'quest_reminder', table: 'quest_reminders', record: reminder }] : []),
      ], { [quest.id]: null, ...(reminder ? { [reminder.id]: null } : {}) })
      return { quest: structuredClone(snapshot.quests?.find(row => row.id === quest.id)),
        reminder: reminder ? structuredClone(snapshot.quest_reminders?.find(row => row.id === reminder.id)) : null }
    })
  }
  if (command === 'apply_canvas_operation') {
    return serializeWrite(async () => {
      if (!loadedAt) await load()
      const operation = args.payload as BrowserCanvasOperation | undefined
      if (!operation || !operation.operation_id || !Array.isArray(operation.nodes) || !Array.isArray(operation.edges)) {
        throw new Error('The canvas operation is incomplete.')
      }
      const entries = [
        ...operation.nodes.map((record) => ({ type: 'canvas_node', table: 'canvas_nodes', record: entity(record) })),
        ...operation.edges.map((record) => ({ type: 'canvas_edge', table: 'canvas_edges', record: entity(record) })),
      ]
      await commitAtomicEntities(operation.operation_id, entries)
      return undefined
    })
  }
  if (command === 'apply_calendar_operation') {
    return serializeWrite(async () => {
      if (!loadedAt) await load()
      const operation = args.payload as { operation_id: string; events: Entity[]; expected_revisions: Record<string, string | null>; restore_event_ids?: string[] } | undefined
      if (!operation?.operation_id || !Array.isArray(operation.events) || !operation.events.length || !operation.expected_revisions) throw new Error('The calendar change set is incomplete.')
      await commitAtomicEntities(operation.operation_id, operation.events.map(record => ({ type: 'calendar_event', table: 'calendar_events', record: entity(record) })), operation.expected_revisions, operation.restore_event_ids)
    })
  }
  if (command === 'set_time_block_completed') {
    return serializeWrite(async () => {
      if (!loadedAt) await load()
      const row = snapshot.time_blocks?.find(item => item.id === args.blockId && item.vault_id === args.vaultId)
      if (!row || row.is_deleted || typeof args.completed !== 'boolean' || row.is_completed === args.completed
        || typeof args.expectedRevision !== 'string' || row.hlc_timestamp !== args.expectedRevision) {
        throw new Error('The time block changed. Reopen it before changing completion.')
      }
      return commit('time_block', { ...row, is_completed: args.completed }, args.expectedRevision, undefined, row)
    })
  }
  if (command === 'complete_habit') {
    return serializeWrite(async () => {
      const habit = entity(args.habit)
      const completion = entity(args.completion)
      const baseline = args.baseline === undefined ? undefined : entity(args.baseline)
      if (habit.is_deleted || completion.is_deleted || completion.habit_id !== habit.id
        || completion.user_id !== habit.user_id || (baseline && (baseline.id !== habit.id
          || baseline.vault_id !== habit.vault_id || baseline.user_id !== habit.user_id || baseline.is_deleted
          || typeof baseline.hlc_timestamp !== 'string'))) {
        throw new Error('Reopen this habit before completing it.')
      }
      await commitAtomicEntities(typeof args.operationId === 'string' && args.operationId ? args.operationId : crypto.randomUUID(), [
        { type: 'habit', table: 'habits', record: habit },
        { type: 'habit_completion', table: 'habit_completions', record: completion },
      ], baseline ? { [habit.id]: baseline.hlc_timestamp, [completion.id]: null } : undefined, [],
      baseline ? { [habit.id]: baseline, [completion.id]: null } : undefined)
      return { habit: structuredClone(snapshot.habits?.find(row => row.id === habit.id)),
        completion: structuredClone(snapshot.habit_completions?.find(row => row.id === completion.id)) }
    })
  }
  const match = /^(create|update|upsert|move|delete)_(.+)$/.exec(command)
  if (match && tables[match[2]]) {
    const [, action, type] = match
    return serializeWrite(async () => {
      // Keep the revision the editor read, even if it is stale. The server must
      // reject conflicts, rather than silently treating fresh content as our base.
      if (!loadedAt) await load()
      if (action === 'delete') {
        const id = Object.entries(args).find(([key]) => key.endsWith('Id'))?.[1]
        const row = snapshot[tables[type]]?.find(item => item.id === id)
        if (!row) throw new Error('The item no longer exists. Refresh the workspace.')
        if (type === 'edge') {
          const revision = args.reviewedRevision
          if (typeof revision !== 'string' || row.hlc_timestamp !== revision || row.is_deleted) {
            throw new Error('The graph relationship changed. Review it again.')
          }
          return commit(type, { ...row, is_deleted: true }, revision, undefined, row)
        }
        if (type === 'habit' && args.baseline !== undefined) {
          const baseline = entity(args.baseline)
          if (baseline.id !== row.id || baseline.vault_id !== row.vault_id || baseline.user_id !== row.user_id
            || baseline.is_deleted || typeof baseline.hlc_timestamp !== 'string') throw new Error('Reopen this habit before deleting it.')
          return commit(type, { ...baseline, is_deleted: true }, baseline.hlc_timestamp, undefined, baseline)
        }
        if ((type === 'quest_subtask' || type === 'quest_attachment' || type === 'quest_reminder') && args.baseline !== undefined) {
          const baseline = entity(args.baseline)
          if (baseline.id !== row.id || baseline.quest_id !== row.quest_id || baseline.is_deleted || typeof baseline.hlc_timestamp !== 'string') {
            throw new Error('Reopen this task item before deleting it.')
          }
          return commit(type, { ...baseline, is_deleted: true }, baseline.hlc_timestamp, undefined, baseline)
        }
        return commit(type, { ...row, is_deleted: true })
      }
      const record = entity(Object.entries(args).find(([key, value]) => key !== 'baseline'
        && value && typeof value === 'object' && 'id' in value)?.[1])
      if (action === 'create' && type === 'page' && args.authoredBlank === true) {
        return commit(type, record, null, undefined, null, undefined, undefined, undefined, { authoredBlankPage: true })
      }
      if (type === 'page_version' && action === 'create') {
        const source = args.versionFormDraft as RecoveryDraft | undefined
        return commit(type, record, null, undefined, null, undefined, source)
      }
      if ((type === 'capture_item' || type === 'quest' || type === 'quest_collection' || type === 'habit') && action === 'create') return commit(type, record, null, undefined, null)
      if (type === 'habit' && action === 'update' && args.baseline !== undefined) {
        const baseline = entity(args.baseline)
        if (baseline.id !== record.id || baseline.vault_id !== record.vault_id || baseline.user_id !== record.user_id
          || baseline.is_deleted || record.is_deleted || typeof baseline.hlc_timestamp !== 'string') {
          throw new Error('Reopen this habit before saving its changes.')
        }
        return commit(type, record, baseline.hlc_timestamp, undefined, baseline)
      }
      if (type === 'quest_collection' && action === 'update' && args.baseline !== undefined) {
        const baseline = entity(args.baseline)
        if (baseline.id !== record.id || baseline.vault_id !== record.vault_id || record.is_deleted
          || typeof baseline.hlc_timestamp !== 'string') {
          throw new Error('Reopen this collection before saving its changes.')
        }
        return commit(type, record, baseline.hlc_timestamp, undefined, baseline)
      }
      if (type === 'quest_reminder' && action === 'upsert' && args.creating === true) return commit(type, record, null, undefined, null)
      if ((type === 'quest_subtask' || type === 'quest_attachment') && action === 'upsert') {
        if (args.linkRevisions !== undefined) {
          const revisions = args.linkRevisions
          if (!revisions || typeof revisions !== 'object' || Array.isArray(revisions)
            || !('quest_hlc' in revisions) || typeof revisions.quest_hlc !== 'string' || !/^\d{13}:\d{6}:[^:\s]+$/.test(revisions.quest_hlc) || revisions.quest_hlc.length > 128
            || !('target_hlc' in revisions) || typeof revisions.target_hlc !== 'string' || !/^\d{13}:\d{6}:[^:\s]+$/.test(revisions.target_hlc) || revisions.target_hlc.length > 128
            || Object.keys(revisions).length !== 2 || type !== 'quest_attachment' || args.creating !== true
            || record.mime_type !== 'application/x-synapse-link' || record.is_deleted !== false) throw new Error('Review the original task and linked item before creating this relationship.')
          return commit(type, record, null, undefined, null, { quest_hlc: revisions.quest_hlc, target_hlc: revisions.target_hlc })
        }
        if (args.creating === true) return commit(type, record, null, undefined, null)
        if (args.baseline !== undefined) {
          const baseline = entity(args.baseline)
          if (baseline.id !== record.id || baseline.quest_id !== record.quest_id || baseline.is_deleted || typeof baseline.hlc_timestamp !== 'string') {
            throw new Error('Reopen this task item before saving its changes.')
          }
          return commit(type, record, baseline.hlc_timestamp, undefined, baseline)
        }
      }
      if (type === 'quest' && action === 'update' && args.baseline !== undefined) {
        const baseline = entity(args.baseline)
        const validLifecycle = args.restoring === true ? baseline.is_deleted === true && record.is_deleted === false
          : !baseline.is_deleted && !record.is_deleted
        if (baseline.id !== record.id || baseline.vault_id !== record.vault_id || !validLifecycle
          || (baseline.status !== record.status && !(args.transitioning === true && ['backlog', 'todo', 'in_progress'].includes(String(record.status))))
          || typeof baseline.hlc_timestamp !== 'string') {
          throw new Error('Reopen this task before saving its changes.')
        }
        return commit(type, record, baseline.hlc_timestamp, undefined, baseline, undefined, undefined, args.sourceDraft)
      }
      if (type === 'capture_item' && action === 'update' && args.baseline !== undefined) {
        const baseline = entity(args.baseline)
        if (baseline.id !== record.id || baseline.vault_id !== record.vault_id || baseline.user_id !== record.user_id
          || baseline.is_deleted || typeof baseline.hlc_timestamp !== 'string') {
          throw new Error('Reopen this capture before saving its changes.')
        }
        return commit(type, record, baseline.hlc_timestamp, undefined, baseline)
      }
      return commit(type, record)
    })
  }
  throw new Error(`${command.replaceAll('_', ' ')} is not available in the browser yet.`)
}
