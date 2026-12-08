import { lazy, Suspense, useState, useEffect, useCallback } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { useOnboardingStore, type OnboardingAnswers } from '../store/onboardingStore'
import { useAuthStore } from '../store/authStore'
import PinSetupScreen from './PinSetupScreen'

type Props = {
  onComplete: () => void
  isCryptoInitialized: boolean
}

const TOTAL_STEPS = 6
const ModelSetupWizard = lazy(() => import('../components/ModelSetupWizard'))

export default function OnboardingScreen({ onComplete, isCryptoInitialized }: Props) {
  const [step, setStep] = useState(1)
  const [slideDir, setSlideDir] = useState<'forward' | 'backward'>('forward')
  const [isAnimating, setIsAnimating] = useState(false)
  const [isCompleting, setIsCompleting] = useState(false)
  const [localVaultEnabled, setLocalVaultEnabled] = useState(false)
  const [localVaultName, setLocalVaultName] = useState('')

  const answers = useOnboardingStore((s) => s.answers)
  const setAnswer = useOnboardingStore((s) => s.setAnswer)
  const markComplete = useOnboardingStore((s) => s.markComplete)
  const user = useAuthStore((s) => s.user)

  const goToStep = useCallback((target: number) => {
    if (target === step || target < 1 || target > TOTAL_STEPS) return
    setSlideDir(target > step ? 'forward' : 'backward')
    setIsAnimating(true)
    // Small delay for animation
    requestAnimationFrame(() => {
      setStep(target)
      setTimeout(() => setIsAnimating(false), 400)
    })
  }, [step])

  // Auto-skip Step 4 if crypto already initialized
  useEffect(() => {
    if (step === 4 && isCryptoInitialized) {
      goToStep(5)
    }
  }, [goToStep, isCryptoInitialized, step])

  const handleNext = () => {
    if (step < TOTAL_STEPS) goToStep(step + 1)
  }

  const handleBack = () => {
    if (step > 1) goToStep(step - 1)
  }

  const handleComplete = async () => {
    setIsCompleting(true)
    try {
      // Fire-and-forget local vault creation if enabled
      if (localVaultEnabled && localVaultName.trim()) {
        try {
          await invoke('create_local_vault', { name: localVaultName.trim() })
        } catch {
          // Don't block on failure
        }
      }
      await markComplete()
      onComplete()
    } catch {
      // markComplete failure is non-fatal; onboarding continues
    } finally {
      setIsCompleting(false)
    }
  }

  const canContinue = (): boolean => {
    switch (step) {
      case 2:
        return answers.role !== null
      default:
        return true
    }
  }

  const firstName = user?.name?.split(' ')[0] ?? 'Explorer'

  return (
    <div style={shellStyle}>
      {/* Background glow overlay */}
      <div style={glowOverlayStyle} />

      {/* Top bar */}
      <header style={headerStyle}>
        <span style={wordmarkStyle}>◈ Synapse</span>
        <div style={dotsContainerStyle}>
          {Array.from({ length: TOTAL_STEPS }, (_, i) => (
            <div
              key={i}
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                border: `1.5px solid var(--accent-blue-bright)`,
                backgroundColor:
                  i + 1 < step
                    ? 'var(--accent-blue-bright)'
                    : i + 1 === step
                    ? 'var(--accent-blue-bright)'
                    : 'transparent',
                boxShadow: i + 1 === step ? 'var(--glow-blue)' : 'none',
                transition: 'all 0.3s ease',
                animation: i + 1 === step ? 'dotPulse 2s ease-in-out infinite' : 'none',
              }}
            />
          ))}
        </div>
      </header>

      {/* Step content with slide animation */}
      <main style={mainStyle}>
        <div
          style={{
            ...slideWrapperStyle,
            transform: isAnimating
              ? slideDir === 'forward'
                ? 'translateX(-100%)'
                : 'translateX(100%)'
              : 'translateX(0)',
            opacity: isAnimating ? 0 : 1,
            transition: 'transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.25s ease',
          }}
        >
          {step === 1 && <StepWelcome onBegin={handleNext} />}
          {step === 2 && (
            <StepProfile
              answers={answers}
              setAnswer={setAnswer}
            />
          )}
          {step === 3 && <StepAI />}
          {step === 4 && (
            <StepPin
              isCryptoInitialized={isCryptoInitialized}
              onPinComplete={() => goToStep(5)}
            />
          )}
          {step === 5 && (
            <StepWorkspace
              email={user?.email ?? ''}
              localVaultEnabled={localVaultEnabled}
              localVaultName={localVaultName}
              onToggleLocal={setLocalVaultEnabled}
              onLocalNameChange={setLocalVaultName}
            />
          )}
          {step === 6 && (
            <StepComplete
              firstName={firstName}
              isCompleting={isCompleting}
              onEnter={() => void handleComplete()}
            />
          )}
        </div>
      </main>

      {/* Bottom navigation (not shown on Step 1 or Step 6) */}
      {step > 1 && step < 6 && (
        <footer style={footerStyle}>
          <button
            onClick={handleBack}
            style={backBtnStyle}
          >
            ← Back
          </button>
          {/* Step 4 hides continue since PinSetupScreen handles advance */}
          {step !== 4 && (
            <button
              onClick={handleNext}
              disabled={!canContinue()}
              style={{
                ...continueBtnStyle,
                opacity: canContinue() ? 1 : 0.4,
                cursor: canContinue() ? 'pointer' : 'not-allowed',
              }}
            >
              Continue →
            </button>
          )}
        </footer>
      )}

      {/* Inline keyframes */}
      <style>{`
        @keyframes dotPulse {
          0%, 100% { opacity: 0.6; box-shadow: 0 0 6px var(--accent-blue-bright); }
          50% { opacity: 1; box-shadow: 0 0 16px var(--accent-blue-bright); }
        }
        @keyframes breatheGlow {
          0%, 100% { opacity: 0.6; }
          50% { opacity: 1; }
        }
        @keyframes radialBurst {
          0%   { transform: scale(0.2); opacity: 0.8; }
          100% { transform: scale(2.0); opacity: 0;   }
        }
        @keyframes fadeInUp {
          from { opacity: 0; transform: translateY(12px); }
          to   { opacity: 1; transform: translateY(0); }
        }
      `}</style>
    </div>
  )
}

