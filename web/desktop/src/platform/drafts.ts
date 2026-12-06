import { pendingBrowserLogout } from './browserLogoutIntent'
import { equalRecoveryValue } from './recoveryMerge'
import { isSealedBrowserDraft, prepareBrowserDraft, sealBrowserDraft, unsealBrowserDraft, type StoredDraft } from './browserDraftRecord'
import { openBrowserDraftKey, requireBrowserDraftKey, retireBrowserDraftKeyForAccount, revalidateBrowserDraftKey,
  type BrowserDraftWritePermit } from './browserDraftKeyring'
import type { BrowserDraftCipher, BrowserDraftEnvelope } from './browserDraftCipher'

export interface RecoveryDraft {
  sourceCheckpoint?: { key: string; generation: string }
  linkRevisions?: { quest_hlc: string; target_hlc: string }
  workflow?: 'calendar_recurrence_edit' | 'calendar_series_restore' | 'time_block_form' | 'time_block_review'
    | 'habit_session_form' | 'habit_session_operation' | 'habit_form' | 'focus_session' | 'focus_effort'
    | 'quest_undo' | 'quest_collection_restore_form' | 'quest_collection_restore_operation'
    | 'synix_agent' | 'synix_prompt' | 'synix_review' | 'synix_connected_form' | 'synix_connected_turn'
    | 'synix_quest_decision' | 'synix_schedule_decision' | 'smart_memo_operation' | 'capture_form' | 'quest_completion' | 'quest_capture'
    | 'collection_form' | 'quest_step_form' | 'quest_link_form' | 'page_version_form' | 'page_restore'
    | 'databank_operation' | 'databank_schema_form' | 'page_quest_form' | 'page_quest_operation' | 'graph_checkpoint' | 'graph_view_save'
    | 'page_template_insert' | 'capture_archive' | 'capture_tag' | 'vault_tag'
  schemaVersion?: 2
  generation?: string
  baseline?: Record<string, unknown> | null
  baselineReminders?: Record<string, unknown>[]
  operationId?: string
  pendingOperationId?: string
  pendingOperationSize?: number
  pendingOperationIndex?: number
  editorId?: string
  retainedFields?: Record<string, unknown>
  recovery?: boolean
  restore?: boolean
  authoredBlankPage?: boolean
  captureTriage?: boolean
  key: string
  userId: string
  vaultId: string
  entityType: string
  entityId: string
  title: string
  payload: Record<string, unknown>
  baseRevision: string | null
  savedAt: string
}

const DB_NAME = 'synapse-recovery'
const STORE = 'drafts'
const CUSTODY = 'browser-custody'
const CHANNEL = 'synapse-recovery-changes'
let databasePromise: Promise<IDBDatabase> | null = null
let browserProtectionRequired = false

/** Called once at browser entry before any workspace can mount. */
export function requireProtectedBrowserDrafts(): void {
  browserProtectionRequired = true
}

function announceChange(userId: string): void {
  window.dispatchEvent(new CustomEvent('synapse-drafts-changed', { detail: { userId } }))
  if (typeof BroadcastChannel === 'undefined') return
  try {
    const channel = new BroadcastChannel(CHANNEL)
    try { channel.postMessage({ type: 'changed', userId }) } finally { channel.close() }
  } catch { /* A notification failure must not undo an acknowledged storage commit. */ }
}

export function watchDraftChanges(userId: string, onChange: () => void): () => void {
  const local = (event: Event) => {
    const detail: unknown = (event as CustomEvent<unknown>).detail
    if (!detail || (typeof detail === 'object' && 'userId' in detail && detail.userId === userId)) onChange()
  }
  const visible = () => { if (!document.hidden) onChange() }
  window.addEventListener('synapse-drafts-changed', local)
  document.addEventListener('visibilitychange', visible)
  let channel: BroadcastChannel | null = null
  try { if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel(CHANNEL) }
  catch { /* Visibility revalidation remains available when cross-tab messaging is blocked. */ }
  if (channel) channel.onmessage = event => {
    const value: unknown = event.data
    if (value && typeof value === 'object' && 'type' in value && value.type === 'changed'
      && 'userId' in value && value.userId === userId) onChange()
  }
  return () => {
    window.removeEventListener('synapse-drafts-changed', local)
    document.removeEventListener('visibilitychange', visible)
    channel?.close()
  }
}

