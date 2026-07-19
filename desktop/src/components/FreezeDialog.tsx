import { useCallback, useEffect, useRef, useState } from 'react'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'

type FreezeDialogProps = {
  pageId: string
  onClose: () => void
}

export default function FreezeDialog({ pageId, onClose }: FreezeDialogProps) {
  const createPageVersion = useTagStore((state) => state.createPageVersion)
  const blocks = useWorkspaceStore((state) => state.blocks)
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [tagInput, setTagInput] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isTagInputOpen, setIsTagInputOpen] = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null
    requestAnimationFrame(() => {
      dialogRef.current?.focus()
    })
    return () => {
      if (previousFocusRef.current) {
        previousFocusRef.current.focus()
        previousFocusRef.current = null
      }
    }
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        return
      }

      if (e.key === 'Tab') {
        const dialog = dialogRef.current
        if (!dialog) return

        const focusableElements = dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
        if (focusableElements.length === 0) {
          e.preventDefault()
          return
        }

        const firstFocusable = focusableElements[0]
        const lastFocusable = focusableElements[focusableElements.length - 1]

        if (e.shiftKey) {
          if (document.activeElement === firstFocusable) {
            e.preventDefault()
            lastFocusable.focus()
          }
        } else {
          if (document.activeElement === lastFocusable) {
            e.preventDefault()
            firstFocusable.focus()
          }
        }
      }
    },
    [onClose],
  )

  const handleFreeze = async () => {
    setIsSubmitting(true)
    try {
      const snapshot = JSON.stringify(
        blocks.filter((b) => b.page_id === pageId && !b.is_deleted)
      )
      await createPageVersion(pageId, title || 'Snapshot', snapshot, 'user')
      onClose()
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--bg-void)]/60 backdrop-blur-[4px]"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="freeze-dialog-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className="w-[500px] rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-6 shadow-[var(--glow-panel)] outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2
            id="freeze-dialog-title"
            className="font-ui text-lg font-bold text-[var(--text-primary)]"
          >
            Freeze
          </h2>
          <button
            aria-label="Close freeze dialog"
            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="mb-4 flex flex-col gap-3">
          <input
            type="text"
            aria-label="Version title"
            placeholder="Enter Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-4 py-2 font-ui text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          />
          <textarea
            aria-label="Version message"
            placeholder="Enter Message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={4}
            className="w-full resize-y rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-4 py-3 font-ui text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between mt-2">
          <div className="flex flex-col gap-2 relative">
            <button
              aria-label="Add tags"
              aria-expanded={isTagInputOpen}
              aria-haspopup="true"
              onClick={() => setIsTagInputOpen(!isTagInputOpen)}
              className="flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-4 py-1.5 text-sm text-[var(--text-primary)] hover:opacity-90"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
                <line x1="7" y1="7" x2="7.01" y2="7"></line>
              </svg>
              Tags
            </button>
            {isTagInputOpen && (
              <input
                type="text"
                aria-label="Tag names, comma separated"
                placeholder="tag1, tag2..."
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                className="absolute top-10 left-0 w-48 rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-1.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-blue-bright)] focus:outline-none"
              />
            )}
          </div>

          <button
            aria-label={isSubmitting ? 'Saving version…' : 'Save version'}
            onClick={() => void handleFreeze()}
            disabled={isSubmitting}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-[var(--text-primary)] shadow-[var(--glow-blue)] transition-transform hover:scale-105 active:scale-95 disabled:opacity-70 disabled:hover:scale-100"
          >
            {isSubmitting ? (
              <span className="text-xl" aria-hidden="true">⏳</span>
            ) : (
              <span className="text-xl font-bold" aria-hidden="true">✓</span>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