/* ─────────────── Step 1 — Welcome ─────────────── */

function StepWelcome({ onBegin }: { onBegin: () => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 24 }}>
      <h1
        style={{
          fontFamily: 'var(--font-mono)',
          fontSize: '2.5rem',
          fontWeight: 700,
          color: 'var(--text-primary)',
          margin: 0,
          letterSpacing: '-0.02em',
        }}
      >
        ◈ Synapse
      </h1>

      {/* Animated glow ring */}
      <div
        style={{
          width: 120,
          height: 120,
          borderRadius: '50%',
          border: '1px solid var(--accent-blue-bright)',
          boxShadow: 'var(--glow-blue)',
          animation: 'breatheGlow 3s ease-in-out infinite',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '2.5rem',
        }}
      >
        ◈
      </div>

      <p
        style={{
          color: 'var(--text-secondary)',
          fontSize: 16,
          textAlign: 'center',
          margin: 0,
          maxWidth: 320,
        }}
      >
        Your second brain, rebuilt from the future.
      </p>

      <button
        onClick={onBegin}
        style={ctaPillStyle}
      >
        Begin →
      </button>
    </div>
  )
}

/* ─────────────── Step 2 — Getting to Know You ─────────────── */

type StepProfileProps = {
  answers: Pick<OnboardingAnswers, 'role' | 'useCase'>
  setAnswer: <K extends keyof OnboardingAnswers>(key: K, value: OnboardingAnswers[K]) => void
}