function open(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2)
    let abandoned = false
    request.onupgradeneeded = event => {
      if (abandoned) { request.transaction?.abort(); return }
      if (event.oldVersion === 0) {
        const store = request.result.createObjectStore(STORE, { keyPath: 'key' })
        store.createIndex('userId', 'userId')
      }
      request.result.createObjectStore(CUSTODY)
    }
    request.onsuccess = () => {
      const database = request.result
      if (abandoned) { database.close(); return }
      database.onversionchange = () => {
        database.close()
        databasePromise = null
      }
      resolve(database)
    }
    request.onerror = () => {
      databasePromise = null
      reject(new Error('Draft storage is unavailable. Keep this tab open until your changes are saved.'))
    }
    request.onblocked = () => {
      abandoned = true
      databasePromise = null
      reject(new Error('Close older Synapse tabs to enable draft recovery.'))
    }
  })
  return databasePromise
}

interface CustodySnapshot {
  rows: StoredDraft[]
  witness?: BrowserDraftEnvelope
}

async function custodySnapshot(db: IDBDatabase, userId: string): Promise<CustodySnapshot> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, CUSTODY], 'readonly')
    const rows = tx.objectStore(STORE).index('userId').getAll(userId)
    const witness = tx.objectStore(CUSTODY).get(userId)
    tx.oncomplete = () => resolve({ rows: rows.result as StoredDraft[], witness: witness.result as BrowserDraftEnvelope | undefined })
    tx.onabort = () => reject(new Error('Could not inspect stored browser drafts.'))
  })
}

export async function browserDraftStorageStatus(userId: string): Promise<'enroll' | 'unlock'> {
  const { rows, witness } = await custodySnapshot(await open(), userId)
  if (witness) return 'unlock'
  if (rows.some(isSealedBrowserDraft)) throw new Error('Browser draft enrollment data is missing. Existing drafts were kept.')
  return 'enroll'
}

/** Prepare ciphertext first, then replace the exact legacy snapshot and enroll in one transaction. */
export async function openBrowserDraftStorage(
  userId: string, code: string, action: 'enroll' | 'unlock', assertSession: () => void, verifySession?: () => Promise<void>,
): Promise<void> {
  const db = await open()
  assertSession()
  return openBrowserDraftKey(userId, code, assertSession, async (cipher, assertCurrent) => {
    const { rows, witness } = await custodySnapshot(db, userId)
    assertCurrent()
    if (action === 'unlock') {
      if (!witness || rows.some(row => !isSealedBrowserDraft(row))) {
        throw new Error('Browser draft protection is incomplete. Existing drafts were kept.')
      }
      const confirmed = await cipher.unseal({ kind: 'enrollment' }, witness)
      if (!equalRecoveryValue(confirmed, { enrolled: true })) throw new Error('Could not verify browser draft protection.')
      return witness
    }
    if (witness) throw new Error('Another tab already enrolled browser drafts. Use the existing key.')
    const originals = rows.map(row => {
      if (isSealedBrowserDraft(row) || row.userId !== userId) throw new Error('Existing browser drafts could not be migrated.')
      return row
    })
    const snapshot = originals.map(prepareBrowserDraft)
    const replacement = await Promise.all(originals.map(row => sealBrowserDraft(cipher, row)))
    const proof = await cipher.seal({ kind: 'enrollment' }, { enrolled: true })
    assertCurrent()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, CUSTODY], 'readwrite')
      const store = tx.objectStore(STORE)
      const enrollments = tx.objectStore(CUSTODY)
      const current = store.index('userId').getAll(userId)
      const alreadyEnrolled = enrollments.get(userId)
      let remaining = 2
      const publish = () => {
        if (--remaining) return
        try {
          assertCurrent()
          const latest = current.result as StoredDraft[]
          if (alreadyEnrolled.result !== undefined || latest.some(isSealedBrowserDraft)
            || !equalRecoveryValue((latest as RecoveryDraft[]).map(prepareBrowserDraft), snapshot)) {
            tx.abort()
            return
          }
          for (const row of replacement) store.put(row)
          enrollments.add(proof, userId)
        } catch { tx.abort() }
      }
      current.onsuccess = publish
      alreadyEnrolled.onsuccess = publish
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(new Error('Browser draft storage changed before enrollment completed. Existing drafts were kept.'))
    })
    return proof
  }, verifySession)
}

