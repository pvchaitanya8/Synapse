import { useSettingsStore } from '../store/settingsStore'

export default function ModeToggle() {
  const isMinimalMode = useSettingsStore((s) => s.isMinimalMode)
  const setMinimalMode = useSettingsStore((s) => s.setMinimalMode)

  return (
    <div
      style={{
        display: 'flex',
        borderRadius: 'var(--radius-pill)',
        overflow: 'hidden',
        border: '1px solid var(--border-panel)',
        width: '100%',
        height: '72px',
        position: 'relative',
        cursor: 'pointer',
      }}
    >
      {/* Active half indicator overlay */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: isMinimalMode ? '50%' : '0%',
          width: '50%',
          border: '2px solid var(--accent-blue-bright)',
          borderRadius: 'var(--radius-pill)',
          pointerEvents: 'none',
          transition: 'left 0.2s ease',
          zIndex: 10,
        }}
      />

      {/* Left half — Full Mode */}
      <div
        onClick={() => setMinimalMode(false)}
        style={{
          flex: 1,
          background:
            'radial-gradient(ellipse at 30% 50%, var(--accent-blue-deep) 0%, var(--accent-blue-node) 45%, var(--bg-void) 100%)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div style={{ fontFamily: 'var(--font-display)', fontSize: '15px', fontWeight: 'bold', color: 'var(--text-primary)' }}>
          Full Mode
        </div>
        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>All AI features enabled</div>
      </div>

      {/* Right half — Minimal Mode */}
      <div
        onClick={() => setMinimalMode(true)}
        style={{
          flex: 1,
          background: 'radial-gradient(ellipse at 70% 50%, var(--bg-surface-3) 0%, var(--bg-base) 100%)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: '15px', color: 'var(--text-muted)' }}>Minimal Mode</div>
        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>AI features disabled</div>
      </div>
    </div>
  )
}
