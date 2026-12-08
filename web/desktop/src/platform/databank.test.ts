import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stageDatabankChange, submitDatabankChange } from './databank'
import { BrowserRequestError } from './browserSession'
import { type RecoveryDraft } from './drafts'

const fixture = vi.hoisted(() => ({
  sent: vi.fn(), drafts: new Map<string, RecoveryDraft>(), generation: 0, userId: 'researcher',
}))
vi.mock('./browserSession', () => ({
  BrowserRequestError: class extends Error { readonly status: number; constructor(message: string, status: number) { super(message); this.status = status } },
  browserDraftLease: () => ({ userId: fixture.userId, isExpired: () => false, isCurrent: () => true }),
  browserRequest: fixture.sent,
  browserSessionGuard: () => {
    const generation = fixture.generation
    return () => { if (generation !== fixture.generation) throw new Error('The workspace session changed.') }
  },
}))
vi.mock('./browserRepository', () => ({ invalidateBrowserEntities: vi.fn() }))
vi.mock('./drafts', () => ({
  handoffDraft: async (source: RecoveryDraft, destination: RecoveryDraft) => {
    if (fixture.drafts.get(source.key)?.generation !== source.generation || fixture.drafts.has(destination.key)) throw new Error('Draft changed.')
    fixture.drafts.delete(source.key); fixture.drafts.set(destination.key, destination)
  },
  draftKey: (...segments: string[]) => JSON.stringify(segments),
  listDrafts: async () => [...fixture.drafts.values()],
  readDraft: async (key: string) => fixture.drafts.get(key),
  saveDraft: async (draft: RecoveryDraft, expected: string | null) => {
    if ((fixture.drafts.get(draft.key)?.generation ?? null) !== expected) throw new Error('Pending change exists.')
    fixture.drafts.set(draft.key, draft)
  },
  removeDraft: async (key: string, expected: string) => fixture.drafts.get(key)?.generation === expected && fixture.drafts.delete(key),
}))

const vault = '11111111-1111-4111-8111-111111111111'
const collection = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  fixture.sent.mockReset()
  fixture.drafts.clear()
  fixture.generation = 0
  fixture.userId = 'researcher'
})

describe('Databank write receipts', () => {
  it('retains the original payload after an unknown outcome and retries it unchanged', async () => {
    const draft = await stageDatabankChange(vault, collection, collection, 'create', 'Sample', { name: 'Sample', properties: [] })
    fixture.sent.mockRejectedValueOnce(new Error('Connection lost'))
    await expect(submitDatabankChange(draft)).rejects.toThrow('Connection lost')
    expect(fixture.drafts.get(draft.key)).toEqual(draft)
    fixture.sent.mockResolvedValueOnce({ id: collection, revision: 1 })
    await expect(submitDatabankChange(draft)).resolves.toMatchObject({ saved: { id: collection, revision: 1 } })
    expect(fixture.sent.mock.calls[0]).toEqual(fixture.sent.mock.calls[1])
    expect(fixture.drafts.has(draft.key)).toBe(false)
  })

  it.each([403, 404])('keeps prior outcomes unresolved when receipt lookup is denied (%s)', async status => {
    const draft = await stageDatabankChange(vault, collection, collection, 'create', 'Sample', { name: 'Sample' })
    fixture.sent.mockRejectedValueOnce(new BrowserRequestError('Receipt unavailable', status))
    await expect(submitDatabankChange(draft)).rejects.toThrow('Receipt unavailable')
    expect(fixture.drafts.get(draft.key)?.payload.outcome).toBe('pending')
    fixture.sent.mockResolvedValueOnce({ id: collection, revision: 1 })
    await expect(submitDatabankChange(draft)).resolves.toMatchObject({ saved: { id: collection, revision: 1 } })
  })

  it('fences a late acknowledgment after session retirement', async () => {
    const draft = await stageDatabankChange(vault, collection, collection, 'create', 'Sample', { name: 'Sample' })
    fixture.sent.mockImplementationOnce(async () => {
      fixture.generation += 1
      return { id: collection, revision: 1 }
    })
    await expect(submitDatabankChange(draft)).rejects.toThrow('workspace session changed')
    expect(fixture.drafts.has(draft.key)).toBe(true)
  })

  it('never sends a draft owned by another account', async () => {
    const draft = await stageDatabankChange(vault, collection, collection, 'create', 'Sample', { name: 'Sample' })
    fixture.userId = 'another-account'
    await expect(submitDatabankChange(draft)).rejects.toThrow('original workspace')
    expect(fixture.sent).not.toHaveBeenCalled()
  })

  it('retains Collection filing while an original Archive outcome is unresolved', async () => {
    const capture = '33333333-3333-4333-8333-333333333333'
    const record = '44444444-4444-4444-8444-444444444444'
    const input = { capture_id: capture, expected_capture_revision: 'original', expected_schema_revision: 1,
      title: 'Specimen', disposition: 'keep' }
    const filing = await stageDatabankChange(vault, collection, record, 'record-capture', 'Specimen', input)
    const key = JSON.stringify(['researcher', vault, 'capture_archive', capture])
    fixture.drafts.set(key, { key, userId: 'researcher', vaultId: vault, entityId: capture, entityType: 'capture_archive',
      workflow: 'capture_archive', operationId: crypto.randomUUID(), title: 'Archive Capture', payload: { archived: true },
      baseRevision: 'original', savedAt: new Date().toISOString() })
    await expect(stageDatabankChange(vault, collection, record, 'record-capture', 'Specimen', input)).rejects.toThrow('original Archive request')
    await expect(submitDatabankChange(filing)).rejects.toThrow('original Archive request')
    expect(fixture.sent).not.toHaveBeenCalled()
    expect(fixture.drafts.get(filing.key)).toEqual(filing)
    fixture.drafts.delete(key)
    fixture.sent.mockResolvedValueOnce({ id: record, revision: 1 })
    await expect(submitDatabankChange(filing)).resolves.toMatchObject({ saved: { id: record, revision: 1 } })
  })

  it('atomically transfers the reviewed raw schema into one retry record before dispatch', async () => {
    const source: RecoveryDraft = { key: JSON.stringify(['researcher', vault, 'databank', collection, 'schema-editor']),
      userId: 'researcher', vaultId: vault, entityType: 'databank', entityId: collection, editorId: 'schema-editor',
      workflow: 'databank_schema_form', generation: crypto.randomUUID(), title: 'Schema',
      payload: { properties: [] }, baseRevision: '1', savedAt: new Date().toISOString() }
    fixture.drafts.set(source.key, source)
    const operation = await stageDatabankChange(vault, collection, collection, 'schema', 'Schema',
      { expected_revision: 1, properties: [], review_fingerprint: 'reviewed' }, source)
    expect(fixture.drafts.has(source.key)).toBe(false)
    expect([...fixture.drafts.values()]).toEqual([operation])
    expect(fixture.sent).not.toHaveBeenCalled()
    await expect(stageDatabankChange(vault, collection, collection, 'schema', 'Schema', {}, source)).rejects.toThrow()
  })
})
