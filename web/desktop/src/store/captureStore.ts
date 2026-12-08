import { invoke } from '../platform/invoke'
import { isDesktop } from '../platform/runtime'
import { create } from 'zustand'
import type { Block, CaptureItem, Page, Quest } from '../types/workspace'
import { useAuthStore } from './authStore'
import { useNotificationStore } from './notificationStore'
import { useQuestStore } from './questStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { playUiTone } from '../utils/soundEngine'
import { workspaceSessionGuard } from './workspaceMutation'
import { ScopedEntityReads } from './scopedEntityReads'
import { syncInstant } from '../utils/syncTimestamp'
import { buildNativeCaptureTriage, checkpointNativeCaptureTriage, pendingNativeCaptureTriage,
  readNativeCaptureTriageProjection, submitNativeCaptureTriage } from '../platform/nativeCaptureTriage'
import { discardNativeCaptureTriagePreparation } from '../platform/nativeCaptureTriage'
import type { NativeCaptureTriageOperation, NativeCaptureTriageProjection } from '../platform/nativeCaptureTriage'
import { currentNativeCapturesForRecovery } from '../platform/nativeCaptureRestore'

const captureReads = new ScopedEntityReads()
const acknowledgedRevisions = new Map<string, string>()
const nativeFilingAttempts = new Map<string, { signature: string; operation: NativeCaptureTriageOperation | null;
  guard: () => void; running: Promise<CaptureItem> | null }>()

type CaptureSource = 'manual' | 'hotkey' | 'notification'
type TriageTarget = 'page' | 'quest'
type CaptureKind = NonNullable<CaptureItem['kind']>

type CreateCaptureOptions = {
  id?: string
  createdAt?: string
  categoryId?: string | null
  kind?: Extract<CaptureKind, 'text' | 'checklist'>
  color?: string
  isPinned?: boolean
  reminderAt?: string | null
  isDeleted?: boolean
  audioUrl?: string | null
  audioTranscription?: string | null
}

