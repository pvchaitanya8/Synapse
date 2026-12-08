import type { NativeCaptureDeviceDraftExport, NativeCaptureDeviceDraftReceipt } from './nativeCaptureTriage'

export interface DeviceDraftSection { key: string; label: string; rows: Readonly<Record<string, unknown>>[] }
const names: Record<string, string> = { capture_items: 'Capture', pages: 'Page', blocks: 'Page blocks', page_versions: 'Page history',
  quests: 'Quest', quest_subtasks: 'Steps', quest_reminders: 'Reminders', quest_attachments: 'Attachments',
  knowledge_graph_edges: 'Connections', entity_tags: 'Legacy metadata' }
export const deviceDraftObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Inspection never normalizes, merges or returns a payload suitable for submission. */
export function inspectNativeDeviceDraft(value: NativeCaptureDeviceDraftExport, selected: NativeCaptureDeviceDraftReceipt,
  userId: string, vaultId: string): { sections: DeviceDraftSection[]; known: boolean } {
  const receipt = value.receipt
  if (!receipt || !['retained', 'read_only'].includes(receipt.state) || selected.vault_id !== vaultId
    || ['draft_id', 'generation', 'vault_id', 'operation_id', 'capture_id', 'entity_type', 'entity_id', 'title', 'saved_at', 'envelope_hash']
      .some(key => receipt[key as keyof typeof receipt] !== selected[key as keyof typeof selected])
    || typeof value.document_json !== 'string' || new TextEncoder().encode(value.document_json).byteLength > 24 * 1024 * 1024) {
    throw new Error('This device draft no longer matches the selected record. Nothing has been changed.')
  }
  const document: unknown = JSON.parse(value.document_json)
  if (!deviceDraftObject(document) || document.user_id !== userId || !deviceDraftObject(document.request)
    || document.request.draft_id !== receipt.draft_id || document.request.generation !== receipt.generation
    || document.request.vault_id !== vaultId || document.request.operation_id !== receipt.operation_id
    || document.capture_id !== receipt.capture_id || document.entity_type !== receipt.entity_type
    || document.entity_id !== receipt.entity_id || document.title !== receipt.title || document.saved_at !== receipt.saved_at) {
    throw new Error('This device draft belongs to another account or record. Nothing has been changed.')
  }
  const known = document.schema_version === 1 && deviceDraftObject(document.work) && document.work.schema_version === 1
    && deviceDraftObject(document.work.records)
  if (!known || !deviceDraftObject(document.work) || !deviceDraftObject(document.work.records)) return { sections: [], known: false }
  const sections: DeviceDraftSection[] = []
  for (const [key, rows] of Object.entries(document.work.records)) {
    if (!Array.isArray(rows) || rows.some(row => !deviceDraftObject(row))) throw new Error('Device draft fields could not be inspected. The retained copy is unchanged.')
    if (rows.length) sections.push({ key, label: Object.hasOwn(names, key) ? names[key] : 'Unfamiliar fields', rows })
  }
  return { sections, known: true }
}
