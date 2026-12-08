import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CaptureDirectDestinations, CaptureFiledRecords } from './DatabankProvenance'
import { Bell, CheckSquare, FileText, ListChecks, Pin, Plus, Trash2, X } from './ui/icons'
import ChoiceField, { type SelectOption } from './ui/Select'
import DateTimeField from './ui/DateTimeField'
import MultilineField from './ui/Textarea'
import ConfirmDialog from './ConfirmDialog'
import NativeCaptureSourceReview from './NativeCaptureSourceReview'
import { useOverlayIsolation } from './ui/overlayIsolation'
import { useCaptureStore } from '../store/captureStore'
import { useAuthStore } from '../store/authStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CaptureItem } from '../types/workspace'
import { questLocalTime, questScheduleInstant } from '../utils/questSchedule'
import TagManager from './TagManager'
import { useTagStore } from '../store/tagStore'
import { isDesktop } from '../platform/runtime'
import { useNavigationWork } from '../platform/navigationContext'
import { keepCaptureForm, type CaptureFormRecord, type CaptureFormValues } from '../platform/captureFormRecovery'
import { removeDraft, type RecoveryDraft } from '../platform/drafts'
import { browserDraftLease } from '../platform/browserSession'
import { DraftCheckpoint, type CheckpointState } from '../platform/draftCheckpoint'
import { workspaceSessionGuard } from '../store/workspaceMutation'

type CaptureKind = 'text' | 'checklist'
type TriageTarget = 'page' | 'quest'
type ChecklistItem = { id: string; text: string; done: boolean }

type Props = {
  open: boolean
  captureId: string | null
  onClose: () => void
  restoreFocus: () => void
  onTriaged: (target: TriageTarget, targetId: string) => void
  onFileCollection?: (captureId: string) => void
  recovered?: { draft: RecoveryDraft; values: CaptureFormRecord; target: CaptureItem | null }
  onAcknowledged?: () => void
  variant?: 'workspace' | 'native-quick'
  onSaved?: (capture: CaptureItem) => void
}

const COLOR_KEYS = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const
const NO_DESTINATION = '__none__'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function emptyChecklistItem(): ChecklistItem {
  return { id: crypto.randomUUID(), text: '', done: false }
}

function parseChecklist(body: string): ChecklistItem[] {
  const items = body
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const match = /^- \[([xX ])\]\s?(.*)$/.exec(line)
      return { id: crypto.randomUUID(), text: match?.[2] ?? line, done: match?.[1].toLowerCase() === 'x' }
    })
  return items.length ? items : [emptyChecklistItem()]
}

function serializeChecklist(items: ChecklistItem[]): string {
  return items
    .filter((item) => item.text.trim())
    .map((item) => `- [${item.done ? 'x' : ' '}] ${item.text.trim()}`)
    .join('\n')
}

function localDateTimeValue(iso: string | null | undefined): string {
  return questLocalTime(iso ?? null) || iso || ''
}

function presetReminder(preset: 'later' | 'tomorrow' | 'weekend'): string {
  const date = new Date()
  if (preset === 'later') {
    date.setHours(Math.min(21, Math.max(date.getHours() + 3, 18)), 0, 0, 0)
    if (date.getTime() <= Date.now()) date.setTime(Date.now() + 60 * 60 * 1000)
  } else if (preset === 'tomorrow') {
    date.setDate(date.getDate() + 1)
    date.setHours(9, 0, 0, 0)
  } else {
    const daysUntilSaturday = (6 - date.getDay() + 7) % 7 || 7
    date.setDate(date.getDate() + daysUntilSaturday)
    date.setHours(9, 0, 0, 0)
  }
  return localDateTimeValue(date.toISOString())
}