const ROLES = [
  { id: 'student', emoji: '📚', label: 'Student' },
  { id: 'professional', emoji: '💼', label: 'Professional' },
  { id: 'creator', emoji: '🎨', label: 'Creator' },
  { id: 'developer', emoji: '⌨️', label: 'Developer' },
] as const

const USE_CASES = [
  { id: 'personal', label: 'Personal Notes' },
  { id: 'team', label: 'Team Projects' },
  { id: 'research', label: 'Research' },
  { id: 'creative', label: 'Creative Work' },
] as const

function StepProfile({ answers, setAnswer }: StepProfileProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', maxWidth: 400, width: '100%' }}>
      <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: '0 0 20px' }}>
        What describes you best?
      </h2>

      {/* Role grid 2×2 */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 12,
          width: '100%',
          maxWidth: 280,
        }}
      >
        {ROLES.map((r) => {
          const selected = answers.role === r.id
          return (
            <button
              key={r.id}
              onClick={() => setAnswer('role', r.id)}
              style={{
                width: '100%',
                height: 80,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                background: selected
                  ? 'color-mix(in srgb, var(--accent-blue-bright) 10%, var(--bg-surface-1))'
                  : 'var(--bg-surface-1)',
                border: selected
                  ? '2px solid var(--accent-blue-bright)'
                  : '1px solid var(--border-panel)',
                borderRadius: 'var(--radius-card)',
                cursor: 'pointer',
                boxShadow: selected ? 'var(--glow-blue)' : 'none',
                transition: 'all 0.2s ease',
              }}
            >
              <span style={{ fontSize: 24 }}>{r.emoji}</span>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{r.label}</span>
            </button>
          )
        })}
      </div>

      <p style={{ fontSize: 14, color: 'var(--text-muted)', marginTop: 24, marginBottom: 12 }}>
        What will you mainly use Synapse for?
      </p>

      {/* Use-case pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
        {USE_CASES.map((uc) => {
          const selected = answers.useCase === uc.id
          return (
            <button
              key={uc.id}
              onClick={() => setAnswer('useCase', uc.id)}
              style={{
                padding: '8px 16px',
                borderRadius: 'var(--radius-pill)',
                fontSize: 13,
                border: selected
                  ? '1px solid var(--accent-blue-bright)'
                  : '1px solid var(--border-input)',
                background: selected ? 'var(--accent-blue-mid)' : 'transparent',
                color: selected ? 'var(--text-primary)' : 'var(--text-secondary)',
                cursor: 'pointer',
                transition: 'all 0.15s ease',
              }}
            >
              {uc.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/* ─────────────── Step 3 — AI Engine ─────────────── */

function StepAI() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', maxWidth: 480, width: '100%' }}>
      <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: '0 0 8px' }}>
        Set up your AI co-pilot
      </h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: '0 0 20px', textAlign: 'center' }}>
        Synapse runs AI locally on your device — no data leaves your machine.
      </p>

      <div style={{ width: '100%', maxHeight: 340, overflow: 'hidden' }}>
        <Suspense fallback={<p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Preparing AI setup...</p>}>
          <ModelSetupWizard onDismiss={() => {}} onReady={() => {}} />
        </Suspense>
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 16, textAlign: 'center' }}>
        You can configure AI models later in Settings → AI.
      </p>
    </div>
  )
}

/* ─────────────── Step 4 — Secure Your Vault ─────────────── */

type StepPinProps = {
  isCryptoInitialized: boolean
  onPinComplete: () => void
}

function StepPin({ isCryptoInitialized, onPinComplete }: StepPinProps) {
  if (isCryptoInitialized) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
        <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: 0 }}>
          Create your PIN
        </h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--color-success)', fontSize: 16 }}>
          <span>✓</span>
          <span>PIN already configured</span>
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', maxWidth: 480, width: '100%' }}>
      <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: '0 0 8px' }}>
        Create your PIN
      </h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: 14, margin: '0 0 16px', textAlign: 'center' }}>
        Your data is encrypted locally. Choose a 4–8 digit PIN.
      </p>
      <div style={{ width: '100%', maxHeight: 400, overflow: 'hidden' }}>
        <PinSetupScreen onSetupComplete={onPinComplete} />
      </div>
    </div>
  )
}

