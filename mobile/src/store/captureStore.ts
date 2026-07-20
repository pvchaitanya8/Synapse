import { create } from 'zustand'
import { captureApi } from '../api/endpoints'
import { mmkvCache } from '../cache/mmkvCache'
import { useQuestStore } from './questStore'
import { useWorkspaceStore } from './workspaceStore'
import { useNotificationStore } from './notificationStore'
import type { CaptureItem } from '../types/workspace'
import type { CreateCapturePayload, TriageResponse, UpdateCapturePayload } from '../api/endpoints'

type TriagePayload = {
  vault_id: string
  target_type: 'page' | 'quest'
  folder_id?: string
  collection_id?: string
}

type CaptureState = {
  captures: CaptureItem[]
  isLoading: boolean
  error: string | null

  loadCaptures: () => Promise<void>
  loadInbox: () => Promise<void>

  createCapture: (data: CreateCapturePayload) => Promise<CaptureItem>
  updateCapture: (captureId: string, data: UpdateCapturePayload) => Promise<CaptureItem>
  deleteCapture: (captureId: string) => Promise<void>
  setPinned: (captureId: string, isPinned: boolean) => Promise<void>
  setColor: (captureId: string, color: CaptureItem['color']) => Promise<void>
  setReminder: (captureId: string, reminderAt: string | null) => Promise<void>

  triageCapture: (captureId: string, data: TriagePayload) => Promise<TriageResponse>
}

function cacheCaptures(captures: CaptureItem[]): void {
  mmkvCache.set('cap:items', captures)
}

function sortCaptures(captures: CaptureItem[]): CaptureItem[] {
  return [...captures]
    .filter((capture) => !capture.is_deleted)
    .sort((a, b) => {
      if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    })
}

function normalizeReminderAt(value: string | null | undefined): string | null {
  if (!value) return null

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new Error('Reminder date must be a valid date/time')
  }

  return date.toISOString()
}

function validateReminderVault(data: CreateCapturePayload | UpdateCapturePayload): void {
  if (data.reminder_at && !data.vault_id) {
    throw new Error('Select a vault before setting a reminder')
  }
}

function validateTriageTarget(data: TriagePayload): void {
  const workspaceState = useWorkspaceStore.getState()
  const vault = workspaceState.vaults.find((item) => item.id === data.vault_id && !item.is_deleted)
  if (!vault) {
    throw new Error('Select an available vault before filing this capture')
  }

  if (data.target_type === 'page') {
    if (data.collection_id) {
      throw new Error('Quest collection cannot be used when filing as a page')
    }
    if (!data.folder_id) return

    const folder = workspaceState.folders.find(
      (item) => item.id === data.folder_id && item.vault_id === data.vault_id && !item.is_deleted,
    )
    if (!folder) {
      throw new Error('Selected folder is not available in the target vault')
    }
    return
  }

  if (data.folder_id) {
    throw new Error('Folder cannot be used when filing as a quest')
  }
  if (!data.collection_id) return

  const collection = useQuestStore
    .getState()
    .collections.find((item) => item.id === data.collection_id && item.vault_id === data.vault_id && !item.is_deleted)
  if (!collection) {
    throw new Error('Selected quest collection is not available in the target vault')
  }
}

export const useCaptureStore = create<CaptureState>((set, get) => ({
  captures: sortCaptures(mmkvCache.get<CaptureItem[]>('cap:items') ?? []),
  isLoading: false,
  error: null,

  loadCaptures: async () => {
    set({ isLoading: true, error: null })
    try {
      const captures = sortCaptures(await captureApi.list())
      set({ captures })
      cacheCaptures(captures)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load captures'
      set({ error: message })
      throw error
    } finally {
      set({ isLoading: false })
    }
  },

  loadInbox: async () => {
    set({ isLoading: true, error: null })
    try {
      const captures = sortCaptures(await captureApi.listInbox())
      set({ captures })
      cacheCaptures(captures)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load inbox'
      set({ error: message })
      throw error
    } finally {
      set({ isLoading: false })
    }
  },

  createCapture: async (data) => {
    const payload: CreateCapturePayload = {
      ...data,
      title: data.title?.trim() ?? '',
      body: data.body ?? '',
      source: data.source ?? 'manual',
      vault_id: data.vault_id ?? null,
      reminder_at: normalizeReminderAt(data.reminder_at),
      color: data.color ?? 'default',
      is_pinned: data.is_pinned ?? false,
    }
    validateReminderVault(payload)

    const item = await captureApi.create(payload)
    const captures = sortCaptures([item, ...get().captures.filter((capture) => capture.id !== item.id)])
    set({ captures })
    cacheCaptures(captures)
    if (item.reminder_at) {
      await useNotificationStore.getState().fetchNotifications()
    }
    return item
  },

  updateCapture: async (captureId, data) => {
    const current = get().captures.find((capture) => capture.id === captureId)
    const payload: UpdateCapturePayload = {
      ...data,
      title: data.title?.trim(),
      reminder_at: 'reminder_at' in data ? normalizeReminderAt(data.reminder_at) : undefined,
      vault_id: data.vault_id ?? current?.vault_id ?? null,
    }
    validateReminderVault(payload)
    const reminderChanged = 'reminder_at' in data && payload.reminder_at !== (current?.reminder_at ?? null)

    const updated = await captureApi.update(captureId, payload)
    const captures = sortCaptures(get().captures.map((capture) => (capture.id === captureId ? updated : capture)))
    set({ captures })
    cacheCaptures(captures)
    if (reminderChanged) {
      await useNotificationStore.getState().fetchNotifications()
    }
    return updated
  },

  deleteCapture: async (captureId) => {
    const previousReminderAt = get().captures.find((capture) => capture.id === captureId)?.reminder_at ?? null
    await captureApi.delete(captureId)
    const captures = get().captures.filter((capture) => capture.id !== captureId)
    set({ captures })
    cacheCaptures(captures)
    if (previousReminderAt) {
      await useNotificationStore.getState().fetchNotifications()
    }
  },

  setPinned: async (captureId, isPinned) => {
    await get().updateCapture(captureId, { is_pinned: isPinned })
  },

  setColor: async (captureId, color) => {
    await get().updateCapture(captureId, { color })
  },

  setReminder: async (captureId, reminderAt) => {
    await get().updateCapture(captureId, { reminder_at: reminderAt })
  },

  triageCapture: async (captureId, data) => {
    validateTriageTarget(data)
    const result = await captureApi.triage(captureId, data)
    const captures = get().captures.filter((capture) => capture.id !== captureId)
    set({ captures })
    cacheCaptures(captures)
    return result
  },
}))
