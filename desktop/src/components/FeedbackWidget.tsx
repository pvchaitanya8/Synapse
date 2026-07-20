import { invoke } from '@tauri-apps/api/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { submitFeedback } from '../api/client'
import { useToast } from './ui/toastContext'

type SeverityLevel = 'minor' | 'annoying' | 'broken'
type FeedbackType = 'bug' | 'suggestion' | 'praise' | 'other'

const TYPE_LABELS: Record<FeedbackType, string> = {
  bug: 'Bug',
  suggestion: 'Suggestion',
  praise: 'Praise',
  other: 'Other',
}

export default function FeedbackWidget() {
  const [isOpen, setIsOpen] = useState(false)
  const [feedbackType, setFeedbackType] = useState<FeedbackType>('bug')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [severity, setSeverity] = useState<SeverityLevel>('minor')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [appVersion, setAppVersion] = useState<string>('0.1.0')

  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const { toast } = useToast()

  useEffect(() => {
    invoke<string>('get_app_version')
      .then((v) => setAppVersion(v))
      .catch(() => { /* silently use default */ })
  }, [])

  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null
      requestAnimationFrame(() => { dialogRef.current?.focus() })
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus()
      previousFocusRef.current = null
    }
  }, [isOpen])

  const resetForm = useCallback(() => {
    setFeedbackType('bug')
    setTitle('')
    setDescription('')
    setSeverity('minor')
  }, [])

  const handleClose = useCallback(() => {
    setIsOpen(false)
    resetForm()
  }, [resetForm])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        handleClose()
        return
      }
      if (e.key === 'Tab') {
        const dialog = dialogRef.current
        if (!dialog) return
        const focusable = dialog.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
        if (focusable.length === 0) { e.preventDefault(); return }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (e.shiftKey) {
          if (document.activeElement === first) { e.preventDefault(); last.focus() }
        } else {
          if (document.activeElement === last) { e.preventDefault(); first.focus() }
        }
      }
    },
    [handleClose]
  )

  const handleSubmit = async () => {
    if (!title.trim()) return
    setIsSubmitting(true)
    try {
      const effectiveSeverity = feedbackType === 'bug' ? severity : feedbackType
      await submitFeedback({
        severity: effectiveSeverity,
        title: title.trim().slice(0, 200),
        body: description.trim() || undefined,
        screen: window.location.hash || undefined,
        appVersion,
        platform: 'desktop',
      })
      toast('Feedback sent — thank you!', 'success')
      handleClose()
    } catch {
      toast('Failed to send feedback. Please try again.', 'error')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <>
      {/* Floating action button */}
      <button
        onClick={() => setIsOpen(true)}
        aria-label="Send feedback"
        title="Send feedback"
        style={{
          position: 'fixed',
          bottom: 88,
          right: 24,
          zIndex: 55,
          width: 44,
          height: 44,
          borderRadius: '50%',
          background: 'var(--bg-surface-2)',
          border: '1px solid var(--border-panel)',
          color: 'var(--text-secondary)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 18,
          boxShadow: 'var(--glow-panel)',
          transition: 'background 0.15s ease, color 0.15s ease',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = 'var(--bg-surface-3)'
          e.currentTarget.style.color = 'var(--text-primary)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'var(--bg-surface-2)'
          e.currentTarget.style.color = 'var(--text-secondary)'
        }}
      >
        💬
      </button>

      {/* Modal overlay */}
      {isOpen && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) handleClose() }}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 70,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'color-mix(in srgb, var(--bg-void) 60%, transparent)',
            backdropFilter: 'blur(4px)',
          }}
          role="presentation"
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="feedback-title"
            tabIndex={-1}
            onKeyDown={handleKeyDown}
            style={{
              width: '100%',
              maxWidth: 480,
              background: 'var(--bg-surface-1)',
              border: '1px solid var(--border-panel)',
              borderRadius: 'var(--radius-lg)',
              padding: 28,
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              outline: 'none',
              boxShadow: 'var(--glow-panel)',
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2
                id="feedback-title"
                style={{ color: 'var(--text-primary)', fontSize: 18, fontWeight: 600, margin: 0 }}
              >
                Send Feedback
              </h2>
              <button
                onClick={handleClose}
                aria-label="Close feedback dialog"
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  fontSize: 18,
                  lineHeight: 1,
                  padding: 4,
                }}
              >
                ✕
              </button>
            </div>

            {/* Type dropdown */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label
                htmlFor="feedback-type"
                style={{ color: 'var(--text-muted)', fontSize: 12 }}
              >
                Type
              </label>
              <select
                id="feedback-type"
                value={feedbackType}
                onChange={(e) => setFeedbackType(e.target.value as FeedbackType)}
                style={{
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-input)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-primary)',
                  fontSize: 14,
                  padding: '8px 12px',
                  outline: 'none',
                  cursor: 'pointer',
                }}
              >
                {(Object.keys(TYPE_LABELS) as FeedbackType[]).map((t) => (
                  <option key={t} value={t}>{TYPE_LABELS[t]}</option>
                ))}
              </select>
            </div>

            {/* Title */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label
                htmlFor="feedback-title-input"
                style={{ color: 'var(--text-muted)', fontSize: 12 }}
              >
                Title <span style={{ color: 'var(--color-danger)' }}>*</span>
              </label>
              <input
                id="feedback-title-input"
                type="text"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Brief summary..."
                style={{
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-input)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-primary)',
                  fontSize: 14,
                  padding: '8px 12px',
                  outline: 'none',
                  width: '100%',
                  boxSizing: 'border-box',
                }}
                onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent-blue-bright)' }}
                onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--border-input)' }}
              />
            </div>

            {/* Description */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label
                htmlFor="feedback-body"
                style={{ color: 'var(--text-muted)', fontSize: 12 }}
              >
                Description <span style={{ color: 'var(--text-muted)' }}>(optional)</span>
              </label>
              <textarea
                id="feedback-body"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="More details..."
                rows={4}
                style={{
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-input)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-primary)',
                  fontSize: 14,
                  padding: '8px 12px',
                  outline: 'none',
                  resize: 'vertical',
                  fontFamily: 'var(--font-ui)',
                }}
                onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent-blue-bright)' }}
                onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--border-input)' }}
              />
            </div>

            {/* Severity — only for bugs */}
            {feedbackType === 'bug' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Severity</span>
                <div style={{ display: 'flex', gap: 12 }}>
                  {(['minor', 'annoying', 'broken'] as SeverityLevel[]).map((level) => (
                    <label
                      key={level}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        cursor: 'pointer',
                        color: 'var(--text-secondary)',
                        fontSize: 13,
                        userSelect: 'none',
                      }}
                    >
                      <input
                        type="radio"
                        name="severity"
                        value={level}
                        checked={severity === level}
                        onChange={() => setSeverity(level)}
                        style={{ accentColor: 'var(--accent-blue-bright)', cursor: 'pointer' }}
                      />
                      {level.charAt(0).toUpperCase() + level.slice(1)}
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 4 }}>
              <button
                onClick={handleClose}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  fontSize: 14,
                  padding: '8px 16px',
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => { void handleSubmit() }}
                disabled={!title.trim() || isSubmitting}
                style={{
                  background: 'var(--accent-blue-bright)',
                  border: 'none',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-on-accent)',
                  cursor: (!title.trim() || isSubmitting) ? 'not-allowed' : 'pointer',
                  fontSize: 14,
                  fontWeight: 600,
                  opacity: (!title.trim() || isSubmitting) ? 0.5 : 1,
                  padding: '8px 20px',
                  transition: 'opacity 0.15s ease',
                }}
              >
                {isSubmitting ? 'Sending…' : 'Send →'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
