import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import type { CaptureItem } from '../types/workspace'
import ConfirmDialog from './ConfirmDialog'
import NativeCaptureSourceReview from './NativeCaptureSourceReview'
import { isDesktop } from '../platform/runtime'
import Textarea from './ui/Textarea'

const MODES = [
  { id: 'text', label: 'T', title: 'Text' },
  { id: 'checklist', label: 'C', title: 'Checklist' },
] as const

type CaptureMode = typeof MODES[number]['id']
type TriageTarget = 'page' | 'quest'

const COLOR_KEYS = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink']

interface ChecklistItem {
  done: boolean
  text: string
}

function isChecklistBody(body: string): boolean {
  const lines = body.split('\n').filter((line) => line.trim() !== '')
  return lines.length > 0 && lines.every((line) => /^- \[(x| )\] .+/.test(line))
}

function getInitialMode(capture: CaptureItem): CaptureMode {
  if (capture.kind === 'checklist' || isChecklistBody(capture.body)) return 'checklist'
  return 'text'
}

function parseChecklist(body: string): ChecklistItem[] {
  return body
    .split('\n')
    .map((line) => {
      const match = line.match(/^- \[(x| )\] (.*)/)
      if (match) return { done: match[1] === 'x', text: match[2] ?? '' }
      return { done: false, text: line }
    })
    .filter((item) => item.text.trim() !== '')
}