export default function CaptureEditorDialog({ open, captureId, onClose, restoreFocus, onTriaged, onFileCollection, recovered, onAcknowledged, variant = 'workspace', onSaved }: Props) {
  const storedCapture = useCaptureStore((state) => state.captures.find((item) => item.id === captureId))
  const capture = recovered?.target ?? storedCapture
  const createCapture = useCaptureStore((state) => state.createCapture)
  const updateCapture = useCaptureStore((state) => state.updateCapture)
  const archiveCapture = useCaptureStore((state) => state.archiveCapture)
  const triageCapture = useCaptureStore((state) => state.triageCapture)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const userId = useAuthStore((state) => state.user?.id)
  const folders = useWorkspaceStore((state) => state.folders)
  const loadFolders = useWorkspaceStore((state) => state.loadFolders)
  const collections = useQuestStore((state) => state.collections)
  const loadCollections = useQuestStore((state) => state.loadCollections)

  const [kind, setKind] = useState<CaptureKind>('text')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [checklist, setChecklist] = useState<ChecklistItem[]>([emptyChecklistItem()])
  const [color, setColor] = useState('default')
  const [categoryId, setCategoryId] = useState('')
  const [categoryLoadError, setCategoryLoadError] = useState('')
  const vaultLabels = useTagStore(state => state.tags)
  const loadVaultLabels = useTagStore(state => state.loadTags)
  const [isPinned, setIsPinned] = useState(false)
  const [reminderAt, setReminderAt] = useState('')
  const [triageTarget, setTriageTarget] = useState<TriageTarget>('page')
  const [destinationId, setDestinationId] = useState(NO_DESTINATION)
  const [busyAction, setBusyAction] = useState<'save' | 'triage' | 'delete' | 'keep' | 'discard' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [retryOnly, setRetryOnly] = useState(false)
  const [pendingFiling, setPendingFiling] = useState<TriageTarget | null>(null)
  const [nativeFilingBlocked,setNativeFilingBlocked] = useState(true)
  const [nativeFilingRefresh,setNativeFilingRefresh] = useState(0)
  const [nativeFilingBusy,setNativeFilingBusy] = useState(false)
  const [baseline, setBaseline] = useState<CaptureItem | null>(null)
  const [owner, setOwner] = useState<{ vaultId: string | null; userId: string | undefined } | null>(null)
  const initialForm = useRef('')
  const openedId = useRef<string | null>(null)
  const sequence = useRef(0)
  const lock = useRef<string | null>(null)
  const { attach } = useOverlayIsolation()
  const pendingSave = useRef<(() => Promise<CaptureItem>) | null>(null)
  const pendingCreateIdentity = useRef<{ id: string; createdAt: string } | null>(null)
  const retainedDraft = useRef<RecoveryDraft | null>(null)
  const navigationWork = useNavigationWork()
  const [navigationOwner] = useState(() => `capture-form-${crypto.randomUUID()}`)
  const [paused, setPaused] = useState(false)
  const checkpoint = useRef<DraftCheckpoint<CaptureFormRecord> | null>(null)
  const [checkpointState, setCheckpointState] = useState<CheckpointState>({ status: 'idle', error: null })
  const [composing, setComposing] = useState(false)
  const [destinationVaultId, setDestinationVaultId] = useState('')
  const completedTransition = useRef<(() => void) | null>(null)
  const sessionGuard = useRef<(() => void) | null>(null)
  const isCreating = captureId === null
  const isQuick = variant === 'native-quick' && isDesktop() && isCreating
  const archived = !isDesktop() && Boolean(storedCapture?.archived_at || capture?.archived_at)
  const editorIdentity = recovered ? `${recovered.draft.key}:${recovered.draft.generation}` : captureId ?? '__new__'

  useEffect(() => {
    if (!open) { openedId.current = null; sequence.current++; return }
    const identity = recovered ? `${recovered.draft.key}:${recovered.draft.generation}` : captureId ?? '__new__'
    if (openedId.current === identity) return
    // Background refreshes do not replace an editor's original revision or entered values.
    if (captureId && !capture) return
    openedId.current = identity
    sequence.current++
    sessionGuard.current = workspaceSessionGuard()
    const nextKind: CaptureKind = capture?.kind === 'checklist' ? 'checklist' : 'text'
    const nextChecklist = nextKind === 'checklist' ? parseChecklist(capture?.body ?? '') : [emptyChecklistItem()]
    const nextBody = nextKind === 'text' ? capture?.body ?? '' : ''
    const nextReminder = localDateTimeValue(capture?.reminder_at)
    initialForm.current = JSON.stringify([nextKind, capture?.title ?? '', nextBody, nextChecklist.map(({ text, done }) => [text, done]), capture?.color ?? 'default', capture?.is_pinned ?? false, nextReminder, capture?.category_id ?? ''])
    setBaseline(recovered ? recovered.values.baseline : capture ? structuredClone(capture) : null)
    setOwner({ vaultId: recovered?.draft.vaultId ?? capture?.vault_id ?? activeVaultId, userId: recovered?.draft.userId ?? userId })
    setDestinationVaultId(isQuick ? vaults.find(vault => vault.id === activeVaultId && !vault.is_deleted && vault.vault_type === 'cloud')?.id
      ?? vaults.find(vault => !vault.is_deleted && vault.vault_type === 'cloud')?.id ?? '' : '')
    setKind(recovered?.values.form.kind ?? nextKind)
    setTitle(recovered?.values.form.title ?? capture?.title ?? '')
    setBody(recovered?.values.form.body ?? nextBody)
    setChecklist(recovered?.values.form.checklist ?? nextChecklist)
    setColor(recovered?.values.form.color ?? capture?.color ?? 'default')
    setIsPinned(recovered?.values.form.isPinned ?? capture?.is_pinned ?? false)
    setReminderAt(recovered?.values.form.reminderAt ?? nextReminder)
    setCategoryId(recovered?.values.form.categoryId ?? capture?.category_id ?? '')
    setTriageTarget('page')
    setDestinationId(NO_DESTINATION)
    setError(null)
    setConfirmDelete(false)
    setConfirmDiscard(false)
    setRetryOnly(false)
    setPendingFiling(null)
    setNativeFilingBlocked(true)
    setBusyAction(null)
    lock.current = null
    pendingSave.current = null
    pendingCreateIdentity.current = recovered?.values.identity ?? null
    retainedDraft.current = recovered?.draft ?? null
    completedTransition.current = null
    setComposing(false)
  }, [capture, captureId, open, activeVaultId, userId, recovered, isQuick, vaults])

  useEffect(() => () => { sequence.current++ }, [])

  useEffect(() => {
    if (!open || !activeVaultId || isCreating || archived) return
    let current = true
    void Promise.all([loadFolders(activeVaultId), loadCollections(activeVaultId)]).catch((failure) => { if (current) setError(message(failure)) })
    return () => { current = false }
  }, [activeVaultId, archived, isCreating, loadCollections, loadFolders, open])

  const folderOptions = useMemo<SelectOption<string>[]>(() => [
    { value: NO_DESTINATION, label: 'Unfiled' },
    ...folders
      .filter((folder) => folder.vault_id === activeVaultId && !folder.is_deleted)
      .map((folder) => ({ value: folder.id, label: folder.name })),
  ], [activeVaultId, folders])

  const collectionOptions = useMemo<SelectOption<string>[]>(() => [
    { value: NO_DESTINATION, label: 'Tasks' },
    ...collections
      .filter((collection) => collection.vault_id === activeVaultId && !collection.is_deleted)
      .map((collection) => ({ value: collection.id, label: collection.name })),
  ], [activeVaultId, collections])

  const switchKind = (nextKind: CaptureKind) => {
    if (nextKind === kind) return
    if (nextKind === 'checklist') {
      setChecklist(parseChecklist(body))
    } else {
      setBody(checklist.filter((item) => item.text.trim()).map((item) => item.text.trim()).join('\n'))
    }
    setKind(nextKind)
    setError(null)
  }

  const persistedBody = kind === 'checklist' ? serializeChecklist(checklist) : body.trim()
  let reminderError: string | null = null
  try { questScheduleInstant(reminderAt, undefined, baseline?.reminder_at ?? null) }
  catch (failure) { reminderError = message(failure) }
  const sessionChanged = Boolean(owner && (owner.vaultId !== activeVaultId || owner.userId !== userId))
  const destinationUnavailable = isQuick && !vaults.some(vault => vault.id === destinationVaultId && !vault.is_deleted && vault.vault_type === 'cloud')
  const saveVaultId = isQuick ? destinationVaultId : owner?.vaultId
  const showTaxonomy = !isDesktop() && Boolean(activeVaultId && vaults.some(vault => vault.id === activeVaultId
    && vault.user_id === userId && vault.vault_type === 'cloud' && !vault.is_deleted))
  const categoryLabels = showTaxonomy ? vaultLabels.filter(label => label.vault_id === activeVaultId && !label.is_deleted) : []
  useEffect(() => {
    if (!open || !showTaxonomy || !activeVaultId) return
    let current = true
    setCategoryLoadError('')
    void loadVaultLabels(activeVaultId).catch(() => {
      if (current) setCategoryLoadError('Vault labels are unavailable. Reopen Capture to try again.')
    })
    return () => { current = false }
  }, [activeVaultId, loadVaultLabels, open, showTaxonomy])
  const unavailable = Boolean(captureId && (!capture || capture.is_deleted))
  const nativeFiling = Boolean(isDesktop() && !isCreating && capture?.vault_id && vaults.some(vault => vault.id === capture.vault_id && vault.vault_type === 'cloud'))
  const unsupportedKind = Boolean(baseline?.kind && baseline.kind !== 'text' && baseline.kind !== 'checklist')
  const formSignature = JSON.stringify([kind, title, body, checklist.map(({ text, done }) => [text, done]), color, isPinned, reminderAt, categoryId])
  const dirty = initialForm.current !== formSignature
  const canSave = Boolean(saveVaultId && (title.trim() || persistedBody) && !reminderError && !busyAction && !nativeFilingBusy && !paused && !composing && !sessionChanged && !destinationUnavailable && !unavailable && (!archived || retryOnly) && !unsupportedKind && !completedTransition.current && !(nativeFiling && nativeFilingBlocked))
  const fieldsDisabled = Boolean(busyAction || nativeFilingBusy || paused || retryOnly || sessionChanged || unavailable || archived || unsupportedKind || completedTransition.current || (nativeFiling && nativeFilingBlocked))
  const filingNavigationDisabled = dirty || Boolean(busyAction) || retryOnly || paused || sessionChanged || composing
    || unsupportedKind || Boolean(recovered) || Boolean(completedTransition.current)
  const currentAttempt = useCallback((attempt: number) => {
    try { sessionGuard.current?.() } catch { return false }
    return sequence.current === attempt && useWorkspaceStore.getState().activeVaultId === owner?.vaultId
      && useAuthStore.getState().user?.id === owner?.userId
  }, [owner])

  useLayoutEffect(() => {
    if (isDesktop() || !open || !owner?.userId || !owner.vaultId || openedId.current !== editorIdentity) return
    const lease = browserDraftLease()
    if (!lease || lease.userId !== owner.userId) return
    const attempt = sequence.current
    const user = owner.userId
    const vault = owner.vaultId
    const instance = new DraftCheckpoint<CaptureFormRecord>(lease, retainedDraft.current, (values, previous, isCurrent) =>
      keepCaptureForm({ userId: user, vaultId: vault, editorId: navigationOwner, values, previous, isCurrent, lease }))
    checkpoint.current = instance
    setCheckpointState(instance.snapshot())
    const stop = instance.subscribe(() => {
      if (currentAttempt(attempt)) { retainedDraft.current = instance.retained; setCheckpointState(instance.snapshot()) }
    })
    const flush = () => { void instance.flush().catch(() => undefined) }
    const hidden = () => { if (document.hidden) flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      stop(); instance.dispose()
      if (checkpoint.current === instance) checkpoint.current = null
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [open, owner, editorIdentity, navigationOwner, currentAttempt])

  useLayoutEffect(() => {
    const instance = checkpoint.current
    if (!instance || !open || retryOnly || busyAction || composing || sessionChanged || unsupportedKind
      || (!dirty && !instance.retained && !instance.hasStaged()) || openedId.current !== editorIdentity) return
    const identity = pendingCreateIdentity.current ?? { id: baseline?.id ?? crypto.randomUUID(), createdAt: baseline?.created_at ?? new Date().toISOString() }
    pendingCreateIdentity.current = identity
    instance.stage({ form: { kind, title, body, checklist, color, isPinned, reminderAt, categoryId }, baseline, identity }, formSignature)
  }, [open, owner, retryOnly, busyAction, composing, sessionChanged, unsupportedKind, dirty, editorIdentity, formSignature, baseline, kind, title, body, checklist, color, isPinned, reminderAt, categoryId])

  const keepForm = useCallback(async () => {
    if (lock.current || retryOnly || composing || !owner?.userId || !owner.vaultId || sessionChanged || unsupportedKind) {
      throw new Error('Wait for the current request, or review its Recovery draft before leaving.')
    }
    const operation = crypto.randomUUID()
    const attempt = sequence.current
    lock.current = operation
    setBusyAction('keep')
    try {
      const identity = pendingCreateIdentity.current ?? { id: baseline?.id ?? crypto.randomUUID(), createdAt: baseline?.created_at ?? new Date().toISOString() }
      pendingCreateIdentity.current = identity
      const form: CaptureFormValues = { kind, title, body, checklist: structuredClone(checklist), color, isPinned, reminderAt, categoryId }
      const instance = checkpoint.current
      if (instance) instance.stage({ form, baseline, identity }, formSignature)
      const draft = instance ? await instance.flush(true) : await keepCaptureForm({ userId: owner.userId, vaultId: owner.vaultId,
        editorId: navigationOwner, values: { form, baseline, identity }, previous: retainedDraft.current,
        isCurrent: () => currentAttempt(attempt),
      })
      if (!currentAttempt(attempt)) throw new Error('The workspace session changed.')
      retainedDraft.current = draft
    } finally {
      if (lock.current === operation) { lock.current = null; if (sequence.current === attempt) setBusyAction(null) }
    }
  }, [retryOnly, composing, owner, sessionChanged, unsupportedKind, baseline, kind, title, body, checklist, color, isPinned, reminderAt, categoryId, navigationOwner, currentAttempt, formSignature])

  useLayoutEffect(() => {
    if (isDesktop() || !navigationWork) return
    if (!open || !dirty || retryOnly || !owner || completedTransition.current) { navigationWork.remove(navigationOwner); return }
    const generation = `${sequence.current}:${formSignature}`
    navigationWork.set(navigationOwner, { generation, label: 'Capture form', keep: async () => {
      const attempt = sequence.current
      await keepForm()
      if (currentAttempt(attempt)) onClose()
    }, pause: setPaused })
    return () => navigationWork.remove(navigationOwner, generation)
    // The form signature captures every raw field. Busy changes must not replace a decision's generation.
  }, [open, dirty, retryOnly, owner, formSignature, navigationWork, navigationOwner, keepForm, currentAttempt, onClose])

  const keepAndClose = async () => {
    if (lock.current) return
    const attempt = sequence.current
    setError(null)
    try { await keepForm(); if (currentAttempt(attempt)) onClose() }
    catch (failure) { if (currentAttempt(attempt)) setError(message(failure)) }
  }

  const acknowledgeForm = async (saved: CaptureItem, attempt: number) => {
    if (!currentAttempt(attempt)) return
    // A confirmed write is never repeated just because local draft cleanup failed.
    pendingSave.current = () => Promise.resolve(saved)
    completedTransition.current = () => { navigationWork?.remove(navigationOwner)
      if (pendingFiling && saved.triaged_to_id) onTriaged(pendingFiling, saved.triaged_to_id)
      else { onClose(); onAcknowledged?.(); onSaved?.(saved) }
    }
    const retained = retainedDraft.current
    if (checkpoint.current) { checkpoint.current.seal(); await checkpoint.current.discard() }
    else if (retained && !await removeDraft(retained.key, retained.generation)) {
      throw new Error('The capture was saved, but a newer form draft remains. Review Recovery drafts before discarding it.')
    }
    if (currentAttempt(attempt)) { retainedDraft.current = null; completedTransition.current() }
  }

  const requestClose = () => {
    if (lock.current || paused || nativeFilingBusy) return
    if (completedTransition.current) { void discardChanges(); return }
    if (dirty || retryOnly || checkpoint.current?.retained || checkpointState.status === 'pending') setConfirmDiscard(true)
    else onClose()
  }

  const persistDraft = async (): Promise<CaptureItem> => {
    if (pendingSave.current) return pendingSave.current()
    if (!saveVaultId || sessionChanged) throw new Error('Return to the original vault before saving this capture.')
    if (destinationUnavailable) throw new Error('Choose an available cloud vault before saving this capture.')
    if (!title.trim() && !persistedBody) throw new Error('Add a title or some content before saving.')
    if (reminderError) throw new Error(reminderError)
    const normalizedReminder = questScheduleInstant(reminderAt, undefined, baseline?.reminder_at ?? null)
    if (baseline) {
      const item = {
        ...baseline,
        title: title.trim(),
        body: persistedBody,
        kind,
        color,
        is_pinned: isPinned,
        reminder_at: normalizedReminder,
        ...(!isDesktop() && categoryId !== (baseline.category_id ?? '') ? { category_id: categoryId || null } : {}),
      }
      pendingSave.current = () => updateCapture(item, baseline)
      return pendingSave.current()
    }
    const identity = pendingCreateIdentity.current ?? {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    }
    pendingCreateIdentity.current = identity
    const options = {
      ...identity,
      kind,
      color,
      isPinned,
      reminderAt: normalizedReminder,
      ...(!isDesktop() && categoryId ? { categoryId } : {}),
    }
    const savedTitle = title.trim()
    const savedBody = persistedBody
    pendingSave.current = () => createCapture(savedTitle, savedBody, isQuick ? 'hotkey' : 'manual', saveVaultId, options)
    return pendingSave.current()
  }

  const save = async () => {
    if (!canSave || lock.current) return
    const operation = crypto.randomUUID()
    lock.current = operation
    const attempt = sequence.current
    setRetryOnly(true)
    setBusyAction('save')
    setError(null)
    try {
      if (checkpoint.current) await checkpoint.current.flush(true)
      const saved = await persistDraft()
      await acknowledgeForm(saved, attempt)
    } catch (failure) {
      if (currentAttempt(attempt)) { setError(message(failure)); setRetryOnly(Boolean(pendingSave.current) && !completedTransition.current) }
    } finally {
      if (lock.current === operation) { lock.current = null; if (sequence.current === attempt) setBusyAction(null) }
    }
  }

  const triage = async () => {
    if (!capture || !activeVaultId || !canSave || retryOnly || lock.current) return
    const operation = crypto.randomUUID()
    lock.current = operation
    const attempt = sequence.current
    setBusyAction('triage')
    setError(null)
    try {
      if (checkpoint.current) await checkpoint.current.flush(true)
      const saved = await persistDraft()
      if (!currentAttempt(attempt)) return
      pendingSave.current = null
      setBaseline(saved)
      setRetryOnly(true)
      setPendingFiling(triageTarget)
      pendingSave.current = () => triageCapture(capture.id, triageTarget, activeVaultId,
        triageTarget === 'page' && destinationId !== NO_DESTINATION ? destinationId : null,
        triageTarget === 'quest' && destinationId !== NO_DESTINATION ? destinationId : null, saved)
      const filed = await pendingSave.current()
      if (!filed.triaged_to_id) throw new Error('The filing acknowledgment is incomplete. Review Recovery before retrying.')
      if (currentAttempt(attempt)) {
        const targetId = filed.triaged_to_id
        completedTransition.current = () => onTriaged(triageTarget, targetId)
        checkpoint.current?.seal()
        await checkpoint.current?.discard()
        retainedDraft.current = null
        if (currentAttempt(attempt)) completedTransition.current()
      }
    } catch (failure) {
      if (currentAttempt(attempt)) { setError(message(failure)); setRetryOnly(Boolean(pendingSave.current) && !completedTransition.current); setNativeFilingRefresh(value => value+1) }
    } finally {
      if (lock.current === operation) { lock.current = null; if (sequence.current === attempt) setBusyAction(null) }
    }
  }

  const remove = async () => {
    if (!capture || sessionChanged || unavailable || archived || lock.current || completedTransition.current) return
    const operation = crypto.randomUUID()
    lock.current = operation
    const attempt = sequence.current
    setBusyAction('delete')
    setError(null)
    try {
      await archiveCapture(capture.id)
      if (currentAttempt(attempt)) {
        completedTransition.current = onClose
        setConfirmDelete(false)
        checkpoint.current?.seal()
        await checkpoint.current?.discard()
        retainedDraft.current = null
        if (currentAttempt(attempt)) onClose()
      }
    } catch (failure) {
      if (currentAttempt(attempt)) { setError(completedTransition.current ? `The capture was deleted, but its local recovery draft could not be cleared. ${message(failure)}` : message(failure)); setConfirmDelete(false) }
    } finally {
      if (lock.current === operation) { lock.current = null; if (sequence.current === attempt) setBusyAction(null) }
    }
  }

  const discardChanges = async () => {
    if (lock.current) return
    const instance = checkpoint.current
    if (!instance && !completedTransition.current) { setConfirmDiscard(false); onClose(); return }
    const operation = crypto.randomUUID(); lock.current = operation
    const attempt = sequence.current
    setBusyAction('discard'); setError(null)
    try {
      if (instance) await instance.discard()
      else if (retainedDraft.current && !await removeDraft(retainedDraft.current.key, retainedDraft.current.generation)) {
        throw new Error('A newer recovery draft remains. Review it before discarding.')
      }
      if (currentAttempt(attempt)) { retainedDraft.current = null; setConfirmDiscard(false); (completedTransition.current ?? onClose)() }
    } catch (failure) { if (currentAttempt(attempt)) setError(message(failure)) }
    finally { if (lock.current === operation) { lock.current = null; if (sequence.current === attempt) setBusyAction(null) } }
  }

  return <>
    <Dialog.Root open={open} onOpenChange={(nextOpen) => { if (!nextOpen) requestClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="research-overlay" />
        <Dialog.Content ref={attach} className="research-dialog capture-editor-dialog" aria-describedby="capture-editor-description" onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} onEscapeKeyDown={event => { if (paused || nativeFilingBusy || lock.current || confirmDiscard || confirmDelete) event.preventDefault() }} onInteractOutside={event => { if (paused || nativeFilingBusy || lock.current || confirmDiscard || confirmDelete) event.preventDefault() }} onCloseAutoFocus={(event) => { event.preventDefault(); restoreFocus() }}>
          <header className="capture-editor-heading">
            <div>
              <Dialog.Title>{isQuick ? 'Quick capture' : isCreating ? 'New capture' : 'Capture details'}</Dialog.Title>
              <Dialog.Description id="capture-editor-description">
                {isCreating ? 'Save an idea now and organize it when you are ready.'
                  : archived ? 'Archived in Capture. Restore it from Archive to edit.'
                    : 'Refine, remind, or file this capture without losing the original context.'}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild><button type="button" className="capture-icon-button" aria-label="Close capture editor" disabled={Boolean(busyAction || nativeFilingBusy)}><X size={18} /></button></Dialog.Close>
          </header>

          {unavailable && <div className="capture-error" role="alert">This capture is no longer available. Your entered changes remain here; it will not be recreated.</div>}
          {sessionChanged && <div className="capture-error" role="alert">The workspace changed. Return to the original account and vault before saving.</div>}
          {unsupportedKind && <div className="capture-error" role="alert">This capture type cannot be edited here. Its saved content has not changed.</div>}
          {destinationUnavailable && <div className="capture-error" role="alert">Choose an available cloud vault. Local vaults do not support quick capture.</div>}
          <form noValidate onSubmit={(event) => { event.preventDefault(); void save() }}>
            <div className="capture-editor-body">
            {nativeFiling && capture?.vault_id && <NativeCaptureSourceReview workspace key={`${capture.user_id}:${capture.vault_id}:${capture.id}`} vaultId={capture.vault_id} captureId={capture.id} refresh={nativeFilingRefresh} onBlocked={setNativeFilingBlocked}
              onBusy={setNativeFilingBusy} onCloudResolved={onClose}
              onResolved={saved => { if (saved.triaged_to_id && (saved.triaged_to_type === 'page' || saved.triaged_to_type === 'quest')) onTriaged(saved.triaged_to_type,saved.triaged_to_id) }}
              onDiscarded={() => { pendingSave.current = null; setRetryOnly(false); setPendingFiling(null); setError(null) }} />}
            <fieldset className="capture-editor-fields" disabled={fieldsDisabled} aria-label="Capture fields">
            {!archived && <div className="capture-kind-switch" role="group" aria-label="Capture type">
              <button type="button" aria-pressed={kind === 'text'} onClick={() => switchKind('text')}><FileText size={16} />Text</button>
              <button type="button" aria-pressed={kind === 'checklist'} onClick={() => switchKind('checklist')}><ListChecks size={16} />Checklist</button>
            </div>}
            {isQuick && <label className="capture-field"><span>Vault</span><ChoiceField value={destinationVaultId}
              onValueChange={setDestinationVaultId} layer="dialog" ariaLabel="Capture vault" placeholder="Choose a cloud vault"
              options={vaults.filter(vault => !vault.is_deleted && vault.vault_type === 'cloud').map(vault => ({ value: vault.id, label: vault.name }))} /></label>}

            <label className="capture-field" htmlFor="capture-title"><span>Title</span><input id="capture-title" autoFocus maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="What is on your mind?" /></label>

            {kind === 'text' ? <label className="capture-field" htmlFor="capture-body"><span>Note</span><MultilineField id="capture-body" maxLength={20_000} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Add context, a link, or the next thought..." /></label> : <fieldset className="capture-checklist"><legend>Checklist</legend><div className="capture-checklist-items">{checklist.map((item, index) => <div key={item.id} className="capture-checklist-row"><input type="checkbox" checked={item.done} onChange={(event) => setChecklist((current) => current.map((entry) => entry.id === item.id ? { ...entry, done: event.target.checked } : entry))} aria-label={`Mark item ${index + 1} complete`} /><input value={item.text} onChange={(event) => setChecklist((current) => current.map((entry) => entry.id === item.id ? { ...entry, text: event.target.value } : entry))} placeholder={`Item ${index + 1}`} aria-label={`Checklist item ${index + 1}`} /><button type="button" aria-label={`Remove checklist item ${index + 1}`} disabled={checklist.length === 1} onClick={() => setChecklist((current) => current.filter((entry) => entry.id !== item.id))}><X size={15} /></button></div>)}</div><button type="button" className="capture-add-item" onClick={() => setChecklist((current) => [...current, emptyChecklistItem()])}><Plus size={15} />Add item</button></fieldset>}

            {showTaxonomy && archived && <div className="capture-field" role="group" aria-label="Category">
              <span>Category</span>
              <strong>{categoryLabels.find(label => label.id === categoryId)?.name
                ?? (categoryId ? 'Unavailable category' : 'Uncategorized')}</strong>
            </div>}
            {showTaxonomy && !archived && <label className="capture-field" htmlFor="capture-category">
              <span>Category</span>
              <select id="capture-category" value={categoryId} onChange={event => setCategoryId(event.target.value)}>
                <option value="">Uncategorized</option>
                {categoryLabels.map(label => <option key={label.id} value={label.id}>{label.name}</option>)}
                {categoryId && !categoryLabels.some(label => label.id === categoryId)
                  && <option value={categoryId}>Unavailable category</option>}
              </select>
              {categoryLoadError && <small role="status">{categoryLoadError}</small>}
            </label>}
            {showTaxonomy && open && capture && !capture.is_deleted && capture.vault_id === activeVaultId
              && capture.user_id === userId && capture.vault_id && <section className="capture-tag-section" aria-label="Capture tags">
                <h3>Tags</h3>
                <TagManager key={capture.id} entityType="q_card" entityId={capture.id} vaultId={capture.vault_id}
                  readOnly={fieldsDisabled} />
              </section>}

            {!archived && <>
            <div className="capture-options-grid">
              <fieldset className="capture-color-field"><legend>Color</legend><div>{COLOR_KEYS.map((key) => <button key={key} type="button" data-capture-color={key} aria-label={`${key} capture color`} aria-pressed={color === key} onClick={() => setColor(key)} />)}</div></fieldset>
              <div className="capture-pin-field"><span>Keep visible</span><button type="button" aria-pressed={isPinned} onClick={() => setIsPinned((value) => !value)}><Pin size={16} />{isPinned ? 'Pinned' : 'Pin capture'}</button></div>
            </div>

            <fieldset className="capture-reminder-field">
              <legend><Bell size={15} />Reminder</legend>
              <div className="capture-reminder-presets">
                <button type="button" onClick={() => setReminderAt(presetReminder('later'))}>Later today</button>
                <button type="button" onClick={() => setReminderAt(presetReminder('tomorrow'))}>Tomorrow morning</button>
                <button type="button" onClick={() => setReminderAt(presetReminder('weekend'))}>This weekend</button>
                {reminderAt && <button type="button" onClick={() => setReminderAt('')}>Clear</button>}
              </div>
              <DateTimeField value={reminderAt} onValueChange={setReminderAt} disabled={Boolean(busyAction)}
                ariaLabel="Custom reminder date and time" dateLabel="Date" timeLabel="Time" />
            </fieldset>

            {!isCreating && capture && !capture.is_triaged && <fieldset className="capture-triage-field"><legend>File this capture</legend><p>Creates a linked item only after you confirm.</p><div className="capture-kind-switch" role="group" aria-label="File capture as"><button type="button" aria-pressed={triageTarget === 'page'} onClick={() => { setTriageTarget('page'); setDestinationId(NO_DESTINATION) }}><FileText size={16} />Page</button><button type="button" aria-pressed={triageTarget === 'quest'} onClick={() => { setTriageTarget('quest'); setDestinationId(NO_DESTINATION) }}><CheckSquare size={16} />Quest</button></div><label><span>{triageTarget === 'page' ? 'Folder' : 'Collection'}</span><ChoiceField value={destinationId} onValueChange={setDestinationId} options={triageTarget === 'page' ? folderOptions : collectionOptions} ariaLabel={triageTarget === 'page' ? 'Destination folder' : 'Destination collection'} /></label><button type="button" className="capture-secondary-action" disabled={!canSave || Boolean(busyAction)} onClick={() => void triage()}>{busyAction === 'triage' ? 'Filing...' : `Create ${triageTarget === 'page' ? 'page' : 'quest'}`}</button></fieldset>}

            {!isDesktop() && onFileCollection && capture && !capture.is_triaged && (
              <div className="capture-triage-field">
                <button type="button" className="capture-secondary-action"
                  disabled={dirty || !canSave || retryOnly} onClick={() => onFileCollection(capture.id)}>
                  <FileText size={16} />File in Databank Collection
                </button>
                {dirty && <small>Save your Capture changes before filing.</small>}
              </div>
            )}
            </>}
            {capture?.is_triaged && <div className="capture-filed-note"><CheckSquare size={16} /><span>Filed as {capture.triaged_to_type}. The original capture remains available here.</span></div>}
            </fieldset>
            {!isDesktop() && open && capture && !capture.is_deleted && capture.vault_id
              && capture.vault_id === activeVaultId && capture.user_id === userId
              && vaults.some(vault => vault.id === capture.vault_id && vault.user_id === userId && vault.vault_type === 'cloud' && !vault.is_deleted) && <>
                <CaptureDirectDestinations key={`direct:${capture.vault_id}:${capture.id}`}
                  vaultId={capture.vault_id} captureId={capture.id} disabled={filingNavigationDisabled} onOpen={onTriaged} />
                <CaptureFiledRecords key={`${capture.vault_id}:${capture.id}`} vaultId={capture.vault_id} captureId={capture.id}
                  disabled={filingNavigationDisabled} onOpen={id => onTriaged('page', id)} />
              </>}
            {reminderError && <div className="capture-error" role="alert">{reminderError}</div>}
            {error && <div className="capture-error" role="alert">{error}</div>}
            {!isDesktop() && (composing || checkpointState.status !== 'idle') && <div className="capture-checkpoint-status">
              {composing ? <p role="status">Input composition in progress. Draft retention paused.</p> : checkpointState.status === 'error' ? <><p role="alert">Draft retention failed. Keep this tab open. {checkpointState.error}</p><button type="button" disabled={Boolean(busyAction || paused || sessionChanged)} onClick={() => { void checkpoint.current?.flush(true).catch(() => undefined) }}>Retry draft retention</button></> : <p role="status">{checkpointState.status === 'pending' ? 'Keeping draft on this device...' : 'Draft kept on this device. Not saved to your vault.'}</p>}
            </div>}
            {retryOnly && <p role="status">{pendingFiling ? 'Filing is not confirmed.' : 'The save is not confirmed.'} Retry these exact changes, or review Recovery drafts. Closing this editor does not cancel a request already sent.</p>}
            </div>

            <footer className="capture-editor-actions">
              {!isDesktop() && dirty && !retryOnly && !completedTransition.current && <button type="button" disabled={Boolean(busyAction || paused || composing || sessionChanged || unsupportedKind)} onClick={() => void keepAndClose()}>{busyAction === 'keep' ? 'Keeping...' : 'Keep draft and close'}</button>}
              {!isCreating && capture && !archived && <button type="button" className="capture-delete-action" disabled={Boolean(busyAction || retryOnly || sessionChanged || unavailable || completedTransition.current || (nativeFiling && nativeFilingBlocked))} onClick={() => setConfirmDelete(true)}><Trash2 size={16} />Delete</button>}
              {completedTransition.current && <button type="button" disabled={Boolean(busyAction || sessionChanged)} onClick={() => void discardChanges()}>{busyAction === 'discard' ? 'Finishing...' : 'Finish closing'}</button>}
              <div><Dialog.Close asChild><button type="button" disabled={Boolean(busyAction || nativeFilingBusy)}>{archived ? 'Close' : 'Cancel'}</button></Dialog.Close>
                {(!archived || retryOnly) && <button type="submit" className="research-primary" disabled={!canSave}>{busyAction === 'save' ? pendingFiling ? 'Filing...' : 'Saving...' : retryOnly ? pendingFiling ? 'Retry filing' : 'Retry save' : 'Save capture'}</button>}</div>
            </footer>
          </form>
          {confirmDiscard && <ConfirmDialog title="Discard capture changes?" body={checkpoint.current ? 'Discard this entered form and its local recovery draft? Requests already submitted still require separate review; this does not undo a saved capture.' : retryOnly ? 'Discard the entered form from this editor? Any recovery draft and request already sent remain available; this does not undo a saved capture.' : retainedDraft.current ? 'Discard changes entered in this editor and close? The previously kept form remains in Recovery drafts; these additional edits have not been kept.' : 'These changes have not been submitted or kept as a recovery draft. Discard them and close the editor?'} confirmLabel="Discard changes" cancelLabel="Keep editing" isDanger isBusy={busyAction === 'discard'} error={busyAction !== 'discard' ? error : null} onCancel={() => setConfirmDiscard(false)} onConfirm={() => void discardChanges()} />}
          {confirmDelete && capture && !archived && <ConfirmDialog title={`Delete “${capture.title.trim() || 'Untitled capture'}”?`} body="This removes the capture from your active workspace. Any page or quest created from it remains unchanged." confirmLabel="Delete capture" isDanger isBusy={busyAction === 'delete'} onCancel={() => setConfirmDelete(false)} onConfirm={() => void remove()} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>
}