export async function closeDraftDatabase(): Promise<void> {
  const pending = databasePromise
  databasePromise = null
  if (!pending) return
  const database = await pending.catch(() => null)
  database?.close()
}

async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const request = operation(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = tx.onabort = () => reject(new Error('Could not save the recovery draft. Keep this tab open.'))
  })
}

interface StorageScope {
  userId: string
  witness?: BrowserDraftEnvelope
  cipher?: BrowserDraftCipher
  writer?: BrowserDraftWritePermit
}

async function storageScope(db: IDBDatabase, userId: string, writer?: BrowserDraftWritePermit): Promise<StorageScope> {
  const witness = await new Promise<BrowserDraftEnvelope | undefined>((resolve, reject) => {
    const tx = db.transaction(CUSTODY, 'readonly')
    const request = tx.objectStore(CUSTODY).get(userId)
    tx.oncomplete = () => resolve(request.result as BrowserDraftEnvelope | undefined)
    tx.onabort = () => reject(new Error('Could not check browser draft protection.'))
  })
  if (!witness && (browserProtectionRequired || writer)) throw new Error('Set up browser draft protection before opening recovery.')
  if (!witness) return { userId }
  try {
    return { userId, witness, cipher: requireBrowserDraftKey(userId, witness),
      writer: writer?.isCurrent(userId, witness) ? writer : undefined }
  } catch (error) {
    if (!writer?.isCurrent(userId, witness)) throw error
    return { userId, witness, writer }
  }
}

function sameEnvelope(left?: BrowserDraftEnvelope, right?: BrowserDraftEnvelope): boolean {
  if (!left || !right) return left === right
  return left.format === right.format && equalRecoveryValue(left.iv, right.iv)
    && equalRecoveryValue(new Uint8Array(left.ciphertext), new Uint8Array(right.ciphertext))
}

function scopeCurrent(scope: StorageScope, witness: BrowserDraftEnvelope | undefined): boolean {
  if (!sameEnvelope(scope.witness, witness) || pendingBrowserLogout()) return false
  if (!witness) return !browserProtectionRequired
  if (scope.writer?.isCurrent(scope.userId, witness)) return true
  try { return requireBrowserDraftKey(scope.userId, witness) === scope.cipher } catch { return false }
}

async function decodeDraft(row: StoredDraft, scope: StorageScope): Promise<RecoveryDraft> {
  if (row.userId !== scope.userId) throw new Error('This draft belongs to a different account.')
  if (isSealedBrowserDraft(row)) {
    if (!scope.cipher) throw new Error('Browser draft protection is incomplete. Existing drafts were kept.')
    return unsealBrowserDraft(scope.cipher, row)
  }
  if (scope.cipher || browserProtectionRequired) throw new Error('This draft needs browser draft protection. Existing drafts were kept.')
  return row
}

function sameStoredDraft(left: StoredDraft | undefined, right: StoredDraft | undefined): boolean {
  if (left && right && isSealedBrowserDraft(left) && isSealedBrowserDraft(right)) {
    return left.key === right.key && left.userId === right.userId && left.generation === right.generation
      && left.pendingOperationId === right.pendingOperationId && sameEnvelope(left.sealed, right.sealed)
  }
  if ((left && isSealedBrowserDraft(left)) || (right && isSealedBrowserDraft(right))) return false
  return equalRecoveryValue(left, right)
}