function serializeChecklist(items: ChecklistItem[]): string {
  return items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`).join('\n')
}

interface Props {
  capture: CaptureItem
  onClose: () => void
}

export default function CaptureDetailModal({ capture, onClose }: Props) {
  const updateCapture = useCaptureStore((state) => state.updateCapture)
  const deleteCapture = useCaptureStore((state) => state.archiveCapture)
  const triageCapture = useCaptureStore((state) => state.triageCapture)
  const vaults = useWorkspaceStore((state) => state.vaults)
  const folders = useWorkspaceStore((state) => state.folders)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const loadFolders = useWorkspaceStore((state) => state.loadFolders)
  const collections = useQuestStore((state) => state.collections)
  const loadCollections = useQuestStore((state) => state.loadCollections)

  const [title, setTitle] = useState(capture.title)
  const [body, setBody] = useState(capture.body)
  const [mode, setMode] = useState<CaptureMode>(getInitialMode(capture))
  const [colorKey, setColorKey] = useState(capture.color ?? 'default')
  const [isPinned, setIsPinned] = useState(capture.is_pinned ?? false)
  const [reminderAt, setReminderAt] = useState<string | null>(capture.reminder_at ?? null)
  const [showColorPicker, setShowColorPicker] = useState(false)
  const [showReminderPicker, setShowReminderPicker] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isTriaging, setIsTriaging] = useState(false)
  const [triageTarget, setTriageTarget] = useState<TriageTarget>('page')
  const [triageVaultId, setTriageVaultId] = useState(capture.vault_id ?? activeVaultId ?? vaults[0]?.id ?? '')
  const [triageFolderId, setTriageFolderId] = useState('')
  const [triageCollectionId, setTriageCollectionId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false)
  const [nativeFilingBlocked,setNativeFilingBlocked] = useState(true)
  const [nativeFilingRefresh,setNativeFilingRefresh] = useState(0)
  const [nativeFilingBusy,setNativeFilingBusy] = useState(false)
  const nativeFiling = Boolean(isDesktop() && capture.vault_id && vaults.some(vault => vault.id === capture.vault_id && vault.vault_type === 'cloud'))

  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null
    requestAnimationFrame(() => {
      dialogRef.current?.focus()
    })
    return () => {
      previousFocusRef.current?.focus()
      previousFocusRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!triageVaultId || capture.is_triaged) return

    if (triageTarget === 'page') {
      void loadFolders(triageVaultId).catch((loadError) => setError(String(loadError)))
      return
    }

    void loadCollections(triageVaultId).catch((loadError) => setError(String(loadError)))
  }, [capture.is_triaged, loadCollections, loadFolders, triageTarget, triageVaultId])

  const folderOptions = folders.filter((folder) => folder.vault_id === triageVaultId && !folder.is_deleted)
  const collectionOptions = collections.filter(
    (collection) => collection.vault_id === triageVaultId && !collection.is_deleted,
  )
  const isBusy = isSaving || isTriaging || nativeFilingBusy || (nativeFiling && nativeFilingBlocked)

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (nativeFilingBusy || isSaving || isTriaging) { event.preventDefault(); return }
        onClose()
        return
      }

      if (event.key !== 'Tab') return

      const dialog = dialogRef.current
      if (!dialog) return

      const focusableElements = dialog.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (focusableElements.length === 0) {
        event.preventDefault()
        return
      }

      const firstFocusable = focusableElements[0]
      const lastFocusable = focusableElements[focusableElements.length - 1]

      if (event.shiftKey && document.activeElement === firstFocusable) {
        event.preventDefault()
        lastFocusable.focus()
      } else if (!event.shiftKey && document.activeElement === lastFocusable) {
        event.preventDefault()
        firstFocusable.focus()
      }
    },
    [onClose,nativeFilingBusy,isSaving,isTriaging],
  )

  const handleDelete = async () => {
    if (isBusy) return
    setIsSaving(true)
    setError(null)
    try {
      await deleteCapture(capture.id)
      setIsDeleteConfirmOpen(false)
      onClose()
    } catch (deleteError) {
      setError(String(deleteError))
      setIsSaving(false)
    }
  }

  const persistCaptureEdits = async (): Promise<CaptureItem> => {
    const nextBody = mode === 'checklist' ? serializeChecklist(parseChecklist(body)) : body
    return updateCapture({
      ...capture,
      title: title.trim(),
      body: nextBody,
      kind: mode,
      color: colorKey,
      is_pinned: isPinned,
      reminder_at: reminderAt || null,
    })
  }

  const handleSave = async () => {
    if (isBusy) return
    setIsSaving(true)
    setError(null)
    try {
      await persistCaptureEdits()
      onClose()
    } catch (saveError) {
      setError(String(saveError))
      setIsSaving(false)
    }
  }

  const handleTriage = async () => {
    if (isBusy || !triageVaultId) return
    setIsTriaging(true)
    setError(null)
    try {
      const savedCapture = await persistCaptureEdits()
      await triageCapture(
        savedCapture.id,
        triageTarget,
        triageVaultId,
        triageFolderId || undefined,
        triageCollectionId || undefined,
      )
      onClose()
    } catch (triageError) {
      setError(String(triageError))
      setIsTriaging(false)
      setNativeFilingRefresh(value => value+1)
    }
  }

  const toggleChecklistItem = (index: number) => {
    const items = parseChecklist(body)
    const item = items[index]
    if (!item) return

    item.done = !item.done
    setBody(serializeChecklist(items))
  }

  const deleteTitle = title.trim() || 'Untitled capture'

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Capture detail"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-void)_60%,transparent)] p-4 outline-none backdrop-blur-sm"
    >
      <div
        className="flex max-h-[80vh] w-full max-w-[640px] flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border-panel)] shadow-[var(--glow-panel)]"
        style={{ background: `var(--capture-color-${colorKey})` }}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] p-4">
          <div className="flex items-center gap-2">
            {MODES.map((item) => (
              <button
                key={item.id}
                type="button"
                title={item.title}
                aria-label={item.title}
                aria-pressed={mode === item.id}
                onClick={() => setMode(item.id)}
                disabled={isBusy}
                className={`h-8 w-8 rounded-[var(--radius-pill)] text-sm font-semibold transition-colors ${
                  mode === item.id
                    ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-3)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            onClick={onClose}
            disabled={isSaving || isTriaging || nativeFilingBusy}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            aria-label="Close capture"
          >
            X
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {nativeFiling && capture.vault_id && <NativeCaptureSourceReview vaultId={capture.vault_id} captureId={capture.id} refresh={nativeFilingRefresh} onBlocked={setNativeFilingBlocked} onBusy={setNativeFilingBusy} onResolved={onClose} onCloudResolved={onClose} />}
          <input
            className="mb-4 w-full bg-transparent px-3 py-2 text-xl font-bold text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Title"
            value={title}
            disabled={isBusy}
            aria-label="Capture title"
          />

          <div className="min-h-[120px]">
            {mode === 'text' ? (
              <Textarea
                disabled={isBusy}
                autoGrow
                className="min-h-[160px] max-h-[400px] w-full rounded-[var(--radius-md)] bg-transparent px-3 py-2 font-[var(--font-ui)] text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                placeholder="Take a note..."
                value={body}
                onChange={(event) => setBody(event.target.value)}
                aria-label="Capture body"
              />
            ) : (
              <div className="px-3 py-2">
                {parseChecklist(body).map((item, index) => (
                  <div key={`${item.text}-${index}`} className="mb-2 flex items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={isBusy}
                      checked={item.done}
                      onChange={() => toggleChecklistItem(index)}
                      className="accent-[var(--accent-blue-bright)]"
                      aria-label={`Toggle checklist item: ${item.text}`}
                    />
                    <span className={item.done ? 'text-sm text-[var(--text-muted)] line-through' : 'text-sm text-[var(--text-primary)]'}>
                      {item.text}
                    </span>
                  </div>
                ))}
                <Textarea
                  disabled={isBusy}
                  autoGrow
                  className="mt-2 min-h-[96px] max-h-[240px] w-full bg-transparent font-[var(--font-mono)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                  placeholder="- [ ] Add list item"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  rows={4}
                  aria-label="Checklist source"
                />
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4">
          <div className="mb-4 flex w-fit items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 py-2">
            <div className="relative">
              <button
                type="button"
                className="flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-3)]"
                style={{ background: `var(--capture-color-${colorKey})` }}
                onClick={() => setShowColorPicker(!showColorPicker)}
                disabled={isBusy}
                title="Color"
                aria-label="Choose capture color"
              >
                C
              </button>
              {showColorPicker ? (
                <div className="absolute bottom-full left-0 mb-2 flex gap-1 rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--glow-panel)]">
                  {COLOR_KEYS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className="h-5 w-5 rounded-full"
                      style={{ background: `var(--capture-color-${key})`, outline: colorKey === key ? '2px solid var(--text-primary)' : 'none' }}
                      onClick={() => {
                        setColorKey(key)
                        setShowColorPicker(false)
                      }}
                      disabled={isBusy}
                      aria-label={`Set color ${key}`}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            <button
              type="button"
              className="flex h-6 items-center justify-center rounded-full px-2 text-xs hover:bg-[var(--bg-surface-3)]"
              style={{ color: isPinned ? 'var(--accent-blue-bright)' : 'var(--text-muted)' }}
              onClick={() => setIsPinned(!isPinned)}
              disabled={isBusy}
              title={isPinned ? 'Unpin' : 'Pin'}
              aria-label={isPinned ? 'Unpin capture' : 'Pin capture'}
            >
              {isPinned ? 'Pinned' : 'Pin'}
            </button>

            <div className="relative">
              <button
                type="button"
                className="flex h-6 items-center justify-center rounded-full px-2 text-xs hover:bg-[var(--bg-surface-3)]"
                style={{ color: reminderAt ? 'var(--text-primary)' : 'var(--text-muted)' }}
                onClick={() => setShowReminderPicker(!showReminderPicker)}
                disabled={isBusy}
                title="Reminder"
                aria-label="Set reminder"
              >
                Reminder
              </button>
              {showReminderPicker ? (
                <div className="absolute bottom-full left-0 mb-2 rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--glow-panel)]">
                  <input
                    type="datetime-local"
                    value={reminderAt || ''}
                    onChange={(event) => setReminderAt(event.target.value || null)}
                    disabled={isBusy}
                    className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-primary)]"
                    aria-label="Reminder date and time"
                  />
                </div>
              ) : null}
            </div>
          </div>

          {!capture.is_triaged ? (
            <div className="mb-4 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold ${
                    triageTarget === 'page'
                      ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                      : 'border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)]'
                  }`}
                  onClick={() => {
                    setTriageTarget('page')
                    setTriageCollectionId('')
                    setError(null)
                  }}
                  disabled={isBusy}
                >
                  Page
                </button>
                <button
                  type="button"
                  className={`rounded-[var(--radius-pill)] px-3 py-1.5 text-xs font-semibold ${
                    triageTarget === 'quest'
                      ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]'
                      : 'border border-[var(--border-default)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)]'
                  }`}
                  onClick={() => {
                    setTriageTarget('quest')
                    setTriageFolderId('')
                    setError(null)
                  }}
                  disabled={isBusy}
                >
                  Quest
                </button>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-xs text-[var(--text-secondary)]">
                  Vault
                  <select
                    className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)]"
                    value={triageVaultId}
                    onChange={(event) => {
                      setTriageVaultId(event.target.value)
                      setTriageFolderId('')
                      setTriageCollectionId('')
                      setError(null)
                    }}
                    disabled={isBusy}
                  >
                    <option value="">Select vault</option>
                    {vaults
                      .filter((vault) => !vault.is_deleted)
                      .map((vault) => (
                        <option key={vault.id} value={vault.id}>
                          {vault.name}
                        </option>
                      ))}
                  </select>
                </label>

                {triageTarget === 'page' ? (
                  <label className="text-xs text-[var(--text-secondary)]">
                    Folder
                    <select
                      className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)]"
                      value={triageFolderId}
                      onChange={(event) => {
                        setTriageFolderId(event.target.value)
                        setError(null)
                      }}
                      disabled={isBusy}
                    >
                      <option value="">Unfiled</option>
                      {folderOptions.map((folder) => (
                        <option key={folder.id} value={folder.id}>
                          {folder.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <label className="text-xs text-[var(--text-secondary)]">
                    Collection
                    <select
                      className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--bg-surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)]"
                      value={triageCollectionId}
                      onChange={(event) => {
                        setTriageCollectionId(event.target.value)
                        setError(null)
                      }}
                      disabled={isBusy}
                    >
                      <option value="">No collection</option>
                      {collectionOptions.map((collection) => (
                        <option key={collection.id} value={collection.id}>
                          {collection.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <button
                type="button"
                className="mt-3 rounded-[var(--radius-pill)] border border-[var(--accent-blue-bright)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-3)] disabled:opacity-60"
                disabled={isBusy || !triageVaultId}
                onClick={() => void handleTriage()}
              >
                {isTriaging ? 'Filing...' : `File as ${triageTarget === 'page' ? 'Page' : 'Quest'}`}
              </button>
            </div>
          ) : null}

          {error ? (
            <p className="mb-3 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-3 py-2 text-xs text-[var(--color-danger)]">
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-between">
            <button
              onClick={() => setIsDeleteConfirmOpen(true)}
              className="rounded-[var(--radius-pill)] px-4 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--color-danger)]"
              disabled={isBusy}
            >
              Delete
            </button>
            <button
              onClick={() => void handleSave()}
              disabled={isBusy}
              className="rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-6 py-2 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--glow-blue)] hover:bg-[var(--accent-blue-mid)] disabled:opacity-60"
            >
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </div>

      {isDeleteConfirmOpen && (
        <ConfirmDialog
          title={`Delete "${deleteTitle}"?`}
          body="This Q Card will be moved out of your active capture grid."
          confirmLabel="Delete"
          isDanger
          isBusy={isSaving}
          onCancel={() => setIsDeleteConfirmOpen(false)}
          onConfirm={() => void handleDelete()}
        />
      )}
    </div>
  )
}