type CaptureState = {
  captures: CaptureItem[]
  isOverlayOpen: boolean
  overlayOrigin: { userId: string | null; returnFocus: HTMLElement | null } | null
  inboxCount: () => number
  loadCaptures: () => Promise<void>
  createCapture: (
    title: string,
    body: string,
    source: CaptureSource,
    vaultId?: string | null,
    options?: CreateCaptureOptions,
  ) => Promise<CaptureItem>
  updateCapture: (capture: CaptureItem, baseline?: CaptureItem) => Promise<CaptureItem>
  deleteCapture: (id: string, hlc: string) => Promise<void>
  triageCapture: (
    captureId: string,
    targetType: TriageTarget,
    vaultId: string,
    folderId?: string | null,
    collectionId?: string | null,
    baseline?: CaptureItem,
  ) => Promise<CaptureItem>
  resumeNativeFiling: (vaultId: string, operationId: string) => Promise<CaptureItem>
  discardNativeFiling: (vaultId: string, operationId: string, requestHash: string) => Promise<void>
  setOverlayOpen: (isOpen: boolean, returnFocus?: HTMLElement | null) => void
  viewMode: 'grid' | 'list'
  searchQuery: string
  setViewMode: (mode: 'grid' | 'list') => void
  setSearchQuery: (q: string) => void
  pinCapture: (id: string, pinned: boolean) => Promise<void>
  setColor: (id: string, color: string) => Promise<void>
  setReminder: (id: string, reminderAt: string | null) => Promise<void>
  archiveCapture: (id: string, baseline?: CaptureItem) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function refreshNotificationsInBackground(): void {
  void useNotificationStore.getState().fetchNotifications().catch(() => undefined)
}

function normalizeReminderAt(value: string | null | undefined): string | null {
  if (!value) return null

  try {
    return syncInstant(value).toString()
  } catch {
    throw new Error('Reminder date must be a valid date/time')
  }
}

function inferCaptureKind(capture: CaptureItem): CaptureKind {
  if (capture.kind) return capture.kind

  const lines = capture.body.split('\n').filter((line) => line.trim() !== '')
  if (lines.length > 0 && lines.every((line) => /^- \[(x| )\] .+/.test(line))) {
    return 'checklist'
  }

  return 'text'
}

function normalizeCapture(capture: CaptureItem): CaptureItem {
  return {
    ...capture,
    kind: inferCaptureKind(capture),
    color: capture.color ?? 'default',
    is_pinned: capture.is_pinned ?? false,
    reminder_at: capture.reminder_at ?? null,
    audio_url: capture.audio_url ?? null,
    audio_transcription: capture.audio_transcription ?? null,
  }
}

/** Restore recovery refreshes only this authorized vault, never an operation's old snapshot. */
export async function refreshNativeCaptureVault(vaultId: string): Promise<void> {
  const userId = useAuthStore.getState().user?.id, guard = workspaceSessionGuard()
  if (!userId || useWorkspaceStore.getState().activeVaultId !== vaultId) throw new Error('Select the original vault before refreshing Capture.')
  const current = captureReads.begin('captures', () => useCaptureStore.getState().captures)
  const rows = await currentNativeCapturesForRecovery(vaultId)
  guard()
  if (!current() || useWorkspaceStore.getState().activeVaultId !== vaultId) throw new Error('Capture changed during refresh. Review its current vault again.')
  if (rows.some(row => row.user_id !== userId || row.vault_id !== vaultId || row.is_deleted || !/^\d{13}:\d{6}:[^:\s]+$/.test(row.hlc_timestamp))) {
    throw new Error('The current Capture list could not be verified in this vault.')
  }
  useCaptureStore.setState(state => ({ captures: [...state.captures.filter(row => row.user_id === userId && row.vault_id !== vaultId), ...rows.map(normalizeCapture)] }))
}

function acknowledgedCapture(submitted: CaptureItem, acknowledgment: CaptureItem | undefined): CaptureItem {
  const saved = acknowledgment ?? (isDesktop() ? submitted : undefined)
  if (!saved || saved.id !== submitted.id || saved.user_id !== submitted.user_id
    || saved.vault_id !== submitted.vault_id || saved.is_deleted !== submitted.is_deleted
    || typeof saved.hlc_timestamp !== 'string' || !/^\d{13}:\d{6}:[^:\s]+$/.test(saved.hlc_timestamp)) {
    throw new Error('The Capture acknowledgment is invalid. Review Recovery before retrying.')
  }
  return normalizeCapture(saved)
}

function publishCapture(saved: CaptureItem): void {
  const state = useCaptureStore.getState()
  const current = state.captures.find(item => item.id === saved.id)
  const revision = acknowledgedRevisions.get(saved.id)
  if ((current && current.hlc_timestamp > saved.hlc_timestamp) || (revision && revision > saved.hlc_timestamp)) return
  acknowledgedRevisions.set(saved.id, saved.hlc_timestamp)
  // A completed write retires reads started before its acknowledgment, including deletions.
  captureReads.clear()
  const captures = state.captures.flatMap(item => item.id !== saved.id ? [item] : saved.is_deleted ? [] : [saved])
  if (!saved.is_deleted && !current) captures.push(saved)
  useCaptureStore.setState({ captures })
}

function mergeNativeRow<T extends { id: string; hlc_timestamp: string; is_deleted: boolean }>(rows: T[], saved: T): T[] {
  const current = rows.find(row => row.id === saved.id)
  if (current && current.hlc_timestamp > saved.hlc_timestamp) return rows
  return [...rows.filter(row => row.id !== saved.id), saved]
}

function publishNativeFiling(view: NativeCaptureTriageProjection): CaptureItem {
  const { entry, capture, page, block, quest } = view
  const original = entry.operation.capture
  if (!entry.locally_committed || !['queued', 'synced'].includes(entry.state)
    || entry.vault_id !== original.vault_id || original.user_id !== useAuthStore.getState().user?.id
    || entry.capture_id !== original.id || entry.operation_id !== entry.operation.operation_id
    || !capture || capture.id !== original.id || capture.user_id !== original.user_id || capture.vault_id !== original.vault_id) {
    throw new Error('The filing could not be verified. Review the retained request before retrying.')
  }
  const target = entry.operation.destination
  if ((target.kind === 'page' && (quest || (page && (page.id !== target.page.id || page.vault_id !== entry.vault_id))
      || (block && (block.id !== target.block.id || block.page_id !== target.page.id))))
    || (target.kind === 'quest' && (page || block || (quest && (quest.id !== target.quest.id || quest.vault_id !== entry.vault_id))))) {
    throw new Error('The current filing destination is unavailable in this vault. Preserve the retained request.')
  }
  if ([capture,page,block,quest].some(row => row && !/^\d{13}:\d{6}:[^:\s]+$/.test(row.hlc_timestamp))) {
    throw new Error('The current filing revision could not be verified. Preserve the retained request.')
  }
  // Publish current tombstones as tombstones. The operation snapshots are never UI acknowledgments.
  publishCapture(normalizeCapture(capture))
  if (page || block) useWorkspaceStore.setState(state => ({
    pages: page ? mergeNativeRow(state.pages,page) : state.pages,
    blocks: block ? mergeNativeRow(state.blocks,block) : state.blocks,
  }))
  if (quest) useQuestStore.setState(state => {
    const merged = mergeNativeRow([...state.quests,...state.deletedQuests],quest)
    return { quests: merged.filter(row => !row.is_deleted), deletedQuests: merged.filter(row => row.is_deleted) }
  })
  const live = useCaptureStore.getState().captures.find(row => row.id === original.id)
  const targetId = target.kind === 'page' ? target.page.id : target.quest.id
  const currentTarget = target.kind === 'page'
    ? useWorkspaceStore.getState().pages.find(row => row.id === targetId)
    : useQuestStore.getState().quests.find(row => row.id === targetId)
  if (capture.is_deleted || !live || live.is_deleted || !live.is_triaged || live.triaged_to_type !== target.kind
    || live.triaged_to_id !== targetId || !currentTarget || currentTarget.is_deleted
    || (target.kind === 'page' && (!page || page.is_deleted || !block || block.is_deleted))
    || (target.kind === 'quest' && (!quest || quest.is_deleted))) {
    throw new Error('Filing was committed locally, but the current source or destination changed or was deleted. Review it; retrying will not restore it.')
  }
  return live
}

async function resumeNativeFiling(vaultId: string, operationId: string): Promise<CaptureItem> {
  const guard = workspaceSessionGuard()
  guard()
  await submitNativeCaptureTriage(vaultId,operationId)
  guard()
  const current = await readNativeCaptureTriageProjection(vaultId,operationId)
  guard()
  return publishNativeFiling(current)
}

async function fileNativeCapture(capture: CaptureItem, targetType: TriageTarget, vaultId: string,
  folderId?: string | null, collectionId?: string | null): Promise<CaptureItem> {
  const key = `${capture.user_id}:${vaultId}:${capture.id}`
  const signature = JSON.stringify([capture, targetType, folderId ?? null, collectionId ?? null])
  let owned = nativeFilingAttempts.get(key)
  const resolved = async (operation: NativeCaptureTriageOperation, guard: () => void) => {
    let view: NativeCaptureTriageProjection
    try { view = await readNativeCaptureTriageProjection(vaultId,operation.operation_id) }
    catch { guard(); return false }
    guard()
    if (!view) return false
    const receipt = view.entry.resolution
    return Boolean(view.entry.state === 'read_only' && view.entry.locally_committed
      && view.entry.operation_id === operation.operation_id && view.entry.vault_id === vaultId && view.entry.capture_id === capture.id
      && view.entry.baseline.user_id === capture.user_id && receipt?.state === 'device_resolved'
      && view.capture?.id === capture.id && view.capture.user_id === capture.user_id && view.capture.vault_id === vaultId && !view.capture.is_deleted
      && receipt.operation_id === operation.operation_id && receipt.vault_id === vaultId && receipt.capture_id === capture.id
      && receipt.draft.operation_id === operation.operation_id && receipt.draft.vault_id === vaultId && receipt.draft.capture_id === capture.id
      && receipt.draft.entity_type === operation.destination.kind && receipt.draft.entity_id === operation.capture.triaged_to_id
      && receipt.draft.state === 'retained')
  }
  if (owned && owned.signature !== signature) {
    const previous = owned
    let released = false
    if (previous.operation && !previous.running) {
      try {
        const pending = await pendingNativeCaptureTriage(vaultId,capture.id)
        previous.guard()
        released = !pending && await resolved(previous.operation,previous.guard)
      } catch { previous.guard() }
    }
    if (!released || nativeFilingAttempts.get(key) !== previous || previous.running) {
      throw new Error('A filing attempt is retained. Review the original request before changing its destination or content.')
    }
    nativeFilingAttempts.delete(key); owned = undefined
  }
  owned ??= { signature, operation: null, guard: workspaceSessionGuard(), running: null }
  nativeFilingAttempts.set(key,owned)
  if (owned.running) return owned.running
  const attempt = owned
  const run = async () => {
    attempt.guard()
    const pending = await pendingNativeCaptureTriage(vaultId,capture.id)
    attempt.guard()
    if (!pending && attempt.operation && await resolved(attempt.operation,attempt.guard)) {
      // This activation is a new filing, not a retry of the archived original intent.
      attempt.operation = null
    }
    if (pending) {
      const target = pending.operation.destination
      const destinationMatches = target.kind === targetType && (target.kind === 'page'
        ? target.page.folder_id === (folderId ?? null) : target.quest.collection_id === (collectionId ?? null))
      if (!destinationMatches || (attempt.operation && attempt.operation.operation_id !== pending.operation_id)) {
        throw new Error('Another filing request is retained. Inspect it before creating another destination.')
      }
      if (!attempt.operation && pending.baseline.hlc_timestamp !== capture.hlc_timestamp) {
        throw new Error('The original filing uses a different Capture revision. Review the retained request instead of saving new changes.')
      }
      if (!['prepared','queued','synced'].includes(pending.state)) {
        throw new Error(pending.reason ?? 'This retained filing needs review before another submission.')
      }
      attempt.operation = pending.operation
    }
    if (!attempt.operation) {
      attempt.operation = await buildNativeCaptureTriage(capture, targetType === 'page'
        ? { kind: 'page', folderId: folderId ?? null } : { kind: 'quest', collectionId: collectionId ?? null },
      { timestamp: nowIso(), nextRevision: generateHlc })
      attempt.guard()
    }
    await checkpointNativeCaptureTriage(attempt.operation)
    attempt.guard()
    const saved = await resumeNativeFiling(vaultId,attempt.operation.operation_id)
    attempt.guard()
    return saved
  }
  attempt.running = run().finally(() => {
    attempt.running = null
    // A failed read has no write intent to retain. Once built, uncertain writes keep their exact payload.
    if (!attempt.operation && nativeFilingAttempts.get(key) === attempt) nativeFilingAttempts.delete(key)
  })
  return attempt.running
}

function resolveCaptureUserId(): string {
  const authUserId = useAuthStore.getState().user?.id
  if (authUserId) {
    return authUserId
  }

  const fallbackUserId = useWorkspaceStore.getState().vaults[0]?.user_id
  if (fallbackUserId) {
    return fallbackUserId
  }

  throw new Error('Cannot create capture without a resolved user id')
}

function validatePageTarget(vaultId: string, folderId?: string | null): void {
  const workspaceState = useWorkspaceStore.getState()
  const vault = workspaceState.vaults.find((item) => item.id === vaultId && !item.is_deleted)
  if (!vault) {
    throw new Error('Select an available vault before filing this capture as a page')
  }

  if (!folderId) return

  const folder = workspaceState.folders.find(
    (item) => item.id === folderId && item.vault_id === vaultId && !item.is_deleted,
  )
  if (!folder) {
    throw new Error('Selected folder is not available in the target vault')
  }
}

function validateQuestTarget(vaultId: string, collectionId?: string | null): void {
  const workspaceState = useWorkspaceStore.getState()
  const vault = workspaceState.vaults.find((item) => item.id === vaultId && !item.is_deleted)
  if (!vault) {
    throw new Error('Select an available vault before filing this capture as a quest')
  }

  if (!collectionId) return

  const collection = useQuestStore
    .getState()
    .collections.find((item) => item.id === collectionId && item.vault_id === vaultId && !item.is_deleted)
  if (!collection) {
    throw new Error('Selected quest collection is not available in the target vault')
  }
}

export const useCaptureStore = create<CaptureState>((set, get) => ({
  captures: [],
  isOverlayOpen: false,
  overlayOrigin: null,
  viewMode: 'grid',
  searchQuery: '',

  setViewMode: (mode) => set({ viewMode: mode }),
  setSearchQuery: (q) => set({ searchQuery: q }),

  pinCapture: async (id, pinned) => {
    const cap = get().captures.find(c => c.id === id)
    if (!cap) return
    await get().updateCapture({ ...cap, is_pinned: pinned, hlc_timestamp: generateHlc(), updated_at: nowIso() })
  },

  setColor: async (id, color) => {
    const cap = get().captures.find(c => c.id === id)
    if (!cap) return
    await get().updateCapture({ ...cap, color, hlc_timestamp: generateHlc(), updated_at: nowIso() })
  },

  setReminder: async (id, reminderAt) => {
    const cap = get().captures.find(c => c.id === id)
    if (!cap) return
    await get().updateCapture({ ...cap, reminder_at: normalizeReminderAt(reminderAt), hlc_timestamp: generateHlc(), updated_at: nowIso() })
  },

  archiveCapture: async (id, baseline) => {
    if (baseline && baseline.id !== id) throw new Error('Reopen this capture before deleting it.')
    const cap = baseline ?? get().captures.find(c => c.id === id)
    if (!cap) return
    await get().updateCapture({ ...cap, is_deleted: true, hlc_timestamp: generateHlc(), updated_at: nowIso() }, baseline)
  },

  inboxCount: () => get().captures.filter((capture) => !capture.is_triaged && !capture.archived_at).length,

  loadCaptures: async () => {
    const guard = workspaceSessionGuard()
    const current = captureReads.begin('captures', () => get().captures)
    try {
      const rows = await invoke<CaptureItem[]>('get_capture_items')
      guard()
      if (current()) set({ captures: rows.map(normalizeCapture) })
    } catch (failure) { guard(); if (current()) throw failure }
  },

  createCapture: async (
    title: string,
    body: string,
    source: CaptureSource,
    vaultId?: string | null,
    options: CreateCaptureOptions = {},
  ) => {
    const guard = workspaceSessionGuard()
    guard()
    const timestamp = nowIso()
    const item: CaptureItem = normalizeCapture({
      id: options.id ?? crypto.randomUUID(),
      user_id: resolveCaptureUserId(),
      vault_id: vaultId ?? useWorkspaceStore.getState().activeVaultId ?? null,
      title,
      body,
      source,
      is_triaged: false,
      triaged_to_type: null,
      triaged_to_id: null,
      kind: options.kind ?? 'text',
      color: options.color ?? 'default',
      ...(options.categoryId !== undefined ? { category_id: options.categoryId } : {}),
      is_pinned: options.isPinned ?? false,
      reminder_at: normalizeReminderAt(options.reminderAt),
      audio_url: options.audioUrl ?? null,
      audio_transcription: options.audioTranscription ?? null,
      hlc_timestamp: generateHlc(),
      is_deleted: options.isDeleted ?? false,
      created_at: options.createdAt ?? timestamp,
      updated_at: timestamp,
    })

    const acknowledgment = await invoke<CaptureItem | undefined>('create_capture_item', { item })
    guard()
    const saved = acknowledgedCapture(item, acknowledgment)
    publishCapture(saved)
    try { playUiTone('capture_saved') } catch { /* Sound is optional; the write is already acknowledged. */ }
    if (item.reminder_at) {
      refreshNotificationsInBackground()
    }
    return saved
  },

  updateCapture: async (capture: CaptureItem, baseline?: CaptureItem) => {
    const guard = workspaceSessionGuard()
    guard()
    const previousReminderAt = get().captures.find((item) => item.id === capture.id)?.reminder_at ?? null
    const item: CaptureItem = normalizeCapture({
      ...capture,
      reminder_at: normalizeReminderAt(capture.reminder_at),
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    })
    const reminderChanged = item.reminder_at !== previousReminderAt
    const acknowledgment = await invoke<CaptureItem | undefined>('update_capture_item', { item, ...(!isDesktop() && baseline ? { baseline } : {}) })
    guard()
    const saved = acknowledgedCapture(item, acknowledgment)
    publishCapture(saved)
    if (reminderChanged) {
      refreshNotificationsInBackground()
    }
    return saved
  },

  deleteCapture: async (id: string, hlc: string) => {
    const guard = workspaceSessionGuard()
    guard()
    const previous = get().captures.find(item => item.id === id)
    const previousReminderAt = previous?.reminder_at ?? null
    const acknowledgment = await invoke<CaptureItem | undefined>('delete_capture_item', { itemId: id, hlc })
    guard()
    if (acknowledgment) {
      if (acknowledgment.id !== id || !acknowledgment.is_deleted || (previous
        && (acknowledgment.user_id !== previous.user_id || acknowledgment.vault_id !== previous.vault_id))
        || typeof acknowledgment.hlc_timestamp !== 'string' || !/^\d{13}:\d{6}:[^:\s]+$/.test(acknowledgment.hlc_timestamp)) {
        throw new Error('The deletion acknowledgment is invalid. Review Recovery before retrying.')
      }
      publishCapture(normalizeCapture(acknowledgment))
    } else if (isDesktop()) {
      const revision = acknowledgedRevisions.get(id)
      if (!revision || revision < hlc) acknowledgedRevisions.set(id, hlc)
      captureReads.clear()
      set({ captures: get().captures.filter(item => item.id !== id || item.hlc_timestamp > hlc) })
    } else throw new Error('The deletion acknowledgment is missing. Review Recovery before retrying.')
    if (previousReminderAt) {
      refreshNotificationsInBackground()
    }
  },

  triageCapture: async (
    captureId: string,
    targetType: TriageTarget,
    vaultId: string,
    folderId?: string | null,
    collectionId?: string | null,
    baseline?: CaptureItem,
  ) => {
    const guard = workspaceSessionGuard()
    guard()
    const capture = baseline ?? get().captures.find((item) => item.id === captureId)
    if (!capture) {
      throw new Error(`Capture ${captureId} not found`)
    }
    const nativeCloud = isDesktop() && useWorkspaceStore.getState().vaults.some(vault => vault.id === vaultId && vault.vault_type === 'cloud' && !vault.is_deleted)
    if (nativeCloud) {
      if (capture.user_id !== useAuthStore.getState().user?.id || capture.vault_id !== vaultId || capture.id !== captureId) {
        throw new Error('File this Capture only in its original account and cloud vault.')
      }
      return fileNativeCapture(structuredClone(capture),targetType,vaultId,folderId,collectionId)
    }
    if (capture.id !== captureId || capture.is_deleted || capture.is_triaged
      || capture.user_id !== useAuthStore.getState().user?.id || (!isDesktop() && capture.vault_id !== vaultId)) {
      throw new Error('Reopen an active Capture in this vault before filing it.')
    }

    if (targetType === 'page') {
      validatePageTarget(vaultId, folderId)
    } else {
      validateQuestTarget(vaultId, collectionId)
    }
    if (!isDesktop()) {
      const result = await invoke<{ capture: CaptureItem; page: Page | null; block: Block | null; quest: Quest | null }>(
        'triage_capture_item', { baseline: capture, targetType, folderId: folderId ?? null, collectionId: collectionId ?? null },
      )
      guard()
      const saved = acknowledgedCapture({ ...capture, is_triaged: true }, result.capture)
      const targetId = saved.triaged_to_id
      if (!targetId || !saved.is_triaged || saved.triaged_to_type !== targetType
        || (targetType === 'page' && (!result.page || !result.block || result.page.id !== targetId
          || result.page.vault_id !== vaultId || result.page.is_deleted || result.block.page_id !== targetId || result.block.is_deleted))
        || (targetType === 'quest' && (!result.quest || result.quest.id !== targetId || result.quest.vault_id !== vaultId || result.quest.is_deleted))) {
        throw new Error('The filing acknowledgment is incomplete. Review the retained Recovery change set before retrying.')
      }
      publishCapture(saved)
      if (result.page && result.block) {
        const page = result.page, block = result.block
        useWorkspaceStore.setState(state => ({
          pages: state.pages.some(row => row.id === page.id) ? state.pages : [...state.pages, page],
          blocks: state.blocks.some(row => row.id === block.id) ? state.blocks : [...state.blocks, block],
        }))
      }
      if (result.quest) {
        const quest = result.quest
        useQuestStore.setState(state => ({ quests: state.quests.some(row => row.id === quest.id) ? state.quests : [...state.quests, quest] }))
      }
      return saved
    }

    let newEntityId: string | null = null
    try {
      if (targetType === 'page') {
        const page = await useWorkspaceStore.getState().createPage(vaultId, folderId ?? null, capture.title)
        newEntityId = page.id
        guard()

        const seedBlock = useWorkspaceStore
          .getState()
          .blocks.find((block) => block.page_id === page.id && !block.is_deleted && block.block_type === 'text')

        if (!seedBlock) {
          throw new Error('Failed to resolve seed block for newly created page')
        }

        await useWorkspaceStore.getState().upsertBlock({
          ...seedBlock,
          content: capture.body,
        })
        guard()
      } else {
        newEntityId = await useQuestStore
          .getState()
          .createQuest(vaultId, capture.title, 'backlog', collectionId ?? null, capture.body)
        guard()
      }

      const item: CaptureItem = {
        ...capture,
        vault_id: vaultId,
        is_triaged: true,
        triaged_to_type: targetType,
        triaged_to_id: newEntityId,
        hlc_timestamp: generateHlc(),
        updated_at: nowIso(),
      }

      await invoke('update_capture_item', { item })
      guard()
      publishCapture(normalizeCapture(item))
      return item
    } catch (error) {
      // Native multi-write filing has no atomic acknowledgment yet. Never delete a
      // destination as compensation for an uncertain source/link response.
      if (newEntityId) throw new Error(`Filing was not confirmed. The destination ${newEntityId} may already be saved. Review it before filing again. ${String(error)}`)
      throw error
    }
  },

  resumeNativeFiling,

  discardNativeFiling: async (vaultId,operationId,requestHash) => {
    const guard = workspaceSessionGuard()
    guard()
    const entry = await discardNativeCaptureTriagePreparation(vaultId,operationId,requestHash)
    guard()
    if (entry.state !== 'discarded' || entry.locally_committed || entry.operation_id !== operationId
      || entry.vault_id !== vaultId || entry.request_hash !== requestHash || entry.baseline.user_id !== useAuthStore.getState().user?.id) {
      throw new Error('The filing discard could not be verified. Reopen its review.')
    }
    nativeFilingAttempts.delete(`${entry.baseline.user_id}:${vaultId}:${entry.capture_id}`)
  },

  setOverlayOpen: (isOpen: boolean, returnFocus?: HTMLElement | null) => {
    if (isOpen && get().isOverlayOpen) return
    set({ isOverlayOpen: isOpen, overlayOrigin: isOpen ? {
      userId: useAuthStore.getState().user?.id ?? null,
      returnFocus: returnFocus ?? (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null),
    } : null })
  },
}))

useAuthStore.subscribe((next, previous) => {
  if (next.user?.id !== previous.user?.id || next.isAuthenticated !== previous.isAuthenticated || next.isLocked !== previous.isLocked) {
    captureReads.clear()
    acknowledgedRevisions.clear()
    nativeFilingAttempts.clear()
    useCaptureStore.getState().setOverlayOpen(false)
  }
})

useWorkspaceStore.subscribe((next, previous) => {
  if (next.activeVaultId !== previous.activeVaultId && next.vaults.find(vault => vault.id === next.activeVaultId)?.vault_type === 'local') {
    useCaptureStore.getState().setOverlayOpen(false)
  }
})
