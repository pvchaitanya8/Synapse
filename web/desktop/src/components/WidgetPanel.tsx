import { useState, useEffect } from 'react'

const WORK_SECONDS = 25 * 60
const BREAK_SECONDS = 5 * 60

export default function WidgetPanel({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'work' | 'break'>('work')
  const [secondsLeft, setSecondsLeft] = useState(WORK_SECONDS)
  const [isRunning, setIsRunning] = useState(false)

  useEffect(() => {
    if (!isRunning) return
    const interval = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          // auto-switch mode
          const nextMode = mode === 'work' ? 'break' : 'work'
          setMode(nextMode)
          return nextMode === 'work' ? WORK_SECONDS : BREAK_SECONDS
        }
        return s - 1
      })
    }, 1000)
    return () => clearInterval(interval)
  }, [isRunning, mode])

  const totalSeconds = mode === 'work' ? WORK_SECONDS : BREAK_SECONDS
  const circumference = 2 * Math.PI * 60 // ~377
  const progressDash = `${(secondsLeft / totalSeconds) * circumference} ${circumference}`

  const mins = Math.floor(secondsLeft / 60)
    .toString()
    .padStart(2, '0')
  const secs = (secondsLeft % 60).toString().padStart(2, '0')

  const handleReset = () => {
    setIsRunning(false)
    setSecondsLeft(mode === 'work' ? WORK_SECONDS : BREAK_SECONDS)
  }

  return (
    <div
      role="region"
      aria-label="Widget panel"
      style={{
        position: 'fixed',
        top: '40px',
        left: 0,
        right: 0,
        zIndex: 50,
        background: 'var(--bg-void)',
        borderBottom: '1px solid var(--border-panel)',
        padding: '16px 24px',
        display: 'flex',
        gap: '24px',
        alignItems: 'flex-start',
      }}
    >
      {/* Widget 1 — Music Player (DEFERRED) */}
      <div
        style={{
          background: 'var(--bg-surface-1)',
          border: '1px solid var(--border-panel)',
          borderRadius: 'var(--radius-md)',
          padding: '16px',
          minWidth: '240px',
          opacity: 0.5,
        }}
      >
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <div style={{ width: '56px', height: '56px', background: 'var(--bg-surface-3)', borderRadius: 'var(--radius-sm)' }} />
          <div>
            <div style={{ fontSize: '14px', fontWeight: 'bold', color: 'var(--text-primary)' }}>Coming Soon</div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Music Player</div>
          </div>
        </div>
      </div>

      {/* Widget 2 — Pomodoro Timer (FULL) */}
      <div
        style={{
          background: 'var(--bg-surface-1)',
          border: '1px solid var(--border-panel)',
          borderRadius: 'var(--radius-md)',
          padding: '20px',
          minWidth: '280px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          position: 'relative',
        }}
      >
        {/* Title row */}
        <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', fontSize: '12px' }}>
            {mode === 'work' ? 'Focus Timer' : 'Break'}
          </span>
          <button onClick={handleReset} aria-label="Reset timer" style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '14px' }}>
            🔄
          </button>
        </div>

        {/* SVG progress ring */}
        <div style={{ position: 'relative', width: '140px', height: '140px' }}>
          <svg viewBox="0 0 140 140" style={{ width: '100%', height: '100%', transform: 'rotate(-90deg)' }}>
            <circle cx="70" cy="70" r="60" fill="none" stroke="var(--bg-surface-3)" strokeWidth="8" />
            <circle
              cx="70"
              cy="70"
              r="60"
              fill="none"
              stroke="var(--accent-blue-bright)"
              strokeWidth="8"
              strokeDasharray={progressDash}
              strokeLinecap="round"
              style={{ transition: 'stroke-dasharray 1s linear' }}
            />
          </svg>
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div aria-live="polite" aria-atomic="true" style={{ fontFamily: 'var(--font-display)', fontSize: '28px', color: 'var(--text-primary)', lineHeight: 1 }}>
              {mins}:{secs}
            </div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: 'var(--text-muted)', marginTop: '4px' }}>
              {mode.toUpperCase()}
            </div>
          </div>
        </div>

        {/* Controls row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '20px' }}>
          <button
            onClick={() => setIsRunning((r) => !r)}
            aria-label={isRunning ? 'Pause timer' : 'Start timer'}
            style={{
              width: '40px',
              height: '40px',
              borderRadius: '50%',
              background: 'var(--accent-blue-bright)',
              boxShadow: 'var(--glow-blue)',
              border: 'none',
              color: 'var(--text-on-accent)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              fontSize: '16px',
            }}
          >
            {isRunning ? '⏸' : '▶'}
          </button>
          <button
            onClick={handleReset}
            aria-label="Reset timer"
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              background: 'var(--bg-surface-2)',
              border: '1px solid var(--border-panel)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              fontSize: '14px',
            }}
          >
            🔄
          </button>
        </div>
      </div>

      {/* Dot carousel (bottom) */}
      <div
        style={{
          position: 'absolute',
          bottom: '16px',
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'flex',
          gap: '8px',
        }}
      >
        <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: 'var(--bg-surface-3)' }} />
        <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: 'var(--accent-blue-bright)' }} />
      </div>

      {/* Blue "+" FAB */}
      <div
        style={{
          position: 'absolute',
          bottom: '16px',
          right: '24px',
          width: '40px',
          height: '40px',
          borderRadius: '50%',
          background: 'var(--accent-blue-bright)',
          boxShadow: 'var(--glow-blue)',
          color: 'var(--text-on-accent)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: '24px',
        }}
      >
        +
      </div>

      {/* Close ✕ button */}
      <button
        onClick={onClose}
        aria-label="Close widget panel"
        style={{
          position: 'absolute',
          top: '12px',
          right: '12px',
          background: 'none',
          border: 'none',
          color: 'var(--text-primary)',
          cursor: 'pointer',
          fontSize: '16px',
        }}
      >
        ✕
      </button>
    </div>
  )
}
