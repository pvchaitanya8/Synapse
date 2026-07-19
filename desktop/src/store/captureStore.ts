import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import type { CaptureItem } from '../types/workspace'
import { useAuthStore } from './authStore'
import { useNotificationStore } from './notificationStore'
import { useQuestStore } from './questStore'
import { generateHlc, useWorkspaceStore } from './workspaceStore'
import { playUiTone } from '../utils/soundEngine'

type CaptureSource = 'manual' | 'hotkey' | 'notification'
type TriageTarget = 'page' | 'quest'
type CaptureKind = NonNullable<CaptureItem['kind']>

type CreateCaptureOptions = {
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
  inboxCount: () => number
  loadCaptures: () => Promise<void>
  createCapture: (
    title: string,
    body: string,
    source: CaptureSource,
    vaultId?: string | null,
    options?: CreateCaptureOptions,
  ) => Promise<CaptureItem>
  updateCapture: (capture: CaptureItem) => Promise<CaptureItem>
  deleteCapture: (id: string, hlc: string) => Promise<void>
  triageCapture: (
    captureId: string,
    targetType: TriageTarget,
    vaultId: string,
    folderId?: string | null,
    collectionId?: string | null,
  ) => Promise<void>
  setOverlayOpen: (isOpen: boolean) => void
  viewMode: 'grid' | 'list'
  searchQuery: string
  setViewMode: (mode: 'grid' | 'list') => void
  setSearchQuery: (q: string) => void
  pinCapture: (id: string, pinned: boolean) => Promise<void>
  setColor: (id: string, color: string) => Promise<void>
  setReminder: (id: string, reminderAt: string | null) => Promise<void>
  archiveCapture: (id: string) => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function normalizeReminderAt(value: string | null | undefined): string | null {
  if (!value) return null

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error('Reminder date must be a valid date/time')
  }

  return date.toISOString()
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

async function rollbackCreatedTarget(targetType: TriageTarget, targetId: string): Promise<void> {
  if (targetType === 'page') {
    await useWorkspaceStore.getState().deletePage(targetId)
    return
  }

  await useQuestStore.getState().deleteQuest(targetId)
}

function buildRollbackError(error: unknown, rollbackError: unknown): Error {
  return new Error(`Capture triage failed: ${String(error)}. Rollback also failed: ${String(rollbackError)}`)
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

  archiveCapture: async (id) => {
    const cap = get().captures.find(c => c.id === id)
    if (!cap) return
    await get().updateCapture({ ...cap, is_deleted: true, hlc_timestamp: generateHlc(), updated_at: nowIso() })
  },

  inboxCount: () => get().captures.filter((capture) => !capture.is_triaged).length,

  loadCaptures: async () => {
    const captures = ((await invoke('get_capture_items')) as CaptureItem[]).map(normalizeCapture)
    set({ captures })
  },

  createCapture: async (
    title: string,
    body: string,
    source: CaptureSource,
    vaultId?: string | null,
    options: CreateCaptureOptions = {},
  ) => {
    const timestamp = nowIso()
    const item: CaptureItem = normalizeCapture({
      id: crypto.randomUUID(),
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
      is_pinned: options.isPinned ?? false,
      reminder_at: normalizeReminderAt(options.reminderAt),
      audio_url: options.audioUrl ?? null,
      audio_transcription: options.audioTranscription ?? null,
      hlc_timestamp: generateHlc(),
      is_deleted: options.isDeleted ?? false,
      created_at: timestamp,
      updated_at: timestamp,
    })

    await invoke('create_capture_item', { item })
    playUiTone('capture_saved')
    await get().loadCaptures()
    if (item.reminder_at) {
      await useNotificationStore.getState().fetchNotifications()
    }
    return normalizeCapture(get().captures.find((capture) => capture.id === item.id) ?? item)
  },

  updateCapture: async (capture: CaptureItem) => {
    const previousReminderAt = get().captures.find((item) => item.id === capture.id)?.reminder_at ?? null
    const item: CaptureItem = normalizeCapture({
      ...capture,
      reminder_at: normalizeReminderAt(capture.reminder_at),
      hlc_timestamp: generateHlc(),
      updated_at: nowIso(),
    })
    const reminderChanged = item.reminder_at !== previousReminderAt
    await invoke('update_capture_item', { item })
    await get().loadCaptures()
    if (reminderChanged) {
      await useNotificationStore.getState().fetchNotifications()
    }
    return normalizeCapture(get().captures.find((updated) => updated.id === item.id) ?? item)
  },

  deleteCapture: async (id: string, hlc: string) => {
    const previousReminderAt = get().captures.find((item) => item.id === id)?.reminder_at ?? null
    await invoke('delete_capture_item', { itemId: id, hlc })
    await get().loadCaptures()
    if (previousReminderAt) {
      await useNotificationStore.getState().fetchNotifications()
    }
  },

  triageCapture: async (
    captureId: string,
    targetType: TriageTarget,
    vaultId: string,
    folderId?: string | null,
    collectionId?: string | null,
  ) => {
    const capture = get().captures.find((item) => item.id === captureId)
    if (!capture) {
      throw new Error(`Capture ${captureId} not found`)
    }

    if (targetType === 'page') {
      validatePageTarget(vaultId, folderId)
    } else {
      validateQuestTarget(vaultId, collectionId)
    }

    let newEntityId: string | null = null
    try {
      if (targetType === 'page') {
        const page = await useWorkspaceStore.getState().createPage(vaultId, folderId ?? null, capture.title)
        newEntityId = page.id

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
      } else {
        newEntityId = await useQuestStore
          .getState()
          .createQuest(vaultId, capture.title, 'backlog', collectionId ?? null, capture.body)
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
      await get().loadCaptures()
    } catch (error) {
      if (newEntityId) {
        try {
          await rollbackCreatedTarget(targetType, newEntityId)
        } catch (rollbackError) {
          throw buildRollbackError(error, rollbackError)
        }
      }
      throw error
    }
  },

  setOverlayOpen: (isOpen: boolean) => {
    set({ isOverlayOpen: isOpen })
  },
}))
