import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateBrowserDraftCode } from './browserDraftCipher'
import { requireBrowserDraftKey, retireBrowserDraftKey } from './browserDraftKeyring'
import { isSealedBrowserDraft, unsealBrowserDraft, type StoredDraft } from './browserDraftRecord'
import { browserDraftStorageStatus, clearDrafts, closeDraftDatabase, listDrafts, openBrowserDraftStorage,
  readDraft, saveDraft, type RecoveryDraft } from './drafts'
import { browserDraftAuthority, browserDraftLease, browserFetch, clearBrowserSession, loadBrowserSession } from './browserSession'

const ready = () => undefined

function draft(userId: string, title: string): RecoveryDraft {
  return {
    key: userId + ':record', userId, title, vaultId: 'vault', entityId: 'record', entityType: 'page',
    generation: 'one', pendingOperationId: 'operation', savedAt: '2026-11-24T00:00:00Z',
    baseRevision: null, payload: { note: 'Synthetic private body', list: [undefined, 'kept'], optional: undefined },
  }
}

function stored(userId: string): Promise<StoredDraft | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('synapse-recovery')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const transaction = db.transaction('drafts', 'readonly')
      const get = transaction.objectStore('drafts').get(userId + ':record')
      transaction.oncomplete = () => { db.close(); resolve(get.result as StoredDraft | undefined) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    }
  })
}

beforeEach(() => { vi.stubGlobal('crypto', webcrypto) })
afterEach(async () => {
  clearBrowserSession()
  vi.useRealTimers()
  retireBrowserDraftKey()
  await clearDrafts('legacy-account')
  await clearDrafts('different-account')
  await closeDraftDatabase()
  vi.unstubAllGlobals()
})

describe('browser draft enrollment storage', () => {
  it('finishes a ciphertext checkpoint after expiry without opening recovery or sending any API mutation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const pending = draft('legacy-account', 'Last local edit')
    const identity = { user: { id: pending.userId, name: 'Synthetic', email: 'fixture@example.test' },
      csrf_token: 'synthetic', protection: 'ready', protection_epoch: 1, expires_at: new Date(Date.now() + 600_000).toISOString() }
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', fetcher)
    await loadBrowserSession()
    const authority = browserDraftAuthority(pending.userId)
    const code = generateBrowserDraftCode()
    await openBrowserDraftStorage(pending.userId, code, 'enroll', authority.assertCurrent)
    const lease = browserDraftLease()
    if (!lease?.writer) throw new Error('The synthetic tab did not obtain a write permit.')
    await browserFetch('/api/v1/vaults')
    expect(lease.isExpired()).toBe(true)
    expect(() => requireBrowserDraftKey(pending.userId)).toThrow('Unlock browser drafts')
    await saveDraft(pending, null, lease.isCurrent, lease.writer)
    expect(await stored(pending.userId)).not.toHaveProperty('title')
    await expect(readDraft(pending.key)).rejects.toThrow('Unlock browser drafts')
    vi.setSystemTime(Date.now() + 10_001)
    await expect(saveDraft({ ...pending, generation: 'later' }, pending.generation, lease.isCurrent, lease.writer))
      .rejects.toThrow('Unlock browser drafts')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('atomically replaces one account’s legacy drafts with ciphertext and can reopen after losing the tab key', async () => {
    const owner = draft('legacy-account', 'Synthetic specimen')
    owner.payload.lastUpdate = new Date('2026-11-24T00:00:00Z')
    owner.payload.reading = -0
    const other = draft('different-account', 'Other synthetic specimen')
    await saveDraft(owner)
    await saveDraft(other)
    const code = generateBrowserDraftCode()
    await expect(browserDraftStorageStatus(owner.userId)).resolves.toBe('enroll')
    await openBrowserDraftStorage(owner.userId, code, 'enroll', ready)
    retireBrowserDraftKey()

    const row = await stored(owner.userId)
    expect(row).toBeDefined()
    expect(row).not.toHaveProperty('title')
    expect(row).not.toHaveProperty('payload')
    expect(await stored(other.userId)).toEqual(other)
    expect(() => requireBrowserDraftKey(owner.userId)).toThrow('Unlock browser drafts')
    if (!row || !isSealedBrowserDraft(row)) throw new Error('Expected a stored encrypted draft.')
    await expect(openBrowserDraftStorage(owner.userId, generateBrowserDraftCode(), 'unlock', ready)).rejects.toThrow()
    await expect(browserDraftStorageStatus(owner.userId)).resolves.toBe('unlock')
    await openBrowserDraftStorage(owner.userId, code, 'unlock', ready)
    await expect(unsealBrowserDraft(requireBrowserDraftKey(owner.userId), row)).resolves.toStrictEqual(owner)
    const edited = { ...owner, generation: 'two', title: 'Updated observation' }
    await saveDraft(edited, owner.generation)
    await expect(readDraft(owner.key)).resolves.toStrictEqual(edited)
    await expect(saveDraft(owner, owner.generation)).rejects.toThrow('newer draft')
    expect(await stored(owner.userId)).not.toHaveProperty('title')
    retireBrowserDraftKey()
    await expect(listDrafts(owner.userId)).rejects.toThrow('Unlock browser drafts')
    await clearDrafts(owner.userId)
    await expect(stored(owner.userId)).resolves.toBeUndefined()
    await expect(browserDraftStorageStatus(owner.userId)).resolves.toBe('enroll')
  })

  it('keeps legacy pending work when one record cannot be migrated', async () => {
    const owner = draft('legacy-account', 'Pending measurement')
    owner.payload.rawIndex = new Map([['unexpected-legacy-value', 'kept']])
    await saveDraft(owner)
    await expect(openBrowserDraftStorage(owner.userId, generateBrowserDraftCode(), 'enroll', ready))
      .rejects.toThrow('original draft was kept')
    expect(await stored(owner.userId)).toEqual(owner)
    await expect(browserDraftStorageStatus(owner.userId)).resolves.toBe('enroll')
    expect(() => requireBrowserDraftKey(owner.userId)).toThrow('Unlock browser drafts')
  })
})
