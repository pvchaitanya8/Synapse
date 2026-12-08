import { useMemo, useRef } from 'react'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { CloseIcon, SparklesIcon } from './icons'

export interface ReviewCitationSource {
  entity_type: 'page' | 'block' | 'capture' | 'q_card' | 'quest' | 'calendar_event' | 'canvas_node'
  entity_id: string
  range?: {
    start: number
    end: number
  }
  label?: string
}

export interface ReviewProposedField {
  label: string
  value: string | number | boolean | null
}

export interface ReviewSurfaceProps {
  isOpen: boolean
  targetModule: string
  entityType: string
  title?: string
  proposedFields: ReviewProposedField[]
  sourceContent?: string
  citations?: ReviewCitationSource[]
  confirmLabel?: string
  cancelLabel?: string
  isConfirming?: boolean
  onConfirm: () => void
  onCancel: () => void
}

function formatValue(value: ReviewProposedField['value']): string {
  if (value === null) return 'None'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}

export default function ReviewSurface({
  isOpen,
  targetModule,
  entityType,
  title = 'Review Synix Draft',
  proposedFields,
  sourceContent,
  citations = [],
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  isConfirming = false,
  onConfirm,
  onCancel,
}: ReviewSurfaceProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)

  useFocusTrap(dialogRef, {
    active: isOpen,
    onEscape: onCancel,
    initialFocusRef: cancelButtonRef,
  })

  const hasSourceContext = Boolean(sourceContent?.trim()) || citations.length > 0
  const fieldRows = useMemo(
    () => proposedFields.filter((field) => field.label.trim()),
    [proposedFields],
  )

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-[color-mix(in_oklab,var(--bg-void)_72%,transparent)] p-4"
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-surface-title"
        aria-describedby="review-surface-summary"
        tabIndex={-1}
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent-surface)] text-[var(--accent-blue-bright)]">
              <SparklesIcon size={18} />
            </span>
            <div className="min-w-0">
              <h2 id="review-surface-title" className="font-ui text-lg font-semibold text-[var(--text-primary)]">
                {title}
              </h2>
              <p id="review-surface-summary" className="mt-1 text-sm text-[var(--text-secondary)]">
                Synix wants to write a {entityType} in {targetModule}. Review the proposed fields before anything is saved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close review"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <section aria-labelledby="review-fields-title">
            <h3 id="review-fields-title" className="font-mono text-xs uppercase tracking-[0.12em] text-[var(--text-muted)]">
              Proposed Fields
            </h3>
            {fieldRows.length === 0 ? (
              <p className="mt-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-3 text-sm text-[var(--text-muted)]">
                No field changes were provided.
              </p>
            ) : (
              <dl className="mt-3 divide-y divide-[var(--border-subtle)] overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)]">
                {fieldRows.map((field) => (
                  <div key={field.label} className="grid grid-cols-[160px_1fr] gap-4 px-3 py-3">
                    <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">{field.label}</dt>
                    <dd className="min-w-0 whitespace-pre-wrap text-sm text-[var(--text-primary)]">{formatValue(field.value)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          {hasSourceContext && (
            <section className="mt-5" aria-labelledby="review-source-title">
              <h3 id="review-source-title" className="font-mono text-xs uppercase tracking-[0.12em] text-[var(--text-muted)]">
                Source Context
              </h3>
              {sourceContent?.trim() && (
                <blockquote className="mt-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-3 text-sm leading-6 text-[var(--text-secondary)]">
                  {sourceContent}
                </blockquote>
              )}
              {citations.length > 0 && (
                <div className="mt-3 flex flex-col gap-2">
                  {citations.map((citation) => (
                    <div
                      key={`${citation.entity_type}-${citation.entity_id}-${citation.range?.start ?? 'all'}`}
                      className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-muted)]"
                    >
                      {citation.label ?? citation.entity_type} / {citation.entity_id}
                      {citation.range && ` / ${citation.range.start}-${citation.range.end}`}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        <div className="flex justify-end gap-3 border-t border-[var(--border-subtle)] px-5 py-4">
          <button
            ref={cancelButtonRef}
            type="button"
            className="rounded-[var(--radius-md)] px-4 py-2 text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)] disabled:opacity-60"
            onClick={onCancel}
            disabled={isConfirming}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="rounded-[var(--radius-md)] bg-[var(--accent-blue-bright)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] transition-opacity hover:opacity-90 disabled:opacity-60"
            onClick={onConfirm}
            disabled={isConfirming}
          >
            {isConfirming ? 'Saving...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
