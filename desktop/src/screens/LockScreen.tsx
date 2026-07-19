import { useCallback, useState, useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../store/authStore'
import { useToast } from '../components/ui/toastContext'
import { WarningTriangleIcon } from '../components/icons'

interface LockScreenProps {
  onUnlockSuccess: () => void
}

export default function LockScreen({ onUnlockSuccess }: LockScreenProps) {
  const { toast } = useToast()
  const user = useAuthStore((state) => state.user)
  const failedAttempts = useAuthStore((state) => state.failedAttempts)
  const incrementFailedAttempts = useAuthStore(
    (state) => state.incrementFailedAttempts,
  )
  const resetFailedAttempts = useAuthStore((state) => state.resetFailedAttempts)

  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isUnlocking, setIsUnlocking] = useState(false)
  const [showForgotModal, setShowForgotModal] = useState(false)
  const [confirmText, setConfirmText] = useState('')
  const [isWiping, setIsWiping] = useState(false)
  const [showPin, setShowPin] = useState(false)
  const [now, setNow] = useState(new Date())
  const navigate = useNavigate()

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  const handleUnlock = useCallback(async (pinToUse: string) => {
    setIsUnlocking(true)
    setError(null)

    try {
      await invoke('unlock_app', { pin: pinToUse })
      resetFailedAttempts()
      onUnlockSuccess()
    } catch (err) {
      incrementFailedAttempts()
      const errMsg = err instanceof Error ? err.message : String(err)
      setError(errMsg.includes('invalid pin') ? 'Incorrect PIN' : errMsg)
    } finally {
      setPin('')
      setIsUnlocking(false)
    }
  }, [incrementFailedAttempts, onUnlockSuccess, resetFailedAttempts])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (showForgotModal || isUnlocking) return

      if (e.key === 'Enter' && pin.length >= 4) {
        void handleUnlock(pin)
        return
      }

      if (e.key >= '0' && e.key <= '9') {
        setPin((prev) => {
          if (prev.length < 8) {
            setError(null)
            return prev + e.key
          }
          return prev
        })
      } else if (e.key === 'Backspace') {
        setPin((prev) => prev.slice(0, -1))
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleUnlock, isUnlocking, pin, showForgotModal])

  // Auto-submit when pin is 6 digits
  useEffect(() => {
    if (pin.length === 6 && !isUnlocking) {
      void handleUnlock(pin)
    }
  }, [handleUnlock, isUnlocking, pin])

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

  // PIN rendering
  const slotCount = Math.max(6, pin.length < 8 ? pin.length + 1 : 8)
  const pinSlots = []
  for (let i = 0; i < slotCount; i++) {
    if (i < pin.length) {
      pinSlots.push(<span key={i} className="text-xl">{showPin ? pin[i] : '●'}</span>)
    } else if (i === pin.length) {
      pinSlots.push(<span key={i} className="animate-pulse text-xl">_</span>)
    } else {
      pinSlots.push(<span key={i} className="text-xl text-[var(--text-muted)]">_</span>)
    }
  }

  return (
    <main className="fixed inset-0 overflow-hidden bg-[var(--bg-void)]">
      {/* Orbital Arcs SVG */}
      <svg
        className="pointer-events-none absolute inset-0 z-0 h-full w-full"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 0 }}
      >
        <style>
          {`
            @keyframes rotateArcClockwise { to { transform: rotate(360deg); } }
            @keyframes rotateArcCounter { to { transform: rotate(-360deg); } }
          `}
        </style>
        <g style={{ transformOrigin: '50% 55%', animation: 'rotateArcClockwise 20s linear infinite' }}>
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
        <g style={{ transformOrigin: '50% 55%', animation: 'rotateArcCounter 20s linear infinite' }}>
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
      <div className="relative z-10 flex h-full flex-col items-center justify-center">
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

        {/* PIN Pill Input */}
        <div
          className={`mt-[32px] flex items-center justify-between transition-colors duration-500`}
          style={{
            width: '280px',
            height: '48px',
            backgroundColor: 'var(--bg-surface-2)',
            borderRadius: 'var(--radius-pill)',
            border: `1px solid ${error ? 'var(--color-danger)' : 'var(--border-input)'}`,
            padding: '0 16px',
            color: 'var(--text-primary)',
            fontFamily: 'var(--font-mono)',
          }}
        >
          <div className="flex w-full items-center justify-center gap-3">
            {pinSlots}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowPin(!showPin)}
              className="text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              tabIndex={-1}
            >
              {showPin ? 'Hide' : 'Show'}
            </button>
            <button
              onClick={() => {
                setPin('')
                setError(null)
              }}
              className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-surface-3)] text-xs text-[var(--text-muted)] hover:bg-[var(--border-panel)] hover:text-[var(--text-primary)]"
              tabIndex={-1}
            >
              X
            </button>
          </div>
        </div>

        {/* Error Display */}
        {error && (
          <div className="mt-2 text-xs font-semibold text-[var(--color-danger)]">{error}</div>
        )}
        {failedAttempts > 0 && !error && (
          <div className="mt-2 text-xs text-[var(--color-danger)]">Failed attempts: {failedAttempts}</div>
        )}

        {/* Forgot Passcode */}
        <button
          onClick={() => setShowForgotModal(true)}
          className="mt-6 text-sm underline transition-colors"
          style={{
            color: 'var(--text-muted)',
            fontFamily: 'var(--font-ui)',
          }}
        >
          Forgot Passcode?
        </button>
      </div>

      {/* High Friction Forgot PIN Modal - Preserved Exactly */}
      {showForgotModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay-backdrop-light)] p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-[var(--radius-lg)] border border-[var(--danger)] bg-[var(--surface-1)] p-6 shadow-2xl">
            <h3 className="mb-4 flex items-center gap-2 text-xl font-bold text-[var(--danger)]">
              <WarningTriangleIcon size={22} /> DESTRUCTIVE ACTION
            </h3>
            <p className="mb-3 text-[var(--text-primary)]">
              This will permanently destroy all Local/Air-Gapped vaults. Your local data cannot be recovered.
            </p>
            <p className="mb-4 text-sm text-[var(--text-secondary)]">
              To proceed and re-authenticate, type exactly: <strong className="select-none text-[var(--danger)]">DELETE MY LOCAL DATA</strong>
            </p>
            <input
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="mb-4 w-full rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-2)] px-3 py-2 text-[var(--text-primary)] outline-none focus:border-[var(--danger)]"
              placeholder="Type confirmation here..."
            />
            <div className="flex justify-end gap-3">
              <button
                onClick={() => {
                  setShowForgotModal(false)
                  setConfirmText('')
                }}
                disabled={isWiping}
                className="rounded-[var(--radius-md)] bg-[var(--surface-2)] px-4 py-2 text-[var(--text-primary)] hover:bg-[var(--surface-3)]"
              >
                Cancel
              </button>
              <button
                disabled={confirmText !== 'DELETE MY LOCAL DATA' || isWiping}
                className="rounded-[var(--radius-md)] bg-[var(--danger)] px-4 py-2 font-semibold text-[var(--text-on-accent)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={async () => {
                  setIsWiping(true)
                  try {
                    const initResponse = await invoke<{ state_token?: string; stateToken?: string }>(
                      'start_google_oauth'
                    )
                    const stateToken = initResponse.state_token ?? initResponse.stateToken
                    if (!stateToken) throw new Error('Missing OAuth state token')

                    const pollIntervalMs = 2000
                    const maxDurationMs = 120000
                    const deadline = Date.now() + maxDurationMs
                    let verified = false

                    while (Date.now() < deadline) {
                      const poll = await invoke<{ status: string; error?: string }>(
                        'poll_google_oauth',
                        { stateToken }
                      )

                      if (poll.status === 'complete') {
                        verified = true
                        break
                      }
                      if (poll.status === 'failed') {
                        throw new Error(poll.error ?? 'Account verification failed. You must authenticate with the original account.')
                      }
                      if (poll.status === 'expired') {
                        throw new Error('Authentication expired')
                      }

                      await new Promise<void>((r) => setTimeout(r, pollIntervalMs))
                    }

                    if (!verified) throw new Error('Authentication timed out')

                    await invoke('reset_local_app_state')
                    useAuthStore.getState().logout()
                    navigate('/login', { replace: true })
                  } catch (e) {
                    toast(`${e}`, 'error')
                  } finally {
                    setIsWiping(false)
                  }
                }}
              >
                {isWiping ? 'Processing...' : 'Confirm Wipe'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
