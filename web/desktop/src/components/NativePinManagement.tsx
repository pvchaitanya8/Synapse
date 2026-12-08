import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { captureAuthPublicationFence } from '../store/authStore'
import { notifyNativeProtectionChanged, readNativeProtection } from '../platform/nativeProtection'
import { Button } from './ui/Button'

export default function NativePinManagement() {
  const [oldPin, setOldPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const mounted = useRef(true)
  const pending = useRef(false)
  const errorId = useId()
  const helpId = useId()
  const inputIds = [useId(), useId(), useId()]
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const valid = oldPin.length > 0 && /^\d{6}$/.test(newPin) && newPin === confirmation

  const change = async (event: FormEvent) => {
    event.preventDefault()
    if (pending.current || !valid) return
    pending.current = true; setBusy(true); setError(null); setStatus(null)
    const current = captureAuthPublicationFence()
    const request = { oldPin, newPin }
    setOldPin(''); setNewPin(''); setConfirmation('')
    let failure: unknown
    let succeeded = false
    try { await invoke('change_pin', request); succeeded = true }
    catch (problem) { failure = problem }
    try {
      const actual = await readNativeProtection()
      if (!mounted.current || !current()) return
      if (actual.status === 'configured' && succeeded) {
        setStatus(actual.locked
          ? 'PIN changed. The workspace is locked. Unlock with the new PIN to continue.'
          : 'PIN changed. Use the new PIN next time you unlock.')
        if (actual.locked) notifyNativeProtectionChanged('pin-change-complete')
      } else if (actual.status !== 'configured' || actual.locked) {
        setError('The PIN change needs a protection check. Keep the saved data and complete only the original operation.')
        notifyNativeProtectionChanged('pin-change')
      } else {
        setError(String(failure).toLowerCase().includes('invalid pin') ? 'The current PIN is incorrect. Try again.'
          : 'The PIN change could not be confirmed. Keep both previous and new PINs. Use Lock now to check protection before another change; do not reset.')
      }
    } finally {
      pending.current = false
      if (mounted.current && current()) setBusy(false)
    }
  }

  return <form noValidate aria-label="Change protection PIN" aria-busy={busy} onSubmit={event => { void change(event) }}>
    <p id={helpId} className="mb-3 text-sm text-[var(--text-secondary)]">Use six digits for the new PIN. A PIN change does not create a recovery credential.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      {[
        { label: 'Current PIN', value: oldPin, set: setOldPin },
        { label: 'New PIN', value: newPin, set: setNewPin },
        { label: 'Confirm new PIN', value: confirmation, set: setConfirmation },
      ].map((field, index) => <div key={field.label}>
        <label htmlFor={inputIds[index]} className="text-sm text-[var(--text-secondary)]">{field.label}</label>
        <input id={inputIds[index]} type="password" autoComplete="off" value={field.value}
          inputMode={index ? 'numeric' : undefined} maxLength={index ? 6 : undefined}
          disabled={busy} aria-invalid={Boolean(error)} aria-describedby={[index ? helpId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined}
          onChange={event => field.set(event.target.value)}
          className="mt-2 w-full rounded-[var(--radius-md)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]" />
      </div>)}
    </div>
    <div className="mt-3"><Button type="submit" variant="ghost" disabled={busy || !valid}>{busy ? 'Changing PIN...' : 'Change PIN'}</Button></div>
    {status && <p role="status" className="mt-3 text-sm text-[var(--color-success)]">{status}</p>}
    {error && <p id={errorId} role="alert" className="mt-3 text-sm text-[var(--color-danger)]">{error}</p>}
  </form>
}
