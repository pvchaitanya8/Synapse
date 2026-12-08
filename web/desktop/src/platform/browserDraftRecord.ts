import type { BrowserDraftCipher, BrowserDraftEnvelope, BrowserDraftSealer } from './browserDraftCipher'
import type { RecoveryDraft } from './drafts'

export interface SealedBrowserDraft {
  key: string
  userId: string
  generation?: string
  pendingOperationId?: string
  sealed: BrowserDraftEnvelope
}

export type StoredDraft = RecoveryDraft | SealedBrowserDraft

export function isSealedBrowserDraft(row: StoredDraft): row is SealedBrowserDraft {
  return 'sealed' in row
}

function binding(row: Pick<RecoveryDraft, 'key' | 'generation' | 'pendingOperationId'>) {
  return {
    kind: 'draft' as const,
    key: row.key,
    generation: row.generation ?? null,
    pendingOperationId: row.pendingOperationId ?? null,
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface DraftValuePaths {
  undefinedPaths: string[][]
  datePaths: string[][]
  negativeZeroPaths: string[][]
}

// Existing IndexedDB drafts are structured clones. Keep values that plain JSON
// would turn into another type or omit from the original property shape.
function copyDraftValue(value: unknown, path: string[], paths: DraftValuePaths): unknown {
  if (value === undefined) {
    paths.undefinedPaths.push(path)
    return null
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    paths.datePaths.push(path)
    return value.toISOString()
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Object.is(value, -0)) paths.negativeZeroPaths.push(path)
    return value
  }
  if (Array.isArray(value)) return Array.from(value, (part, index) => {
    if (!Object.hasOwn(value, index)) throw new Error('This draft contains a sparse list. The original draft was kept.')
    return copyDraftValue(part, [...path, String(index)], paths)
  })
  if (object(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.fromEntries(Object.entries(value).map(([key, part]) => [
      key, copyDraftValue(part, [...path, key], paths),
    ]))
  }
  throw new Error('This draft contains a value that cannot be protected. The original draft was kept.')
}

function restorePaths(root: Record<string, unknown>, paths: unknown[], restore: (value: unknown) => unknown) {
  for (const path of paths) {
    if (!Array.isArray(path) || !path.length || path.some(part => typeof part !== 'string')) {
      throw new Error('The protected draft has an invalid value path.')
    }
    let value: unknown = root
    for (const part of path.slice(0, -1) as string[]) {
      if ((!object(value) && !Array.isArray(value)) || !Object.hasOwn(value, part)) {
        throw new Error('The protected draft has an invalid value path.')
      }
      value = (value as Record<string, unknown>)[part]
    }
    const last = path.at(-1) as string
    if ((!object(value) && !Array.isArray(value)) || !Object.hasOwn(value, last)) {
      throw new Error('The protected draft has an invalid value path.')
    }
    const original = (value as Record<string, unknown>)[last]
    Object.defineProperty(value, last, { value: restore(original), enumerable: true, writable: true, configurable: true })
  }
}

export function prepareBrowserDraft(draft: RecoveryDraft) {
  const paths: DraftValuePaths = { undefinedPaths: [], datePaths: [], negativeZeroPaths: [] }
  return { contents: copyDraftValue(draft, [], paths), ...paths }
}

export async function sealBrowserDraft(sealer: BrowserDraftSealer, draft: RecoveryDraft): Promise<SealedBrowserDraft> {
  const { key, userId, generation, pendingOperationId } = draft
  return { key, userId, generation, pendingOperationId, sealed: await sealer.seal(binding(draft), prepareBrowserDraft(draft)) }
}

export async function unsealBrowserDraft(cipher: BrowserDraftCipher, row: SealedBrowserDraft): Promise<RecoveryDraft> {
  const value = await cipher.unseal(binding(row), row.sealed)
  if (!object(value) || !object(value.contents) || !Array.isArray(value.undefinedPaths)) {
    throw new Error('Could not verify the protected browser draft.')
  }
  const draft = value.contents
  restorePaths(draft, value.undefinedPaths, () => undefined)
  if (Array.isArray(value.datePaths)) restorePaths(draft, value.datePaths, date => new Date(String(date)))
  if (Array.isArray(value.negativeZeroPaths)) restorePaths(draft, value.negativeZeroPaths, () => -0)
  if (draft.key !== row.key || draft.userId !== row.userId || draft.generation !== row.generation
    || draft.pendingOperationId !== row.pendingOperationId || typeof draft.title !== 'string'
    || typeof draft.vaultId !== 'string' || typeof draft.entityType !== 'string' || typeof draft.entityId !== 'string'
    || typeof draft.savedAt !== 'string' || (draft.baseRevision !== null && typeof draft.baseRevision !== 'string')
    || !object(draft.payload)) {
    throw new Error('Could not verify the protected browser draft.')
  }
  return draft as unknown as RecoveryDraft
}
