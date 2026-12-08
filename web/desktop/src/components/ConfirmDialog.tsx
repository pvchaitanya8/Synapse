import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { LoaderCircle } from './ui/icons'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { isActiveOverlayContent, useOverlayIsolation } from './ui/overlayIsolation'
import * as Dialog from '@radix-ui/react-dialog'
import { Button } from './ui/Button'

interface ConfirmDialogProps {
  title: string
  body: string
  confirmLabel: string
  cancelLabel?: string
  confirmationText?: string
  confirmationLabel?: string
  isDanger?: boolean
  isBusy?: boolean
  confirmDisabled?: boolean
  contentClassName?: string
  error?: string | null
  children?: ReactNode
  workspace?: boolean
  returnFocus?: HTMLElement | null
  resolveReturnFocus?: () => HTMLElement | null
  initialFocusRef?: RefObject<HTMLElement | null>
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
  confirmDisabled = false,
  contentClassName = '',
  error,
  children,
  workspace = false,
  returnFocus,
  resolveReturnFocus,
  initialFocusRef,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId()
  const bodyId = useId()
  const confirmationInputId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const { attach } = useOverlayIsolation(() => { if (!isBusy) onCancel() })
  const attachDialog = useCallback((node: HTMLDivElement | null) => {
    dialogRef.current = node
    attach(node)
  }, [attach])
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const previousWorkspaceFocus = useRef<HTMLElement | null>(null)
  const [confirmationInput, setConfirmationInput] = useState('')
  const requiresTypedConfirmation = confirmationText !== undefined
  const canConfirm = !requiresTypedConfirmation || confirmationInput === confirmationText

  useLayoutEffect(() => { if (isBusy) dialogRef.current?.focus() }, [isBusy])

  useFocusTrap(dialogRef, {
    active: !workspace,
    onEscape: () => { if (!isBusy) onCancel() },
    initialFocusRef: initialFocusRef ?? cancelButtonRef,
    returnFocus,
    resolveReturnFocus,
  })

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // A child dialog's portal still bubbles through its owning React form.
    event.stopPropagation()
    if (isBusy || confirmDisabled || !canConfirm) return
    onConfirm()
  }

  const content = (
    <div
      className="pointer-events-auto fixed inset-0 z-[var(--z-dialog)] flex items-center justify-center bg-[color-mix(in_oklab,var(--bg-void)_72%,transparent)] p-4"
      onClick={(event) => {
        event.stopPropagation()
        if (!isBusy) onCancel()
      }}
    >
      <DialogContent workspace={workspace} onOpen={() => {
        previousWorkspaceFocus.current = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
        const target = initialFocusRef?.current
        if (target && !target.matches(':disabled')) target.focus()
        else cancelButtonRef.current?.focus()
      }} onClose={() => {
        const previous = previousWorkspaceFocus.current
        requestAnimationFrame(() => {
          const destination = resolveReturnFocus ? resolveReturnFocus() : previous
          if (destination && document.contains(destination)) destination.focus()
        })
      }} onEscape={() => { if (!isBusy && isActiveOverlayContent(dialogRef.current)) onCancel() }}>
      <div
        ref={attachDialog}
        role="dialog"
        aria-modal="true"
        aria-busy={isBusy}
        {...(workspace ? {} : { 'aria-labelledby': titleId, 'aria-describedby': bodyId })}
        tabIndex={-1}
        className={`w-full max-w-md max-h-[calc(100%-2rem)] overflow-y-auto rounded-[var(--radius-lg)] [border:var(--border-panel)] bg-[var(--bg-surface-1)] p-5 shadow-[var(--glow-panel)] outline-none ${contentClassName}`.trim()}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {workspace ? <Dialog.Title className="font-ui text-lg font-semibold text-[var(--text-primary)]">{title}</Dialog.Title>
          : <h2 id={titleId} className="font-ui text-lg font-semibold text-[var(--text-primary)]">{title}</h2>}
        {workspace ? <Dialog.Description className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">{body}</Dialog.Description>
          : <p id={bodyId} className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">{body}</p>}

        <form noValidate className="mt-5 flex flex-col gap-5" onSubmit={handleSubmit}>
          {children}
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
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

          <div className="flex flex-wrap justify-end gap-3">
            <Button
              ref={cancelButtonRef}
              type="button"
              variant="ghost"
              className="w-full min-w-0 max-w-full sm:w-auto min-h-[var(--touch-control-size)]"
              onClick={onCancel}
              disabled={isBusy}
            >
              {cancelLabel}
            </Button>
            <Button
              type="submit"
              variant={isDanger ? 'danger' : 'primary'}
              aria-label={confirmLabel}
              aria-busy={isBusy}
              className="relative w-full min-w-0 max-w-full sm:w-auto min-h-[var(--touch-control-size)]"
              disabled={isBusy || confirmDisabled || !canConfirm}
            >
              <span className={isBusy ? 'invisible' : undefined}>{confirmLabel}</span>
              {isBusy && <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center"><LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" /></span>}
            </Button>
          </div>
        </form>
      </div>
      </DialogContent>
    </div>
  )
  return workspace ? <Dialog.Root open onOpenChange={open => { if (!open && !isBusy) onCancel() }}><Dialog.Portal>{content}</Dialog.Portal></Dialog.Root> : content
}

function DialogContent({ workspace, children, onOpen, onClose, onEscape }: {
  workspace: boolean; children: ReactNode; onOpen: () => void; onClose: () => void; onEscape: () => void
}) {
  if (!workspace) return children
  // Radix's scope stack pauses underlying modal editors without remounting their fields.
  return <Dialog.Content asChild onOpenAutoFocus={event => { event.preventDefault(); onOpen() }} onCloseAutoFocus={event => { event.preventDefault(); onClose() }}
    onEscapeKeyDown={event => { event.preventDefault(); onEscape() }} onInteractOutside={event => event.preventDefault()}>{children}</Dialog.Content>
}
