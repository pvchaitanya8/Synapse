import type { NativeCaptureDeviceDraftExport, NativeCaptureDeviceDraftReceipt } from '../platform/nativeCaptureTriage'

export const receipt: NativeCaptureDeviceDraftReceipt = { draft_id: '11111111-1111-4111-8111-111111111111', generation: '22222222-2222-4222-8222-222222222222',
  vault_id: '33333333-3333-4333-8333-333333333333', operation_id: '44444444-4444-4444-8444-444444444444', capture_id: '55555555-5555-4555-8555-555555555555',
  entity_type: 'page', entity_id: '66666666-6666-4666-8666-666666666666', title: 'Later device research', saved_at: '2026-10-13T12:00:00Z', envelope_hash: 'a'.repeat(64), state: 'unchecked' }
export const user = '77777777-7777-4777-8777-777777777777'
export function draftValue(): NativeCaptureDeviceDraftExport {
  return { receipt: { ...receipt, state: 'retained' }, document_json: JSON.stringify({ schema_version: 1, user_id: user, request: {
    draft_id: receipt.draft_id, generation: receipt.generation, vault_id: receipt.vault_id, operation_id: receipt.operation_id },
    capture_id: receipt.capture_id, entity_type: receipt.entity_type, entity_id: receipt.entity_id, title: receipt.title, saved_at: receipt.saved_at,
    work: { schema_version: 1, records: { pages: [{ id: receipt.entity_id, title: 'Exact title', is_deleted: 1, opaque: { ordered: [3, 1, 2] } }],
      blocks: [{ id: 'opaque-block', content: '<img src=x onerror=alert(1)>', properties: '{ "future": [2,1] }' }], future_table: [{ future: ['preserve'] }] } } }) }
}
