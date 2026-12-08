import { GRAPH_EDGE_OPTIONS, GRAPH_ENTITY_OPTIONS } from '../components/KnowledgeGraphFiltersData'
import { browserDraftLease, browserSessionGuard } from './browserSession'
import { checkGraphView, saveGraphView, type SavedGraphViewInput } from './connectedGraph'
import { draftKey, readDraft, saveDraft, type RecoveryDraft } from './drafts'

const workflow = 'graph_view_save'

function validName(name: string) {
  return name.length > 0 && name.length <= 80
    && [...name].every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
}

export async function keepGraphView(vaultId: string, input: SavedGraphViewInput): Promise<RecoveryDraft> {
  if (!validName(input.name)) throw new Error('Enter a single-line name for the Graph view.')
  const lease = browserDraftLease()
  if (!lease?.isCurrent()) throw new Error('Open this account’s protected drafts before saving a Graph view.')
  const key = draftKey(lease.userId, vaultId, workflow, vaultId)
  if (await readDraft(key)) throw new Error('Check the previous Graph view save in Recovery.')
  const draft: RecoveryDraft = { key, userId: lease.userId, vaultId, entityType: workflow, entityId: vaultId, workflow,
    operationId: crypto.randomUUID(), generation: crypto.randomUUID(), schemaVersion: 2, baseRevision: null,
    title: 'Original Graph view save', payload: input, savedAt: new Date().toISOString() }
  await saveDraft(draft, null, lease.isCurrent, lease.writer)
  return draft
}

function savedInput(payload: RecoveryDraft['payload']): SavedGraphViewInput {
  const { name, settings } = payload
  if (typeof name !== 'string' || !validName(name.trim()) || !settings || typeof settings !== 'object'
    || !('mode' in settings) || !('kinds' in settings) || !('relations' in settings)
    || (settings.mode !== 'graph' && settings.mode !== 'list')
    || !Array.isArray(settings.kinds) || !Array.isArray(settings.relations)) {
    throw new Error('The protected Graph view input could not be verified.')
  }
  const { kinds, relations } = settings
  const selectedKinds = GRAPH_ENTITY_OPTIONS.map(item => item.value).filter(value => kinds.includes(value)).sort()
  const selectedRelations = GRAPH_EDGE_OPTIONS.map(item => item.value).filter(value => relations.includes(value)).sort()
  if (selectedKinds.length !== kinds.length || selectedRelations.length !== relations.length) {
    throw new Error('The protected Graph view filters could not be verified.')
  }
  return { name: name.trim(), settings: { mode: settings.mode, kinds: selectedKinds, relations: selectedRelations } }
}

export async function reconcileGraphView(draft: RecoveryDraft, signal: AbortSignal, readOnly: boolean) {
  const lease = browserDraftLease(), guard = browserSessionGuard()
  if (!lease?.isCurrent() || draft.userId !== lease.userId || draft.workflow !== workflow || draft.entityType !== workflow
    || draft.entityId !== draft.vaultId || draft.key !== draftKey(draft.userId, draft.vaultId, workflow, draft.vaultId)
    || !draft.operationId || !draft.generation || draft.schemaVersion !== 2) throw new Error('Open the original protected Graph view save.')
  const current = await readDraft(draft.key)
  guard(); signal.throwIfAborted()
  if (!current || current.generation !== draft.generation || current.operationId !== draft.operationId) {
    throw new Error('The protected Graph view save changed. Reopen Recovery.')
  }
  const input = savedInput(current.payload)
  const receipt = readOnly ? await checkGraphView(draft.vaultId, draft.operationId, signal)
    : await saveGraphView(draft.vaultId, draft.operationId, input, signal)
  guard(); signal.throwIfAborted()
  if (receipt.id !== draft.operationId || receipt.name !== input.name || receipt.settings.mode !== input.settings.mode
    || JSON.stringify(receipt.settings.kinds) !== JSON.stringify(input.settings.kinds)
    || JSON.stringify(receipt.settings.relations) !== JSON.stringify(input.settings.relations)) {
    throw new Error('The Graph view acknowledgment did not match the protected save.')
  }
  return receipt
}
