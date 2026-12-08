import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearDrafts, closeDraftDatabase, draftKey, listDrafts, removeAcknowledgedDraft, removeDraft, removeDraftBatch, saveDraft, saveDraftBatch, watchDraftChanges, type RecoveryDraft } from './drafts'
import { groupRecoveryDrafts, orderedAtomicDrafts } from './recoverySet'
import { acknowledgeBrowserLogout, stageBrowserLogout } from './browserLogoutIntent'

const draft = (userId: string, vaultId = 'vault-a'): RecoveryDraft => ({ key: draftKey(userId, vaultId, 'page', 'page-a'), userId, vaultId, entityType: 'page', entityId: 'page-a', title: 'Research notes', payload: { title: 'Unsaved title' }, baseRevision: '1234567890123:000000:test', savedAt: new Date().toISOString() })
beforeEach(async () => { await clearDrafts('alice'); await clearDrafts('bob') })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function changeSet(userId = 'alice', operation = 'set-one'): RecoveryDraft[] {
  return ['page-a', 'page-b'].map((entityId, index) => ({
    ...draft(userId), entityId, key: draftKey(userId, 'vault-a', 'page', entityId, 'editor', operation),
    generation: `generation-${index}`, operationId: `item-${index}`, pendingOperationId: operation,
    pendingOperationIndex: index, pendingOperationSize: 2,
  }))
}
describe('recovery drafts', () => {
  it('an older request acknowledgment cannot remove either its replacement or the linked raw checkpoint', async () => {
    const source = { ...draft('alice'), key: draftKey('alice', 'vault-a', 'page', 'page-a', 'raw'), generation: 'raw-one' }
    const pending = { ...draft('alice'), generation: 'request-one', operationId: 'operation', sourceCheckpoint: { key: source.key, generation: source.generation } }
    await saveDraft(source); await saveDraft(pending)
    const replacement = { ...pending, generation: 'new-request', operationId: 'new-operation', payload: { title: 'New pending edit' } }
    await saveDraft(replacement, pending.generation)
    expect(await removeAcknowledgedDraft(pending)).toBe(false)
    expect(await listDrafts('alice')).toEqual(expect.arrayContaining([source, replacement]))
  })
  it.each(['account', 'vault', 'entity', 'workflow', 'operation', 'generation'] as const)(
    'acknowledgment preserves a source with different %s ownership', async kind => {
      const source: RecoveryDraft = { ...draft('alice'), key: draftKey('alice', 'vault-a', 'page', 'page-a', 'raw'), generation: 'raw-one' }
      if (kind === 'account') source.userId = 'bob'
      if (kind === 'vault') source.vaultId = 'other-vault'
      if (kind === 'entity') source.entityId = 'other-page'
      if (kind === 'workflow') source.workflow = 'page_version_form'
      if (kind === 'operation') source.operationId = 'unconfirmed-other-operation'
      if (kind === 'generation') source.generation = 'raw-newer'
      const pending = { ...draft('alice'), generation: 'request-one', operationId: 'operation', sourceCheckpoint: { key: source.key, generation: 'raw-one' } }
      await saveDraft(source); await saveDraft(pending)
      expect(await removeAcknowledgedDraft(pending)).toBe(true)
      expect(await listDrafts(source.userId)).toEqual([source])
    })
  it('sign-out prevents late draft writes while cleanup leaves other account drafts intact', async () => {
    await saveDraft(draft('alice')); await saveDraft(draft('bob'))
    const intent = stageBrowserLogout('alice')
    try {
      await clearDrafts('alice')
      await expect(saveDraft({ ...draft('alice'), payload: { title: 'Late private edit' } })).rejects.toThrow('session changed')
      expect(await listDrafts('alice')).toEqual([])
      expect(await listDrafts('bob')).toHaveLength(1)
    } finally { acknowledgeBrowserLogout(intent) }
  })
  it('announces only committed changes without sharing draft content', async () => {
    const messages: unknown[] = []
    vi.stubGlobal('BroadcastChannel', class {
      postMessage = (value: unknown) => { messages.push(value) }
      close = vi.fn()
    })
    const refresh = vi.fn()
    const stop = watchDraftChanges('alice', refresh)
    try {
      await saveDraft({ ...draft('alice'), generation: 'first' })
      expect(refresh).toHaveBeenCalledOnce()
      expect(messages).toEqual([{ type: 'changed', userId: 'alice' }])
      await expect(saveDraft({ ...draft('alice'), generation: 'next' }, 'wrong')).rejects.toThrow('newer draft')
      expect(await removeDraft(draft('alice').key, 'wrong')).toBe(false)
      expect(messages).toHaveLength(1)
      await clearDrafts('bob')
      expect(refresh).toHaveBeenCalledOnce()
      await removeDraft(draft('alice').key, 'first')
      expect(refresh).toHaveBeenCalledTimes(2)
      expect(messages.at(-1)).toEqual({ type: 'changed', userId: 'alice' })
    } finally { stop() }
  })
  it('refreshes only the owning account for cross-tab messages and stops on cleanup', () => {
    const channels: Array<{ onmessage: ((event: MessageEvent) => void) | null; close: () => void }> = []
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((event: MessageEvent) => void) | null = null
      close = vi.fn()
      constructor() { channels.push(this) }
    })
    const refresh = vi.fn()
    const stop = watchDraftChanges('alice', refresh)
    for (const value of [null, 'invalid', { type: 'changed', userId: 'bob' }, { type: 'logout', userId: 'alice' }]) {
      channels[0].onmessage?.(new MessageEvent('message', { data: value }))
    }
    expect(refresh).not.toHaveBeenCalled()
    channels[0].onmessage?.(new MessageEvent('message', { data: { type: 'changed', userId: 'alice' } }))
    expect(refresh).toHaveBeenCalledOnce()
    stop()
    expect(channels[0].close).toHaveBeenCalledOnce()
    window.dispatchEvent(new CustomEvent('synapse-drafts-changed', { detail: { userId: 'alice' } }))
    expect(refresh).toHaveBeenCalledOnce()
  })
  it('preserves successful storage and refreshes on visibility when broadcasting is blocked', async () => {
    vi.stubGlobal('BroadcastChannel', class { constructor() { throw new DOMException('Blocked', 'SecurityError') } })
    const refresh = vi.fn()
    const stop = watchDraftChanges('alice', refresh)
    try {
      await saveDraft(draft('alice'))
      expect(await listDrafts('alice')).toHaveLength(1)
      expect(refresh).toHaveBeenCalledOnce()
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
      document.dispatchEvent(new Event('visibilitychange'))
      expect(refresh).toHaveBeenCalledTimes(2)
    } finally { stop() }
  })
  it('stages and discards a complete change set in one transaction', async () => {
    const members = changeSet()
    await saveDraftBatch(members.map(value => ({ draft: value, expectedGeneration: null })))
    expect(await listDrafts('alice')).toEqual(members)
    expect(await removeDraft(members[0].key, members[0].generation)).toBe(false)
    expect(await removeDraftBatch([members[0]])).toBe(false)
    expect(await listDrafts('alice')).toEqual(members)
    expect(await removeDraftBatch(members)).toBe(true)
    expect(await listDrafts('alice')).toEqual([])
  })
  it('does not partially replace or delete a set when a generation is stale', async () => {
    const members = changeSet()
    await saveDraftBatch(members.map(value => ({ draft: value })))
    const newer = members.map(value => ({ ...value, generation: `new-${value.generation}`, payload: { title: 'Newer work' } }))
    await saveDraftBatch(newer.map((value, index) => ({ draft: value, expectedGeneration: members[index].generation })))
    await expect(saveDraftBatch(members.map((value, index) => ({ draft: value, expectedGeneration: index ? 'wrong' : newer[index].generation })))).rejects.toThrow('newer draft')
    expect(await removeDraftBatch([newer[0], members[1]])).toBe(false)
    expect(await listDrafts('alice')).toEqual(newer)
  })
  it('prevents an individual edit from detaching a member or another editor from appending to a set', async () => {
    const members = changeSet()
    await saveDraftBatch(members.map(value => ({ draft: value })))
    await expect(saveDraft({ ...members[0], pendingOperationId: 'new-set' }, members[0].generation)).rejects.toThrow('newer draft')
    await expect(saveDraftBatch(members.map(value => ({ draft: { ...value, key: `${value.key}-another-editor` }, expectedGeneration: null })))).rejects.toThrow('newer draft')
    expect(await listDrafts('alice')).toEqual(members)
  })
  it('rolls back every staged member if a later put fails', async () => {
    const members = changeSet()
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if ((value as RecoveryDraft).entityId === 'page-b') throw new DOMException('Quota exceeded', 'QuotaExceededError')
      return put.call(this, value, key)
    })
    await expect(saveDraftBatch(members.map(value => ({ draft: value })))).rejects.toThrow('Could not save')
    expect(await listDrafts('alice')).toEqual([])
  })
  it('does not stage private content after a session changes during storage checks', async () => {
    let checks = 0
    await expect(saveDraftBatch(changeSet().map(value => ({ draft: value })), () => ++checks < 2)).rejects.toThrow('session changed')
    expect(await listDrafts('alice')).toEqual([])
  })
  it('isolates identical operation IDs between accounts and requires complete ordered membership', async () => {
    const alice = changeSet()
    const bob = changeSet('bob')
    await saveDraftBatch(alice.map(value => ({ draft: value })))
    await saveDraftBatch(bob.map(value => ({ draft: value })))
    expect(groupRecoveryDrafts([...alice, ...bob])).toHaveLength(2)
    expect(orderedAtomicDrafts([...alice].reverse())).toEqual(alice)
    expect(() => orderedAtomicDrafts([alice[0]])).toThrow('missing membership')
    expect(() => orderedAtomicDrafts(alice.map(value => ({ ...value, pendingOperationSize: undefined })))).toThrow('missing membership')
    expect(() => orderedAtomicDrafts([alice[0], bob[1]])).toThrow('missing membership')
    expect(await removeDraftBatch(alice)).toBe(true)
    expect(await listDrafts('bob')).toEqual(bob)
  })
  it('does not remove a newer generation after an older acknowledgment', async () => {
    const original = { ...draft('alice'), generation: 'old' }
    await saveDraft(original)
    await saveDraft({ ...original, generation: 'new', payload: { title: 'Newer edit' } }, 'old')
    expect(await removeDraft(original.key, 'old')).toBe(false)
    expect((await listDrafts('alice'))[0].payload.title).toBe('Newer edit')
    await expect(saveDraft(original, 'old')).rejects.toThrow('newer draft')
    expect(await removeDraft(original.key, 'new')).toBe(true)
  })
  it('isolates account and vault drafts with identical entity IDs', async () => {
    await saveDraft(draft('alice')); await saveDraft(draft('alice', 'vault-b')); await saveDraft(draft('bob'))
    expect(await listDrafts('alice')).toHaveLength(2)
    expect(await listDrafts('bob')).toHaveLength(1)
    await clearDrafts('alice')
    expect(await listDrafts('alice')).toHaveLength(0)
    expect(await listDrafts('bob')).toHaveLength(1)
  })
  it('persists the base revision and removes only the accepted draft', async () => {
    const original = draft('alice')
    await saveDraft(original)
    expect(await listDrafts('alice')).toEqual([original])
    await removeDraft(original.key)
    expect(await listDrafts('alice')).toEqual([])
  })
  it('reports unavailable browser storage without discarding in-memory work', async () => {
    await closeDraftDatabase()
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: Partial<IDBOpenDBRequest> = {}
        queueMicrotask(() => request.onerror?.call(request as IDBOpenDBRequest, new Event('error')))
        return request as IDBOpenDBRequest
      },
    })
    await expect(listDrafts('alice')).rejects.toThrow('Draft storage is unavailable')
  })
})