/* ─────────────── Step 5 — Your Workspace ─────────────── */

type StepWorkspaceProps = {
  email: string
  localVaultEnabled: boolean
  localVaultName: string
  onToggleLocal: (v: boolean) => void
  onLocalNameChange: (v: string) => void
}

function StepWorkspace({ email, localVaultEnabled, localVaultName, onToggleLocal, onLocalNameChange }: StepWorkspaceProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', maxWidth: 420, width: '100%' }}>
      <h2 style={{ color: 'var(--text-primary)', fontSize: 20, fontWeight: 600, margin: '0 0 16px' }}>
        Your cloud vault is ready
      </h2>

      {/* Email pill */}
      {email && (
        <div
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 13,
            padding: '8px 20px',
            borderRadius: 'var(--radius-pill)',
            background: 'var(--bg-surface-2)',
            border: 'var(--border-panel)',
            color: 'var(--text-primary)',
            marginBottom: 16,
          }}
        >
          {email}
        </div>
      )}

      {/* Vault name */}
      <div
        style={{
          width: '100%',
          padding: '14px 18px',
          borderRadius: 'var(--radius-card)',
          background: 'var(--bg-surface-1)',
          border: 'var(--border-panel)',
          marginBottom: 20,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 18 }}>🔒</span>
          <div>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Personal Vault</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Cloud · Encrypted · Synced</div>
          </div>
        </div>
      </div>

      {/* Local vault toggle */}
      <div
        style={{
          width: '100%',
          padding: '14px 18px',
          borderRadius: 'var(--radius-card)',
          background: 'var(--bg-surface-1)',
          border: 'var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Also create a local offline vault</span>
          <button
            onClick={() => onToggleLocal(!localVaultEnabled)}
            style={{
              width: 42,
              height: 24,
              borderRadius: 12,
              border: 'none',
              background: localVaultEnabled ? 'var(--accent-blue-bright)' : 'var(--bg-surface-3)',
              cursor: 'pointer',
              position: 'relative',
              transition: 'background 0.2s ease',
            }}
          >
            <div
              style={{
                width: 18,
                height: 18,
                borderRadius: '50%',
                background: 'var(--text-primary)',
                position: 'absolute',
                top: 3,
                left: localVaultEnabled ? 21 : 3,
                transition: 'left 0.2s ease',
              }}
            />
          </button>
        </div>

        {localVaultEnabled && (
          <input
            type="text"
            placeholder="My Offline Vault"
            value={localVaultName}
            onChange={(e) => onLocalNameChange(e.target.value)}
            style={{
              width: '100%',
              marginTop: 12,
              padding: '8px 12px',
              borderRadius: 'var(--radius-md)',
              border: 'var(--border-input)',
              background: 'var(--bg-surface-2)',
              color: 'var(--text-primary)',
              fontSize: 13,
              outline: 'none',
              boxSizing: 'border-box',
            }}
          />
        )}
      </div>
    </div>
  )
}

/* ─────────────── Step 6 — Complete ─────────────── */

type StepCompleteProps = {
  firstName: string
  isCompleting: boolean
  onEnter: () => void
}