export function draftKey(userId: string, vaultId: string, entityType: string, entityId: string, editorId?: string, operationId?: string) {
  const parts = [userId, vaultId, entityType, entityId]
  if (editorId) parts.push(editorId)
  if (operationId) parts.push(operationId)
  return JSON.stringify(parts)
}

export async function saveDraft(
  draft: RecoveryDraft, expectedGeneration?: string | null, isCurrent?: () => boolean, writer?: BrowserDraftWritePermit,
): Promise<void> {
  return saveDraftBatch([{ draft, expectedGeneration }], isCurrent, writer)
}

/** Move approved raw input to a retry record without an intermediate loss/duplicate window. */
export async function handoffDraft(source: RecoveryDraft, destination: RecoveryDraft, isCurrent: () => boolean, expectedDestination: string | null = null): Promise<void> {
  if (!source.generation || !destination.generation || source.key === destination.key
    || source.userId !== destination.userId || source.vaultId !== destination.vaultId
    || source.pendingOperationId || destination.pendingOperationId) throw new Error('This draft handoff cannot be verified.')
  const db = await open()
  const scope = await storageScope(db, source.userId)
  const mayWrite = () => !pendingBrowserLogout() && isCurrent()
  const isPrompt = source.workflow === 'synix_prompt'
  const staleMessage = isPrompt ? 'The prompt or request changed. Review Recovery drafts before sending.'
    : 'The input or request changed. Review Recovery drafts before saving.'
  if (!mayWrite()) throw new Error('The workspace session changed.')
  const originalRow = await transaction<StoredDraft | undefined>('readonly', store => store.get(source.key))
  const targetRow = await transaction<StoredDraft | undefined>('readonly', store => store.get(destination.key))
  const originalDraft = originalRow ? await decodeDraft(originalRow, scope) : undefined
  const targetDraft = targetRow ? await decodeDraft(targetRow, scope) : undefined
  if (!originalDraft || !equalRecoveryValue(originalDraft, source)
    || (targetDraft?.generation ?? null) !== expectedDestination
    || (expectedDestination !== null && !equalRecoveryValue(targetDraft, destination))) {
    throw new Error(staleMessage)
  }
  const replacement = scope.cipher ? await sealBrowserDraft(scope.cipher, destination) : destination
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, CUSTODY], 'readwrite')
    const store = tx.objectStore(STORE)
    const original = store.get(source.key), target = store.get(destination.key)
    const witness = tx.objectStore(CUSTODY).get(source.userId)
    let remaining = 3, stale = false, retired = false
    const ready = () => {
      if (--remaining) return
      if (!mayWrite() || !scopeCurrent(scope, witness.result)) { retired = true; tx.abort(); return }
      if (!sameStoredDraft(original.result, originalRow) || !sameStoredDraft(target.result, targetRow)) {
        stale = true; tx.abort(); return
      }
      try { store.put(replacement); store.delete(source.key) } catch { tx.abort() }
    }
    original.onsuccess = ready; target.onsuccess = ready; witness.onsuccess = ready
    tx.oncomplete = () => resolve()
    const failureMessage = isPrompt ? 'Could not keep the AI request. Your prompt remains on this device.'
      : 'Could not keep the save request. Your input remains on this device.'
    tx.onerror = tx.onabort = () => reject(new Error(retired ? 'The workspace session changed.' : stale ? staleMessage : failureMessage))
  })
  announceChange(source.userId)
}

