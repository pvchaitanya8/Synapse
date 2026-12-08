import { useCallback, useState, useEffect, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useAuthStore } from '../store/authStore'
import ConfirmDialog from '../components/ConfirmDialog'
import { Button } from '../components/ui/Button'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { notifyNativeProtectionChanged } from '../platform/nativeProtection'

interface LockScreenProps {
  onUnlockSuccess: (guard: () => void) => void
  onSignOut?: () => Promise<void>
  notice?: string
}

export default function LockScreen({ onUnlockSuccess, onSignOut, notice }: LockScreenProps) {
  const user = useAuthStore((state) => state.user)
  const failedAttempts = useAuthStore((state) => state.failedAttempts)
  const incrementFailedAttempts = useAuthStore(
    (state) => state.incrementFailedAttempts,
  )
  const resetFailedAttempts = useAuthStore((state) => state.resetFailedAttempts)

  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [isSigningOut, setIsSigningOut] = useState(false)
  const [showForgotModal, setShowForgotModal] = useState(false)
  const [showPin, setShowPin] = useState(false)
  const [now, setNow] = useState(new Date())
  const mounted = useRef(true)
  const unlocking = useRef(false)
  const retiring = useRef(false)
  const request = useRef(0)
  const pinInput = useRef<HTMLInputElement>(null)
  const recoveryTrigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    mounted.current = true
    const requests = request
    return () => { mounted.current = false; requests.current++ }
  }, [])

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!isUnlocking && error) pinInput.current?.focus()
  }, [isUnlocking, error])

  const handleUnlock = useCallback(async (pinToUse: string) => {
    const state = useAuthStore.getState()
    if (unlocking.current || retiring.current || !state.isAuthenticated || !state.isLocked || state.nativeLogoutPending || state.isSigningOut) return
    const guard = workspaceSessionGuard()
    const sequence = ++request.current
    const owns = () => {
      try { guard(); return mounted.current && request.current === sequence } catch { return false }
    }
    unlocking.current = true
    setIsUnlocking(true)
    setError(null)

    try {
      try { await invoke('unlock_app', { pin: pinToUse }) }
      finally { if (mounted.current) setPin('') }
      if (!owns()) return
      resetFailedAttempts()
      onUnlockSuccess(guard)
    } catch (err) {
      if (!owns()) return
      const invalidPin = String(err).toLowerCase().includes('invalid pin')
      if (invalidPin) incrementFailedAttempts()
      const cacheRecovery = String(err).includes('Saved cache requires protected migration or recovery.')
      if (String(err).includes('Saved protection requires an original-operation recovery check.')) notifyNativeProtectionChanged()
      setError(invalidPin ? 'Incorrect PIN. Try again.' : cacheRecovery
        ? 'Your PIN was checked, but saved cache protection needs migration or recovery. Keep the saved data. Re-entering the PIN will not repair this cache; no reset was performed.'
        : 'Unlock could not be confirmed. Stay on this screen and try again. No reset was requested.')
    } finally {
      unlocking.current = false
      if (mounted.current) setIsUnlocking(false)
    }
  }, [incrementFailedAttempts, onUnlockSuccess, resetFailedAttempts])

  const signOut = async () => {
    if (!onSignOut || unlocking.current || retiring.current) return
    retiring.current = true; setIsSigningOut(true); setPin(''); setError(null)
    try { await onSignOut() }
    catch { if (mounted.current) setError('Sign-out could not be confirmed. Retry before sharing this device. Keep the saved data.') }
    finally { retiring.current = false; if (mounted.current) setIsSigningOut(false) }
  }
  const busy = isUnlocking || isSigningOut

  // Date formatting
  const formattedDate = `${now.toLocaleDateString('en-US', { weekday: 'short' })} | ${now.getDate().toString().padStart(2, '0')} ${now.toLocaleDateString('en-US', { month: 'short' })}, ${now.getFullYear()}`

  // Clock calculations
  const currentHours = now.getHours() % 12
  const currentMinutes = now.getMinutes()
  const currentSeconds = now.getSeconds()

  const hourAngle = (currentHours + currentMinutes / 60) * 30
  const minuteAngle = (currentMinutes + currentSeconds / 60) * 6
  const secondAngle = currentSeconds * 6

  const tickMarks = Array.from({ length: 60 }).map((_, i) => {
    const isMultipleOf15 = i % 15 === 0
    const isMultipleOf5 = i % 5 === 0

    return (
      <div
        key={i}
        className="absolute bottom-1/2 left-1/2 origin-bottom"
        style={{
          transform: `translateX(-50%) rotate(${i * 6}deg)`,
          height: '110px',
        }}
      >
        <div
          style={{
            height: isMultipleOf15 ? '14px' : isMultipleOf5 ? '10px' : '6px',
            width: isMultipleOf15 ? '3px' : isMultipleOf5 ? '2px' : '1px',
            backgroundColor: isMultipleOf15
              ? 'var(--text-primary)'
              : isMultipleOf5
              ? 'var(--text-secondary)'
              : 'var(--text-muted)',
            opacity: !isMultipleOf15 && !isMultipleOf5 ? 0.5 : 1,
            margin: '0 auto',
            borderRadius: '2px',
          }}
        />
      </div>
    )
  })

  return (
    <main className="fixed inset-0 overflow-y-auto bg-[var(--bg-void)]">
      {/* Orbital Arcs SVG */}
      <svg
        className="pointer-events-none absolute inset-0 z-0 h-full w-full"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }}
      >
        <g style={{ transformOrigin: '50% 55%' }}>
          <ellipse
            cx="50%"
            cy="55%"
            rx="45%"
            ry="65%"
            stroke="var(--accent-blue-bright)"
            strokeWidth={3}
            fill="none"
            strokeDasharray="70% 30%"
            filter="blur(1px)"
          />
        </g>
        <g style={{ transformOrigin: '50% 55%' }}>
          <ellipse
            cx="50%"
            cy="55%"
            rx="65%"
            ry="45%"
            stroke="var(--accent-blue-bright)"
            strokeWidth={3}
            fill="none"
            strokeDasharray="70% 30%"
            filter="blur(1px)"
          />
        </g>
      </svg>

      {/* Center Layout */}
      <div className="relative z-10 flex min-h-full w-full min-w-0 flex-col items-center justify-center py-8">
        {/* Date Label */}
        <div
          className="mb-[20px]"
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--text-sm)',
            color: 'var(--text-primary)',
            letterSpacing: '2px',
          }}
        >
          {formattedDate}
        </div>

        {/* Analog Clock */}
        <div
          className="relative"
          style={{
            width: '220px',
            height: '220px',
            borderRadius: '50%',
            background: 'var(--bg-surface-1)',
            border: '1px solid var(--border-panel)',
            boxShadow: 'var(--glow-panel)',
          }}
        >
          {tickMarks}

          {/* Hour Hand */}
          <div
            className="absolute bottom-1/2 left-1/2 origin-bottom rounded-full"
            style={{
              width: '3px',
              height: '60px',
              backgroundColor: 'var(--text-primary)',
              transform: `translateX(-50%) rotate(${hourAngle}deg)`,
              zIndex: 2,
            }}
          />

          {/* Minute Hand */}
          <div
            className="absolute bottom-1/2 left-1/2 origin-bottom rounded-full"
            style={{
              width: '2px',
              height: '80px',
              backgroundColor: 'var(--text-primary)',
              transform: `translateX(-50%) rotate(${minuteAngle}deg)`,
              zIndex: 3,
            }}
          />

          {/* Second Hand */}
          <div
            className="absolute bottom-1/2 left-1/2 origin-bottom rounded-full"
            style={{
              width: '1px',
              height: '85px',
              backgroundColor: 'var(--color-danger)',
              transform: `translateX(-50%) rotate(${secondAngle}deg)`,
              zIndex: 4,
            }}
          />

          {/* Center Dot */}
          <div
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{
              width: '8px',
              height: '8px',
              backgroundColor: 'var(--accent-blue-bright)',
              zIndex: 5,
            }}
          />

          {/* Avatar Area */}
          <div
            className="absolute bottom-0 left-1/2 -translate-x-1/2 flex flex-col items-center justify-end overflow-hidden pb-4"
            style={{ width: '80%', height: '60%', zIndex: 1 }}
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--accent-blue-bright)] text-2xl font-bold text-[var(--text-on-accent)] shadow-[var(--glow-blue)]">
              {(user?.name || 'U').charAt(0).toUpperCase()}
            </div>
          </div>
        </div>

        {notice && <p id="native-protection-notice" role="status" className="mt-4 w-full max-w-sm px-4 text-center text-sm text-[var(--text-secondary)]">{notice}</p>}
        <form noValidate className="mt-8 flex w-full max-w-sm flex-col gap-3 px-4"
          aria-busy={busy} onSubmit={event => {
            event.preventDefault()
            if (pin.length >= 4 && !showForgotModal) void handleUnlock(pin)
          }}>
          <label htmlFor="app-lock-pin" className="text-sm text-[var(--text-secondary)]">App Lock PIN</label>
          <div className="flex min-h-[var(--touch-control-size)] items-center gap-2 rounded-[var(--radius-pill)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-4 focus-within:outline-2 focus-within:outline-[var(--accent-blue-bright)]">
            <input ref={pinInput} id="app-lock-pin" type={showPin ? 'text' : 'password'}
              inputMode="numeric" autoComplete="current-password" maxLength={8} value={pin}
              disabled={busy} aria-invalid={Boolean(error)} aria-describedby={notice ? 'native-protection-notice unlock-feedback' : 'unlock-feedback'}
              className="min-w-0 w-full bg-transparent py-3 font-mono text-[var(--text-primary)] outline-none"
              onChange={event => { setPin(event.currentTarget.value.replace(/\D/g, '')); setError(null) }} />
            <Button variant="ghost" size="sm" disabled={busy} aria-pressed={showPin}
              aria-label={showPin ? 'Hide PIN' : 'Show PIN'} onClick={() => setShowPin(value => !value)}>
              {showPin ? 'Hide' : 'Show'}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy || !pin} aria-label="Clear PIN"
              onClick={() => { setPin(''); setError(null); pinInput.current?.focus() }}>Clear</Button>
          </div>
          <div id="unlock-feedback" className="min-h-6 text-sm" aria-live="polite">
            {error ? <p role="alert" className="text-[var(--color-danger)]">{error}</p>
              : failedAttempts > 0 ? <p className="text-[var(--text-secondary)]">Failed attempts: {failedAttempts}</p> : null}
          </div>
          <Button type="submit" size="lg" disabled={busy || pin.length < 4} aria-busy={busy}>
            {isUnlocking ? 'Unlocking…' : 'Unlock'}
          </Button>
        </form>
        <Button ref={recoveryTrigger} variant="ghost" className="mt-3" disabled={busy}
          onClick={() => { setPin(''); setShowForgotModal(true) }}>Forgot PIN?</Button>
        {onSignOut && <Button variant="ghost" size="lg" className="native-protection-action mt-3" style={{ maxWidth: 'calc(100% - 32px)' }} disabled={busy} onClick={() => void signOut()}>
          {isSigningOut ? 'Signing out...' : 'Sign out and keep saved data'}
        </Button>}
      </div>

      {showForgotModal && <ConfirmDialog
        title="App Lock recovery"
        body="Your saved data stays on this device. Signing in to your cloud account cannot decrypt an independent Local Vault or replace its PIN."
        confirmLabel="Return to PIN" cancelLabel="Close" onConfirm={() => setShowForgotModal(false)}
        returnFocus={recoveryTrigger.current}
        onCancel={() => setShowForgotModal(false)}>
        <p className="text-sm leading-6 text-[var(--text-secondary)]">
          This installation does not yet provide a qualified recovery-credential handler. Keep the existing device data and any original recovery material. Do not reset or uninstall the app to resolve this lock.
        </p>
        <p className="text-sm leading-6 text-[var(--text-secondary)]">
          Without the required PIN or compatible recovery material, encrypted local data may be unrecoverable. This screen does not erase data, sign you in, or upload anything.
        </p>
      </ConfirmDialog>}

    </main>
  )
}
