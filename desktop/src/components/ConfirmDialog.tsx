import { useId, useRef, useState, type FormEvent } from 'react'
import { useFocusTrap } from '../hooks/useFocusTrap'

interface ConfirmDialogProps {
  title: string
  body: string
  confirmLabel: string
  cancelLabel?: string
  confirmationText?: string
  confirmationLabel?: string
  isDanger?: boolean
  isBusy?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel = 'Cancel',
  confirmationText,
  confirmationLabel,
  isDanger = false,
  isBusy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  const confirmationInputId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const [confirmationInput, setConfirmationInput] = useState('')
  const requiresTypedConfirmation = confirmationText !== undefined
  const canConfirm = !requiresTypedConfirmation || confirmationInput === confirmationText

  useFocusTrap(dialogRef, {
    active: true,
    onEscape: onCancel,
    initialFocusRef: cancelButtonRef,
  })

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isBusy || !canConfirm) return
    onConfirm()
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[color-mix(in_oklab,var(--bg-void)_72%,transparent)] p-4"
      onClick={(event) => {
        event.stopPropagation()
        onCancel()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        className="w-full max-w-md rounded-[var(--radius-lg)] [border:var(--border-panel)] bg-[var(--bg-surface-1)] p-5 shadow-[var(--glow-panel)] outline-none"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <h2 id={titleId} className="font-ui text-lg font-semibold text-[var(--text-primary)]">
          {title}
        </h2>
        <p id={bodyId} className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">
          {body}
        </p>

        <form className="mt-5 flex flex-col gap-5" onSubmit={handleSubmit}>
          {requiresTypedConfirmation && (
            <label className="flex flex-col gap-2 text-xs font-medium text-[var(--text-secondary)]" htmlFor={confirmationInputId}>
              <span>{confirmationLabel ?? 'Type the confirmation text to continue.'}</span>
              <strong className="select-none font-mono text-[var(--color-danger)]">{confirmationText}</strong>
              <input
                id={confirmationInputId}
                value={confirmationInput}
                onChange={(event) => setConfirmationInput(event.currentTarget.value)}
                disabled={isBusy}
                className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--color-danger)]"
                placeholder="Type confirmation"
                autoComplete="off"
              />
            </label>
          )}

          <div className="flex justify-end gap-3">
            <button
              ref={cancelButtonRef}
              type="button"
              className="rounded-[var(--radius-md)] px-4 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
              onClick={onCancel}
              disabled={isBusy}
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              className={`rounded-[var(--radius-md)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:opacity-60 ${
                isDanger ? 'bg-[var(--color-danger)]' : 'bg-[var(--accent-blue-bright)]'
              }`}
              disabled={isBusy || !canConfirm}
            >
              {isBusy ? 'Working...' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