export async function saveDraftBatch(
  updates: Array<{ draft: RecoveryDraft; expectedGeneration?: string | null }>,
  isCurrent: () => boolean = () => true,
  writer?: BrowserDraftWritePermit,
): Promise<void> {
  if (!updates.length) return
  if (new Set(updates.map(({ draft }) => draft.key)).size !== updates.length
    || updates.some(({ draft }) => draft.userId !== updates[0].draft.userId)) {
    throw new Error('A change set must contain distinct drafts owned by one account.')
  }
  const db = await open()
  const mayWrite = () => !pendingBrowserLogout() && isCurrent()
  if (!mayWrite()) throw new Error('The workspace session changed.')
  const scope = await storageScope(db, updates[0].draft.userId, writer)
  const sealer = scope.witness ? scope.writer?.sealer ?? scope.cipher : undefined
  const replacements = sealer ? await Promise.all(updates.map(({ draft }) => sealBrowserDraft(sealer, draft)))
    : updates.map(({ draft }) => draft)
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, CUSTODY], 'readwrite')
    const store = tx.objectStore(STORE)
    let stale = false
    let remaining = updates.length + 2
    let sessionChanged = false
    let pending: StoredDraft[] = []
    const witness = tx.objectStore(CUSTODY).get(scope.userId)
    const keys = new Set(updates.map(update => update.draft.key))
    const operationIds = new Set(updates.flatMap(update => update.draft.pendingOperationId ? [update.draft.pendingOperationId] : []))
    const stageWhenReady = () => {
      if (--remaining !== 0) return
      if (!mayWrite() || !scopeCurrent(scope, witness.result)) { sessionChanged = true; tx.abort(); return }
      if (pending.some(row => isSealedBrowserDraft(row) !== Boolean(sealer))) {
        stale = true; tx.abort(); return
      }
      if (pending.some(draft => draft.pendingOperationId && operationIds.has(draft.pendingOperationId) && !keys.has(draft.key))) {
        stale = true; tx.abort(); return
      }
      try { for (const replacement of replacements) store.put(replacement) }
      catch { tx.abort() }
    }
    const membership = store.index('userId').getAll(updates[0].draft.userId)
    witness.onsuccess = stageWhenReady
    membership.onsuccess = () => {
      if (stale || sessionChanged) return
      pending = membership.result as StoredDraft[]
      stageWhenReady()
    }
    for (const { draft, expectedGeneration } of updates) {
      const request = store.get(draft.key)
      request.onsuccess = () => {
        if (stale || sessionChanged) return
        const current = request.result as StoredDraft | undefined
        if (current?.pendingOperationId) operationIds.add(current.pendingOperationId)
        if (!mayWrite()) {
          sessionChanged = true
          tx.abort()
        } else if ((current && current.userId !== scope.userId)
          || (expectedGeneration !== undefined && (current?.generation ?? null) !== expectedGeneration)) {
          stale = true
          tx.abort()
        } else stageWhenReady()
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(new Error(sessionChanged ? 'The workspace session changed.' : stale ? 'A newer draft exists. Reopen it before saving.' : 'Could not save the recovery draft. Keep this tab open.'))
  })
  announceChange(updates[0].draft.userId)
}

export async function removeDraftBatch(drafts: RecoveryDraft[]): Promise<boolean> {
  if (!drafts.length) return true
  if (new Set(drafts.map(draft => draft.key)).size !== drafts.length
    || drafts.some(draft => draft.userId !== drafts[0].userId)) {
    throw new Error('A change set must contain distinct drafts owned by one account.')
  }
  const db = await open()
  const scope = await storageScope(db, drafts[0].userId)
  const removed = await new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction([STORE, CUSTODY], 'readwrite')
    const store = tx.objectStore(STORE)
    const witness = tx.objectStore(CUSTODY).get(scope.userId)
    let remaining = drafts.length + 2
    let matched = true
    const removeWhenReady = () => {
      if (--remaining) return
      if (!scopeCurrent(scope, witness.result)) { tx.abort(); return }
      if (matched) for (const draft of drafts) store.delete(draft.key)
    }
    witness.onsuccess = removeWhenReady
    const membership = store.index('userId').getAll(drafts[0].userId)
    membership.onsuccess = () => {
      const keys = new Set(drafts.map(draft => draft.key))
      const operationIds = new Set(drafts.flatMap(draft => draft.pendingOperationId ? [draft.pendingOperationId] : []))
      if ((membership.result as StoredDraft[]).some(draft => draft.pendingOperationId
        && operationIds.has(draft.pendingOperationId) && !keys.has(draft.key))) matched = false
      removeWhenReady()
    }
    for (const draft of drafts) {
      const request = store.get(draft.key)
      request.onsuccess = () => {
        const current = request.result as StoredDraft | undefined
        if (!current || current.userId !== scope.userId || isSealedBrowserDraft(current) !== Boolean(scope.cipher)
          || (current.generation ?? null) !== (draft.generation ?? null)) matched = false
        removeWhenReady()
      }
    }
    tx.oncomplete = () => resolve(matched)
    tx.onerror = tx.onabort = () => reject(new Error('Could not remove the recovery change set.'))
  })
  if (removed) announceChange(drafts[0].userId)
  return removed
}

