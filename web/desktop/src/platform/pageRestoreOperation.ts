import type { Block, Page, PageVersion } from '../types/workspace'
import { generateInitialRank, generateRankAfter } from '../utils/lexorank'
import { countPageWords } from '../utils/pageWordCount'

export interface PageRestorePreview {
  page: Page
  source: PageVersion
  blocks: Block[]
  next_version_number: number
  snapshot_supported: boolean
  unavailable_reason: string | null
}

export interface HistoricalRestoreBlock {
  id: string
  block_type: string
  content: string
  properties: string | null
  created_at?: string
}

export type RestoreSnapshot =
  | { supported: true; blocks: HistoricalRestoreBlock[] }
  | { supported: false; reason: string }

export interface PageRestoreMetadata {
  version: 1
  page_id: string
  page_hlc: string
  source_version_id: string
  source_hlc: string
  block_revisions: Record<string, string>
}

export interface PageRestoreWireItem {
  id: string
  entity_type: 'page_version' | 'block'
  entity_id: string
  operation: 'RESTORE_PAGE' | 'UPSERT' | 'DELETE'
  expected_hlc: string | null
  hlc_timestamp: string
  payload: Block | (PageVersion & { _page_restore: PageRestoreMetadata })
}

export interface PageRestoreRequest {
  atomic: true
  operation_id: string
  items: PageRestoreWireItem[]
}

export interface PageRestoreOperation {
  schema_version: 1
  page_id: string
  vault_id: string
  source_version_id: string
  source_snapshot: string
  request: PageRestoreRequest
}

const maxBlocks = 5000
const maxSnapshotBytes = 2 * 1024 * 1024
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const hlc = /^\d{13}:\d{6}:[^:\s]+$/
const blockFields = new Set(['id', 'page_id', 'block_type', 'content', 'content_hash', 'ordering_index',
  'properties', 'hlc_timestamp', 'is_deleted', 'created_at', 'updated_at'])

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))
}

function identity(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new Error('Saved block identities are missing or invalid. Export this version for manual recovery.')
  return value.toLowerCase()
}

/** Unknown fields and opaque bodies stay exportable; they are never guessed or structurally merged. */
export function readRestoreSnapshot(snapshot: string, pageId: string): RestoreSnapshot {
  try {
    const parentId = identity(pageId)
    if (new TextEncoder().encode(snapshot).byteLength > maxSnapshotBytes) throw new Error('This snapshot is too large to restore.')
    const rows: unknown = JSON.parse(snapshot)
    if (!Array.isArray(rows) || rows.length > maxBlocks) throw new Error('This snapshot is not a supported block list.')
    const ids = new Set<string>()
    const blocks = rows.map((row): HistoricalRestoreBlock => {
      if (!record(row)) throw new Error('Snapshot blocks must retain their saved identities.')
      if (Object.keys(row).some(key => !blockFields.has(key))) throw new Error('Unrecognized snapshot fields are read-only. Export this version for manual recovery.')
      const id = identity(row.id)
      if (row.page_id !== undefined && identity(row.page_id) !== parentId) throw new Error('A saved block belongs to another page.')
      if (ids.has(id) || row.is_deleted !== undefined && row.is_deleted !== false) throw new Error('Snapshot identities must be unique and active.')
      if (typeof row.block_type !== 'string' || !row.block_type.trim() || typeof row.content !== 'string'
        || row.properties !== undefined && row.properties !== null && typeof row.properties !== 'string') {
        throw new Error('Snapshot type, content and properties require explicit whole text fields.')
      }
      if (row.created_at !== undefined && !validDate(row.created_at)) throw new Error('The original block creation date is invalid. Export this version for manual recovery.')
      ids.add(id)
      return { id, block_type: row.block_type, content: row.content, properties: row.properties ?? null,
        ...(typeof row.created_at === 'string' ? { created_at: row.created_at } : {}) }
    })
    return { supported: true, blocks }
  } catch (error) {
    return { supported: false, reason: error instanceof Error ? error.message : 'This snapshot needs export and manual recovery.' }
  }
}

function revision(value: unknown): string {
  if (typeof value !== 'string' || value.length > 128 || !hlc.test(value)) throw new Error('The reviewed page contains an invalid revision. Refresh before restoring.')
  return value
}