function StepComplete({ firstName, isCompleting, onEnter }: StepCompleteProps) {
  const checkmarks = [
    '✓ AI engine configured',
    '✓ Vault secured',
    '✓ Workspace provisioned',
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 24 }}>
      {/* Radial burst */}
      <div style={{ position: 'relative', width: 120, height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            style={{
              position: 'absolute',
              width: 80,
              height: 80,
              borderRadius: '50%',
              border: '1px solid var(--accent-blue-bright)',
              animation: `radialBurst 2.4s ease-out infinite`,
              animationDelay: `${i * 0.2}s`,
            }}
          />
        ))}
        <span style={{ fontSize: 40, zIndex: 1 }}>🚀</span>
      </div>

      <h2
        style={{
          color: 'var(--text-primary)',
          fontSize: 24,
          fontWeight: 600,
          margin: 0,
          textAlign: 'center',
        }}
      >
        You're all set, {firstName}.
      </h2>

      {/* Checkmarks */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {checkmarks.map((text, i) => (
          <div
            key={i}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              animation: `fadeInUp 0.4s ease-out ${0.2 + i * 0.15}s both`,
            }}
          >
            <span style={{ color: 'var(--accent-blue-bright)', fontWeight: 700 }}>✓</span>
            <span style={{ color: 'var(--text-primary)', fontSize: 14 }}>
              {text.replace('✓ ', '')}
            </span>
          </div>
        ))}
      </div>

      <button
        onClick={onEnter}
        disabled={isCompleting}
        style={{
          ...ctaPillStyle,
          opacity: isCompleting ? 0.6 : 1,
          cursor: isCompleting ? 'not-allowed' : 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {isCompleting && (
          <span
            style={{
              width: 14,
              height: 14,
              border: '2px solid var(--bg-void)',
              borderTopColor: 'transparent',
              borderRadius: '50%',
              animation: 'spin 0.6s linear infinite',
            }}
          />
        )}
        {isCompleting ? 'Setting up…' : 'Enter Synapse →'}
      </button>

      <style>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  )
}

/* ─────────────── Shared Styles ─────────────── */

const shellStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 60,
  background: 'var(--bg-void)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
}

const glowOverlayStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background:
    'radial-gradient(ellipse at 50% 0%, color-mix(in srgb, var(--accent-blue-bright) 18%, transparent), transparent 65%)',
  pointerEvents: 'none',
  zIndex: 0,
}

const headerStyle: React.CSSProperties = {
  position: 'relative',
  zIndex: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 16,
  paddingTop: 48,
}

const wordmarkStyle: React.CSSProperties = {
  fontFamily: 'var(--font-mono)',
  fontSize: 14,
  color: 'var(--text-muted)',
  letterSpacing: '0.08em',
}

const dotsContainerStyle: React.CSSProperties = {
  display: 'flex',
  gap: 10,
}

const mainStyle: React.CSSProperties = {
  flex: 1,
  position: 'relative',
  zIndex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '24px 32px',
  overflow: 'hidden',
}

const slideWrapperStyle: React.CSSProperties = {
  width: '100%',
  maxWidth: 520,
  display: 'flex',
  justifyContent: 'center',
}

const footerStyle: React.CSSProperties = {
  position: 'relative',
  zIndex: 1,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  padding: '24px 48px 48px',
}

const backBtnStyle: React.CSSProperties = {
  padding: '10px 24px',
  borderRadius: 'var(--radius-pill)',
  border: 'var(--border-input)',
  background: 'transparent',
  color: 'var(--text-secondary)',
  fontSize: 14,
  cursor: 'pointer',
  fontFamily: 'var(--font-ui)',
  transition: 'all 0.15s ease',
}

const continueBtnStyle: React.CSSProperties = {
  padding: '10px 28px',
  borderRadius: 'var(--radius-pill)',
  border: 'none',
  background: 'var(--accent-blue-bright)',
  color: 'var(--bg-void)',
  fontSize: 14,
  fontWeight: 700,
  fontFamily: 'var(--font-ui)',
  transition: 'all 0.15s ease',
}

const ctaPillStyle: React.CSSProperties = {
  padding: '12px 32px',
  borderRadius: 'var(--radius-pill)',
  border: 'none',
  background: 'var(--accent-blue-bright)',
  color: 'var(--bg-void)',
  fontSize: 15,
  fontWeight: 700,
  fontFamily: 'var(--font-ui)',
  cursor: 'pointer',
  transition: 'all 0.2s ease',
}
