import { browserDraftLease, browserRequest, browserSessionGuard } from './browserSession'
import { draftKey, readDraft, saveDraft, type RecoveryDraft } from './drafts'
import { generatePageAppendRanks } from '../utils/pageBlockRank'

const workflow = 'page_template_insert'
const digest = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const route = (vault: string, page: string) =>
  `/vaults/${encodeURIComponent(vault)}/pages/${encodeURIComponent(page)}/template-insert`

export type TemplateChoice = {
  id: string
  name: string
  description: string
  blocks: { kind: 'heading' | 'paragraph' | 'bulletList'; lines: string[] }[]
}
export type PageTemplatePreview = {
  title: string
  source_stamp: string
  catalog_revision: string
  order_ranks: string[]
  choices: TemplateChoice[]
}
type TemplateReceipt = { id: string; vault_id: string; page_id: string; template_id: string }

export function readPageTemplatePreview(vault: string, page: string, signal: AbortSignal) {
  return browserRequest<PageTemplatePreview>(route(vault, page), { signal, cache: 'no-store' })
}

export async function keepPageTemplateInsertion(vaultId: string, pageId: string, preview: PageTemplatePreview,
  choice: TemplateChoice) {
  const lease = browserDraftLease()
  if (!lease?.isCurrent()) throw new Error('Open protected browser drafts before inserting a template.')
  const key = draftKey(lease.userId, vaultId, workflow, pageId)
  if (await readDraft(key)) throw new Error('Check the previous template insertion in Recovery.')
  const ranks = generatePageAppendRanks(preview.order_ranks, choice.blocks.length)
  const draft: RecoveryDraft = { key, userId: lease.userId, vaultId, entityType: workflow, entityId: pageId, workflow,
    operationId: crypto.randomUUID(), generation: crypto.randomUUID(), schemaVersion: 2, baseRevision: null,
    title: 'Original Page template insertion', payload: { template_id: choice.id, source_stamp: preview.source_stamp,
      catalog_revision: preview.catalog_revision, ranks }, savedAt: new Date().toISOString() }
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  return draft
}

export async function reconcilePageTemplateInsertion(draft: RecoveryDraft, signal: AbortSignal, readOnly: boolean) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.entityId)
    || !draft.operationId || !draft.generation || draft.schemaVersion !== 2) throw new Error('Open the original protected template insertion.')
  const stored = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!stored || stored.generation !== draft.generation || stored.operationId !== draft.operationId) {
    throw new Error('The original template insertion changed. Reopen Recovery.')
  }
  const { template_id, source_stamp, catalog_revision, ranks } = stored.payload
  if (typeof template_id !== 'string' || !digest(source_stamp) || !digest(catalog_revision)
    || !Array.isArray(ranks) || ranks.length < 1 || ranks.length > 24
    || !ranks.every(rank => typeof rank === 'string' && /^[!-~]{1,128}$/.test(rank))) {
    throw new Error('The protected template insertion could not be verified.')
  }
  const receipt = await browserRequest<TemplateReceipt>(
    route(draft.vaultId, draft.entityId) + '/' + encodeURIComponent(draft.operationId),
    readOnly ? { signal, cache: 'no-store' }
      : { method: 'PUT', signal, body: JSON.stringify({ template_id, source_stamp, catalog_revision, ranks }) },
  )
  guard(); signal.throwIfAborted()
  if (receipt.id !== draft.operationId || receipt.page_id !== draft.entityId || receipt.vault_id !== draft.vaultId
    || receipt.template_id !== template_id) throw new Error('The receipt did not match the protected template insertion.')
  return receipt
}
