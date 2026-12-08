import { useEffect, useId, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { notifyNativeProtectionChanged } from '../platform/nativeProtection'
import { captureAuthPublicationFence } from '../store/authStore'

type PinStep = 'create' | 'confirm'

type Props = {
  onSetupComplete: () => void
}

export default function PinSetupScreen({ onSetupComplete }: Props) {
  const mounted = useRef(true)
  const submitted = useRef(false)
  const errorId = useId()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [step, setStep] = useState<PinStep>('create')
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const handleCreateSubmit = () => {
    if (pin.length !== 6) {
      setError('PIN must be exactly 6 digits')
      return
    }
    if (!/^\d+$/.test(pin)) {
      setError('PIN must contain only digits')
      return
    }
    setError(null)
    setStep('confirm')
  }

  const handleConfirmSubmit = async () => {
    if (submitted.current) return
    if (confirmPin !== pin) {
      setError('PINs do not match')
      setConfirmPin('')
      return
    }

    setIsSubmitting(true)
    submitted.current = true
    setError(null)
    const isCurrent = captureAuthPublicationFence()
    const submittedPin = pin
    setPin('')
    setConfirmPin('')

    try {
      // Use a default vault ID for initial crypto setup
      const defaultVaultId = `vault-${crypto.randomUUID()}`
      await invoke('init_crypto', { pin: submittedPin, vaultId: defaultVaultId })
      if (mounted.current && isCurrent()) onSetupComplete()
    } catch {
      if (mounted.current && isCurrent()) {
        setStep('create')
        setError('Protection could not be confirmed. Check saved protection before trying setup again.')
        notifyNativeProtectionChanged('pin-setup')
      }
    } finally {
      submitted.current = false
      if (mounted.current && isCurrent()) setIsSubmitting(false)
    }
  }

  const handleBack = () => {
    setStep('create')
    setConfirmPin('')
    setError(null)
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top,_var(--accent-surface),_var(--surface-0)_58%)] p-4">
      <section className="w-full max-w-md rounded-[var(--radius-xl)] border border-[var(--border-subtle)] bg-[color-mix(in_oklab,var(--surface-1)_84%,transparent)] p-8 text-center shadow-[0_24px_60px_-36px_var(--surface-0)] backdrop-blur">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-2)] text-2xl">
          🔐
        </div>

        <h2 className="text-2xl font-semibold text-[var(--text-primary)]">
          {step === 'create' ? 'Create Your PIN' : 'Confirm Your PIN'}
        </h2>

        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          {step === 'create'
            ? 'Choose a 6-digit PIN to encrypt your local data.'
            : 'Enter your PIN again to confirm.'}
        </p>

        {step === 'create' && (
          <p className="mt-2 rounded-[var(--radius-md)] bg-[var(--warning-surface)] px-3 py-2 text-xs font-medium text-[var(--warning)]">
            ⚠️ This PIN encrypts your local data. It cannot be recovered if lost.
          </p>
        )}

        <input
          aria-label={step === 'create' ? 'Create PIN' : 'Confirm PIN'}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          disabled={isSubmitting}
          type="password"
          maxLength={6}
          value={step === 'create' ? pin : confirmPin}
          onChange={(event) => {
            const value = event.target.value.replace(/\D/g, '')
            if (step === 'create') {
              setPin(value)
            } else {
              setConfirmPin(value)
            }
            if (error) {
              setError(null)
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              if (step === 'create' && pin.length === 6) {
                handleCreateSubmit()
              } else if (step === 'confirm' && confirmPin.length === 6) {
                void handleConfirmSubmit()
              }
            }
          }}
          className="mt-6 w-full rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-2)] px-4 py-2.5 text-center text-lg tracking-[0.5em] text-[var(--text-primary)] outline-none transition-colors duration-150 placeholder:tracking-normal placeholder:text-[var(--text-muted)] focus:border-[var(--border-focus)]"
          placeholder="••••••"
          autoFocus
        />

        <div className="mt-4 flex gap-3">
          {step === 'confirm' && (
            <button
              disabled={isSubmitting}
              onClick={handleBack}
              className="inline-flex flex-1 items-center justify-center rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-2)] px-4 py-2.5 text-sm font-semibold text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--surface-3)]"
            >
              Back
            </button>
          )}
          <button
            onClick={step === 'create' ? handleCreateSubmit : () => void handleConfirmSubmit()}
            disabled={
              (step === 'create' && pin.length !== 6) ||
              (step === 'confirm' && confirmPin.length !== 6) ||
              isSubmitting
            }
            className="inline-flex flex-1 items-center justify-center rounded-[var(--radius-md)] border border-transparent bg-[var(--accent)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition-colors transition-transform duration-150 hover:bg-[var(--accent-hover)] active:scale-[0.98] active:bg-[var(--accent-muted)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? 'Creating protection...' : step === 'create' ? 'Continue' : 'Set PIN'}
          </button>
        </div>

        {error ? (
          <p id={errorId} role="alert" className="mt-4 rounded-full bg-[var(--danger-surface)] px-3 py-1.5 text-sm font-medium text-[var(--danger)]">
            {error}
          </p>
        ) : null}

        <p className="mt-6 text-xs text-[var(--text-muted)]">
          Your PIN protects locally encrypted vaults and is never sent to any server.
        </p>
      </section>
    </main>
  )
}
