import { useCallback, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useCaptureStore } from '../store/captureStore'
import { useFocusTrap } from '../hooks/useFocusTrap'

const MODES = [
  { id: 'text', label: 'T', title: 'Text' },
  { id: 'checklist', label: 'C', title: 'Checklist' },
] as const

type CaptureMode = typeof MODES[number]['id']

const COLOR_KEYS = ['default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink']

interface ChecklistItem {
  done: boolean
  text: string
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

export default function QuickCaptureOverlay() {
  const isOverlayOpen = useCaptureStore((state) => state.isOverlayOpen)
  const setOverlayOpen = useCaptureStore((state) => state.setOverlayOpen)
  const createCapture = useCaptureStore((state) => state.createCapture)

  const vaults = useWorkspaceStore((state) => state.vaults)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)

  const [mode, setMode] = useState<CaptureMode>('text')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [selectedVaultId, setSelectedVaultId] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [colorKey, setColorKey] = useState('default')
  const [isPinned, setIsPinned] = useState(false)
  const [reminderAt, setReminderAt] = useState<string | null>(null)
  const [showColorPicker, setShowColorPicker] = useState(false)
  const [showReminderPicker, setShowReminderPicker] = useState(false)
  const [willArchive, setWillArchive] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)

  const fallbackVaultId = useMemo(() => activeVaultId ?? vaults[0]?.id ?? '', [activeVaultId, vaults])
  const resolvedVaultId = selectedVaultId || fallbackVaultId

  const closeOverlay = useCallback(() => {
    setOverlayOpen(false)
    setTitle('')
    setBody('')
    setMode('text')
    setColorKey('default')
    setIsPinned(false)
    setReminderAt(null)
    setWillArchive(false)
    setShowColorPicker(false)
    setShowReminderPicker(false)
    setSaveError(null)
    setIsSaving(false)
  }, [setOverlayOpen])

  useFocusTrap(dialogRef, { active: isOverlayOpen, onEscape: closeOverlay })

  if (!isOverlayOpen) return null

  const activeVault = vaults.find((vault) => vault.id === activeVaultId)
  const isLocalVaultActive = activeVault?.vault_type === 'local'
  if (isLocalVaultActive) return null

  const handleSave = async () => {
    if (isSaving) return

    const trimmedTitle = title.trim()
    const trimmedBody = body.trim()
    if (!trimmedTitle && !trimmedBody) {
      closeOverlay()
      return
    }

    setIsSaving(true)
    setSaveError(null)
    try {
      const persistedBody =
        mode === 'checklist' && trimmedBody
          ? serializeChecklist(parseChecklist(trimmedBody))
          : trimmedBody

      await createCapture(trimmedTitle, persistedBody, 'hotkey', resolvedVaultId || null, {
        kind: mode,
        color: colorKey,
        isPinned,
        reminderAt,
        isDeleted: willArchive,
      })

      let permissionGranted = await isPermissionGranted()
      if (!permissionGranted) {
        const permission = await requestPermission()
        permissionGranted = permission === 'granted'
      }
      if (permissionGranted) {
        sendNotification({
          title: 'Captured',
          body: trimmedTitle || 'Untitled capture',
        })
      }
      closeOverlay()
    } catch (error) {
      setSaveError(String(error))
      setIsSaving(false)
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void handleSave()
  }

  const onBodyKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void handleSave()
    }
  }

  const toggleChecklistItem = (index: number) => {
    const items = parseChecklist(body)
    const item = items[index]
    if (!item) return

    item.done = !item.done
    setBody(serializeChecklist(items))
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Quick capture"
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[color-mix(in_srgb,var(--bg-void)_60%,transparent)] p-4 outline-none"
    >
      <form
        className="w-full max-w-xl rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-4 shadow-2xl backdrop-blur-lg"
        style={{ background: `var(--capture-color-${colorKey})` }}
        onSubmit={onSubmit}
      >
        <div className="mb-4 flex items-center gap-2" role="group" aria-label="Capture type">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.title}
              aria-pressed={mode === item.id}
              title={item.title}
              onClick={() => setMode(item.id)}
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

        <input
          aria-label="Capture title"
          className="mb-2 w-full bg-transparent px-3 py-2 text-lg font-semibold text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Title"
          value={title}
        />

        <div className="mb-4 min-h-[120px]">
          {mode === 'text' && (
            <textarea
              className="max-h-[320px] min-h-[120px] w-full resize-none rounded-[var(--radius-md)] bg-transparent px-3 py-2 font-[var(--font-mono)] text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              placeholder="Take a note..."
              value={body}
              onChange={(event) => {
                setBody(event.target.value)
                event.target.style.height = 'auto'
                event.target.style.height = `${Math.min(event.target.scrollHeight, 320)}px`
              }}
              onKeyDown={onBodyKeyDown}
            />
          )}

          {mode === 'checklist' && (
            <div className="px-3 py-2">
              {parseChecklist(body).map((item, index) => (
                <div key={`${item.text}-${index}`} className="mb-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() => toggleChecklistItem(index)}
                    className="accent-[var(--accent-blue-bright)]"
                    aria-label={`Toggle checklist item: ${item.text}`}
                  />
                  <span className={`text-sm ${item.done ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-primary)]'}`}>
                    {item.text}
                  </span>
                </div>
              ))}
              <textarea
                className="mt-2 w-full resize-none bg-transparent font-[var(--font-mono)] text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
                placeholder="- [ ] Add list item"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={4}
              />
            </div>
          )}

          {saveError ? (
            <p className="mt-3 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-3 py-2 text-xs text-[var(--color-danger)]">
              {saveError}
            </p>
          ) : null}
        </div>

        <div className="mb-4 flex w-fit items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface-2)] px-3 py-2">
          <div className="relative">
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-3)]"
              style={{ background: `var(--capture-color-${colorKey})` }}
              onClick={() => setShowColorPicker(!showColorPicker)}
              aria-label="Choose capture color"
              title="Color"
            >
              C
            </button>
            {showColorPicker && (
              <div className="absolute bottom-full left-0 mb-2 flex gap-1 rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--glow-panel)]">
                {COLOR_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-label={`Set color ${key}`}
                    className="h-5 w-5 rounded-full"
                    style={{ background: `var(--capture-color-${key})`, outline: colorKey === key ? '2px solid var(--text-primary)' : 'none' }}
                    onClick={() => {
                      setColorKey(key)
                      setShowColorPicker(false)
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--bg-surface-3)]"
            style={{ color: isPinned ? 'var(--accent-blue-bright)' : 'var(--text-muted)' }}
            onClick={() => setIsPinned(!isPinned)}
            aria-label={isPinned ? 'Unpin capture' : 'Pin capture'}
            title="Pin"
          >
            P
          </button>

          <div className="relative">
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--bg-surface-3)]"
              style={{ color: reminderAt ? 'var(--text-primary)' : 'var(--text-muted)' }}
              onClick={() => setShowReminderPicker(!showReminderPicker)}
              aria-label="Set reminder"
              title="Reminder"
            >
              R
            </button>
            {showReminderPicker && (
              <div className="absolute bottom-full left-0 mb-2 rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-2 shadow-[var(--glow-panel)]">
                <input
                  type="datetime-local"
                  aria-label="Reminder date and time"
                  value={reminderAt || ''}
                  onChange={(event) => setReminderAt(event.target.value)}
                  className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-xs text-[var(--text-primary)]"
                />
              </div>
            )}
          </div>

          <button
            type="button"
            className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-surface-3)]"
            onClick={() => setWillArchive(!willArchive)}
            style={{ opacity: willArchive ? 0.5 : 1 }}
            aria-label={willArchive ? 'Keep capture in inbox' : 'Archive capture after saving'}
            title="Archive"
          >
            A
          </button>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-4">
          <select
            className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-xs text-[var(--text-secondary)] outline-none focus:border-[var(--accent-blue-bright)]"
            value={resolvedVaultId}
            onChange={(event) => setSelectedVaultId(event.target.value)}
            aria-label="Capture vault"
          >
            <option value="">No vault</option>
            {vaults.map((vault) => (
              <option key={vault.id} value={vault.id}>
                {vault.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-2">
            <button
              className="rounded-[var(--radius-sm)] border border-[var(--border-input)] px-3 py-1.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--bg-surface-2)]"
              onClick={closeOverlay}
              type="button"
            >
              Cancel
            </button>
            <button
              className="rounded-[var(--radius-sm)] bg-[var(--accent-blue-bright)] px-4 py-1.5 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--glow-blue)] disabled:opacity-60"
              disabled={isSaving}
              type="submit"
            >
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
