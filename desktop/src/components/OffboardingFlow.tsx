import React, { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../store/authStore'

type Props = {
  open: boolean
  onClose: () => void
}

type Step = 'export' | 'survey' | 'sad-face' | 'confirm'

const SURVEY_OPTIONS = [
  'Switching to another app',
  'Missing features I need',
  'Too complex to use',
  'Technical problems',
  'Personal reasons',
] as const

export default function OffboardingFlow({ open, onClose }: Props) {
  const navigate = useNavigate()
  const [step, setStep] = useState<Step>('export')

  // Step 1 state
  const [exportAttempted, setExportAttempted] = useState(false)
  const [exportComingSoon, setExportComingSoon] = useState(false)
  const [exportPath, setExportPath] = useState<string | null>(null)
  const [isExporting, setIsExporting] = useState(false)

  // Step 2 state
  const [selectedReason, setSelectedReason] = useState<string>('')
  const [elaboration, setElaboration] = useState('')

  // Step 3 state
  const [confirmText, setConfirmText] = useState('')
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  // Reset state when modal opens/closes
  useEffect(() => {
    if (open) {
      setStep('export')
      setExportAttempted(false)
      setExportComingSoon(false)
      setExportPath(null)
      setIsExporting(false)
      setSelectedReason('')
      setElaboration('')
      setConfirmText('')
      setIsDeleting(false)
      setDeleteError('')
    }
  }, [open])

  // Sad-face auto-advance
  useEffect(() => {
    if (step === 'sad-face') {
      const timer = setTimeout(() => setStep('confirm'), 1500)
      return () => clearTimeout(timer)
    }
  }, [step])

  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement as HTMLElement | null
      requestAnimationFrame(() => {
        dialogRef.current?.focus()
      })
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus()
      previousFocusRef.current = null
    }
  }, [open])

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
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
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
    [onClose]
  )

  if (!open) return null

  const handleExportClick = async () => {
    setIsExporting(true)
    try {
      const result = await invoke<{ path: string; status: string }>('export_user_data')
      setExportPath(result.path)
      setExportComingSoon(false)
      setExportAttempted(true)
    } catch {
      setExportComingSoon(true)
      setExportAttempted(true)
    } finally {
      setIsExporting(false)
    }
  }

  const handleSurveySubmit = () => {
    // Fire-and-forget survey POST
    try {
      void invoke('submit_exit_survey_remote', { reason: selectedReason, elaboration })
    } catch {
      // Ignore errors — fire-and-forget
    }
    setStep('sad-face')
  }

  const handleDeleteAccount = async () => {
    setIsDeleting(true)
    setDeleteError('')
    try {
      await invoke('delete_account_route')
      await invoke('reset_local_app_state')
      useAuthStore.getState().logout()
      navigate('/login', { replace: true })
    } catch (err) {
      setDeleteError(String(err))
      setIsDeleting(false)
    }
  }

  return (
    <>
      <style>{`
        @keyframes sad-pulse {
          0%   { opacity: 0; transform: scale(0.6); }
          60%  { opacity: 1; transform: scale(1.05); }
          100% { opacity: 1; transform: scale(1); }
        }
        .animate-sad-pulse { animation: sad-pulse 0.6s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
      `}</style>

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Account deletion"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 70,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'color-mix(in srgb, var(--bg-void) 70%, transparent)',
          backdropFilter: 'blur(6px)',
          outline: 'none',
        }}
      >
        <div
          style={{
            maxWidth: 480,
            width: '100%',
            background: 'var(--bg-surface-1)',
            border: '1px solid var(--border-panel)',
            borderRadius: 'var(--radius-lg)',
            padding: 32,
          }}
        >
          {/* ── Step 1: Export ── */}
          {step === 'export' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: 0 }}>
                Before you go — export your data
              </h2>
              <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: 0 }}>
                Download a full JSON backup of your vaults, pages, and quests.
              </p>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button
                  onClick={handleExportClick}
                  disabled={isExporting}
                  style={{
                    background: 'var(--bg-surface-2)',
                    border: '1px solid var(--border-panel)',
                    borderRadius: 'var(--radius-md)',
                    color: 'var(--text-primary)',
                    padding: '10px 18px',
                    cursor: isExporting ? 'not-allowed' : 'pointer',
                    fontSize: 14,
                    opacity: isExporting ? 0.7 : 1,
                  }}
                >
                  {isExporting ? '⏳ Exporting…' : '📥 Download Export'}
                </button>
                {exportAttempted && (
                  <span style={{ color: exportComingSoon ? 'var(--color-warning)' : 'var(--color-success)', fontSize: 12 }}>
                    {exportComingSoon ? '⚠ Export failed — try again' : '✓ Exported successfully'}
                  </span>
                )}
              </div>
              {exportPath && (
                <p style={{ color: 'var(--text-muted)', fontSize: 12, margin: 0, wordBreak: 'break-all' }}>
                  Saved to: {exportPath}
                </p>
              )}

              <span
                onClick={() => {
                  setExportAttempted(true)
                }}
                style={{
                  color: 'var(--text-muted)',
                  fontSize: 13,
                  cursor: 'pointer',
                  textDecoration: 'none',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.textDecoration = 'underline' }}
                onMouseLeave={(e) => { e.currentTarget.style.textDecoration = 'none' }}
              >
                Skip, I don't need a copy
              </span>

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
                <button
                  onClick={onClose}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                    fontSize: 14,
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={() => setStep('survey')}
                  style={{
                    background: 'var(--accent-blue-bright)',
                    border: 'none',
                    borderRadius: 'var(--radius-md)',
                    color: 'var(--text-on-accent)',
                    padding: '8px 20px',
                    cursor: 'pointer',
                    fontSize: 14,
                    fontWeight: 600,
                  }}
                >
                  Continue →
                </button>
              </div>
            </div>
          )}

          {/* ── Step 2: Survey ── */}
          {step === 'survey' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: 0 }}>
                Help us improve Synapse
              </h2>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {SURVEY_OPTIONS.map((option) => {
                  const selected = selectedReason === option
                  return (
                    <div
                      key={option}
                      onClick={() => setSelectedReason(option)}
                      style={{
                        background: selected
                          ? 'color-mix(in srgb, var(--accent-blue-mid) 15%, var(--bg-surface-2))'
                          : 'var(--bg-surface-2)',
                        border: `1px solid ${selected ? 'var(--border-input)' : 'var(--border-subtle)'}`,
                        borderRadius: 'var(--radius-md)',
                        padding: '10px 14px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {/* Custom radio circle */}
                      <div
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: '50%',
                          border: '1.5px solid var(--border-input)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {selected && (
                          <div
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: '50%',
                              background: 'var(--accent-blue-bright)',
                            }}
                          />
                        )}
                      </div>
                      <span style={{ color: 'var(--text-primary)', fontSize: 14 }}>{option}</span>
                    </div>
                  )
                })}
              </div>

              <textarea
                placeholder="Anything else? (optional)"
                value={elaboration}
                onChange={(e) => setElaboration(e.target.value)}
                rows={4}
                style={{
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-input)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--text-primary)',
                  padding: '10px 14px',
                  fontSize: 14,
                  resize: 'vertical',
                  fontFamily: 'var(--font-ui)',
                  outline: 'none',
                }}
              />

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
                <button
                  onClick={() => setStep('export')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                    fontSize: 14,
                  }}
                >
                  ← Back
                </button>
                <button
                  onClick={handleSurveySubmit}
                  style={{
                    background: 'var(--accent-blue-bright)',
                    border: 'none',
                    borderRadius: 'var(--radius-md)',
                    color: 'var(--text-on-accent)',
                    padding: '8px 20px',
                    cursor: 'pointer',
                    fontSize: 14,
                    fontWeight: 600,
                  }}
                >
                  Continue →
                </button>
              </div>
            </div>
          )}

          {/* ── Sad-Face Interstitial ── */}
          {step === 'sad-face' && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, height: 200 }}>
              <div
                className="animate-sad-pulse"
                style={{
                  width: 64, height: 64,
                  borderRadius: '50%',
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 32,
                }}
              >
                😢
              </div>
              <p style={{ color: 'var(--text-muted)', fontSize: 14, margin: 0 }}>
                We're sad to see you go.
              </p>
            </div>
          )}

          {/* ── Step 3: Final Confirmation ── */}
          {step === 'confirm' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <h2 style={{ color: 'var(--color-danger)', fontSize: 20, fontWeight: 700, margin: 0 }}>
                This cannot be undone
              </h2>

              {/* Warning card */}
              <div
                style={{
                  border: '1px solid var(--color-danger)',
                  borderRadius: 'var(--radius-md)',
                  background: 'color-mix(in srgb, var(--color-danger) 8%, var(--bg-surface-2))',
                  padding: '14px 18px',
                }}
              >
                <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {[
                    'All cloud data (vaults, pages, quests, calendar events)',
                    'AI conversation history',
                    'Your account credentials',
                  ].map((item) => (
                    <li key={item} style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <span style={{ color: 'var(--color-danger)', fontWeight: 700 }}>•</span>
                      <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Text challenge */}
              <div>
                <label style={{ color: 'var(--text-muted)', fontSize: 12, display: 'block', marginBottom: 6 }}>
                  Type DELETE to confirm
                </label>
                <input
                  type="text"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  style={{
                    width: '100%',
                    border: '1px solid var(--border-input)',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-surface-2)',
                    color: 'var(--text-primary)',
                    padding: '8px 12px',
                    fontSize: 14,
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              {/* Delete button */}
              <button
                onClick={handleDeleteAccount}
                disabled={confirmText !== 'DELETE' || isDeleting}
                style={{
                  background: 'var(--color-danger)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-md)',
                  border: 'none',
                  padding: '10px 20px',
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: (confirmText !== 'DELETE' || isDeleting) ? 'not-allowed' : 'pointer',
                  opacity: (confirmText !== 'DELETE' || isDeleting) ? 0.4 : 1,
                  transition: 'opacity 0.15s ease',
                }}
              >
                {isDeleting ? 'Deleting…' : 'Permanently Delete Account'}
              </button>

              {/* Inline error */}
              {deleteError && (
                <p style={{ color: 'var(--color-danger)', fontSize: 13, margin: 0 }}>
                  {deleteError}
                </p>
              )}

              {/* Cancel link */}
              <div style={{ textAlign: 'center' }}>
                <span
                  onClick={onClose}
                  style={{
                    color: 'var(--text-muted)',
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  Cancel — keep my account
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