function savedBlock(value: Block, pageId: string): Block {
  if (Object.keys(value).some(key => !blockFields.has(key)) || Object.keys(value).length !== blockFields.size) {
    throw new Error('Saved blocks contain missing or unknown fields. Refresh or export before restoring.')
  }
  const id = identity(value.id)
  if (identity(value.page_id) !== pageId || typeof value.block_type !== 'string' || !value.block_type.trim()
    || typeof value.content !== 'string' || typeof value.content_hash !== 'string'
    || typeof value.ordering_index !== 'string' || !value.ordering_index.trim()
    || value.properties !== null && typeof value.properties !== 'string'
    || typeof value.is_deleted !== 'boolean' || !validDate(value.created_at) || !validDate(value.updated_at)) {
    throw new Error('The reviewed saved block is incomplete or belongs to another page.')
  }
  revision(value.hlc_timestamp)
  return { ...value, id, page_id: pageId }
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

async function hash(content: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Prepare once after review, checkpoint before submission, and retry these exact bytes after uncertainty. */
export async function buildPageRestoreOperation(preview: PageRestorePreview, options: {
  nextRevision: (base: string | null) => string
  timestamp?: string
  newId?: () => string
}): Promise<PageRestoreOperation> {
  // Clone before any await so a later refresh cannot change the user's reviewed intent.
  const reviewed = structuredClone(preview)
  const pageId = identity(reviewed.page.id)
  const vaultId = identity(reviewed.page.vault_id)
  const sourceId = identity(reviewed.source.id)
  if (reviewed.page.is_deleted !== false || reviewed.source.is_deleted !== false || identity(reviewed.source.page_id) !== pageId) {
    throw new Error('The page or source version is unavailable. Restore deleted items through Trash.')
  }
  if (!reviewed.snapshot_supported) throw new Error(reviewed.unavailable_reason || 'This snapshot is read-only. Export it for manual recovery.')
  const desired = readRestoreSnapshot(reviewed.source.content_snapshot, pageId)
  if (!desired.supported) throw new Error(desired.reason)
  const pageRevision = revision(reviewed.page.hlc_timestamp)
  const sourceRevision = revision(reviewed.source.hlc_timestamp)
  if (!Number.isSafeInteger(reviewed.next_version_number) || reviewed.next_version_number < 1
    || !Number.isSafeInteger(reviewed.page.word_count) || reviewed.page.word_count < 0 || typeof reviewed.page.title !== 'string') {
    throw new Error('Page history is incomplete. Refresh before restoring.')
  }
  const saved = reviewed.blocks.map(block => savedBlock(block, pageId))
  const savedById = new Map(saved.map(block => [block.id, block]))
  const targetIds = new Set(desired.blocks.map(block => block.id))
  const active = saved.filter(block => !block.is_deleted).sort((a, b) =>
    a.ordering_index === b.ordering_index ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.ordering_index < b.ordering_index ? -1 : 1)
  if (savedById.size !== saved.length || active.length > maxBlocks
    || saved.some(block => block.is_deleted && !targetIds.has(block.id))) {
    throw new Error('The reviewed block membership is incomplete or duplicated. Refresh before restoring.')
  }
  const timestamp = options.timestamp ?? new Date().toISOString()
  if (!validDate(timestamp)) throw new Error('The restore timestamp is invalid.')
  const newId = options.newId ?? (() => crypto.randomUUID())
  const generated = new Set([pageId, sourceId, ...savedById.keys(), ...targetIds])
  const allocate = (): string => {
    const id = identity(newId())
    if (generated.has(id)) throw new Error('Restore operation identities collided. Review and prepare again.')
    generated.add(id)
    return id
  }
  const operationId = allocate()
  const backupId = allocate()
  const advance = (base: string | null): string => {
    const next = revision(options.nextRevision(base))
    if (base !== null && next <= base) throw new Error('The new revision must advance beyond the reviewed revision.')
    if (Math.abs(Number(next.slice(0, 13)) - Date.parse(timestamp)) > 300_000) {
      throw new Error('The restore revision is too far from the device clock. Check the clock before editing.')
    }
    return next
  }
  const backupRevision = advance([pageRevision, sourceRevision, ...saved.map(block => block.hlc_timestamp)].sort().at(-1) ?? null)
  const backup: PageVersion & { _page_restore: PageRestoreMetadata } = {
    id: backupId, page_id: pageId, version_number: reviewed.next_version_number, title: reviewed.page.title,
    content_snapshot: JSON.stringify(active), word_count: countPageWords(active), created_by: 'auto',
    hlc_timestamp: backupRevision, is_deleted: false, created_at: timestamp, updated_at: timestamp,
    _page_restore: { version: 1, page_id: pageId, page_hlc: pageRevision, source_version_id: sourceId,
      source_hlc: sourceRevision, block_revisions: Object.fromEntries(active.map(block => [block.id, block.hlc_timestamp])) },
  }
  if (new TextEncoder().encode(backup.content_snapshot).byteLength > maxSnapshotBytes) throw new Error('The current page is too large to back up safely.')
  const items: PageRestoreWireItem[] = [{ id: allocate(), entity_type: 'page_version', entity_id: backupId,
    operation: 'RESTORE_PAGE', expected_hlc: null, hlc_timestamp: backupRevision, payload: backup }]
  const contentHashes: string[] = []
  // Bound crypto work without serializing every digest or changing member order.
  for (let offset = 0; offset < desired.blocks.length; offset += 8) {
    contentHashes.push(...await Promise.all(desired.blocks.slice(offset, offset + 8).map(target => hash(target.content))))
  }
  let rank: string | null = null
  for (const [index, target] of desired.blocks.entries()) {
    const current = savedById.get(target.id)
    rank = rank === null ? generateInitialRank() : generateRankAfter(rank)
    const incoming = advance(current?.hlc_timestamp ?? null)
    const payload: Block = { id: target.id, page_id: pageId, block_type: target.block_type, content: target.content,
      properties: target.properties, content_hash: contentHashes[index], ordering_index: rank,
      hlc_timestamp: incoming, is_deleted: false, created_at: current?.created_at ?? target.created_at ?? timestamp,
      updated_at: timestamp }
    items.push({ id: allocate(), entity_type: 'block', entity_id: target.id, operation: 'UPSERT',
      expected_hlc: current?.hlc_timestamp ?? null, hlc_timestamp: incoming, payload })
  }
  for (const removed of active.filter(block => !targetIds.has(block.id))) {
    const incoming = advance(removed.hlc_timestamp)
    items.push({ id: allocate(), entity_type: 'block', entity_id: removed.id, operation: 'DELETE',
      expected_hlc: removed.hlc_timestamp, hlc_timestamp: incoming,
      payload: { ...removed, is_deleted: true, updated_at: timestamp, hlc_timestamp: incoming } })
  }
  return freeze({ schema_version: 1, page_id: pageId, vault_id: vaultId, source_version_id: sourceId, source_snapshot: reviewed.source.content_snapshot,
    request: { atomic: true, operation_id: operationId, items } })
}