export async function removeDraft(key: string, expectedGeneration?: string | null): Promise<boolean> {
  const db = await open()
  const row = await transaction<StoredDraft | undefined>('readonly', store => store.get(key))
  if (!row) return false
  const scope = await storageScope(db, row.userId)
  const removed = await new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction([STORE, CUSTODY], 'readwrite')
    const store = tx.objectStore(STORE)
    const request = store.get(key)
    const witness = tx.objectStore(CUSTODY).get(scope.userId)
    let matched = false
    let remaining = 2
    const removeWhenReady = () => {
      if (--remaining) return
      if (!scopeCurrent(scope, witness.result)) { tx.abort(); return }
      const current = request.result as StoredDraft | undefined
      if (current && sameStoredDraft(current, row) && isSealedBrowserDraft(current) === Boolean(scope.cipher)
        && !current.pendingOperationId && (expectedGeneration === undefined || (current.generation ?? null) === expectedGeneration)) {
        store.delete(key)
        matched = true
      }
    }
    request.onsuccess = removeWhenReady
    witness.onsuccess = removeWhenReady
    tx.oncomplete = () => resolve(matched)
    tx.onerror = tx.onabort = () => reject(new Error('Could not remove the recovery draft.'))
  })
  if (removed) announceChange(scope.userId)
  return removed
}

/** A confirmed request may retire only its exact, same-scope raw input generation. */
export async function removeAcknowledgedDraft(draft: RecoveryDraft): Promise<boolean> {
  const reference = draft.sourceCheckpoint
  if (draft.operationId && !draft.pendingOperationId && draft.generation
    && reference && typeof reference.key === 'string' && reference.key !== draft.key
    && typeof reference.generation === 'string' && reference.generation) {
    const source = await readDraft(reference.key)
    if (source?.generation === reference.generation && source.userId === draft.userId
      && source.vaultId === draft.vaultId && source.entityType === draft.entityType && source.entityId === draft.entityId
      && !source.workflow && !source.operationId && !source.pendingOperationId) {
      if (await removeDraftBatch([draft, source])) return true
    }
  }
  return removeDraft(draft.key, draft.generation ?? null)
}

export async function readDraft(key: string): Promise<RecoveryDraft | undefined> {
  const row = await transaction<StoredDraft | undefined>('readonly', store => store.get(key))
  if (!row) return undefined
  const scope = await storageScope(await open(), row.userId)
  if (scope.cipher) await revalidateBrowserDraftKey(row.userId, scope.cipher)
  return decodeDraft(row, scope)
}

export async function listDrafts(userId: string): Promise<RecoveryDraft[]> {
  const scope = await storageScope(await open(), userId)
  if (scope.cipher) await revalidateBrowserDraftKey(userId, scope.cipher)
  const rows = await transaction<StoredDraft[]>('readonly', store => store.index('userId').getAll(userId))
  return Promise.all(rows.map(row => decodeDraft(row, scope)))
}

export async function clearDrafts(userId: string): Promise<void> {
  retireBrowserDraftKeyForAccount(userId)
  const db = await open()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, CUSTODY], 'readwrite')
    const cursor = tx.objectStore(STORE).index('userId').openCursor(IDBKeyRange.only(userId))
    tx.objectStore(CUSTODY).delete(userId)
    cursor.onsuccess = () => { const entry = cursor.result; if (entry) { entry.delete(); entry.continue() } }
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(new Error('Could not clear recovery drafts.'))
  })
  announceChange(userId)
}
