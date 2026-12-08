import { useThemeStore } from '../store/themeStore'

const THEME_ROWS = [
  { id: 'blue', label: 'Blue' },
  { id: 'purple', label: 'Purple' },
  { id: 'pink', label: 'Pink' },
  { id: 'teal', label: 'Teal' },
] as const

const SWATCHES = [
  'linear-gradient(135deg, var(--preview-stop-1), var(--preview-stop-2))',
  'linear-gradient(135deg, var(--preview-stop-2), var(--preview-stop-3))',
  'linear-gradient(135deg, var(--preview-stop-3), var(--preview-stop-4))',
  'linear-gradient(135deg, var(--preview-stop-4), var(--preview-stop-5))',
  'linear-gradient(135deg, var(--preview-stop-5), var(--preview-stop-6))',
]

export default function ThemePicker({ onClose }: { onClose: () => void }) {
  const theme = useThemeStore((s) => s.theme)
  const setTheme = useThemeStore((s) => s.setTheme)

  return (
    <div
      style={{
        width: '280px',
        background: 'var(--bg-surface-1)',
        borderRadius: 'var(--radius-card)',
        border: '1px solid var(--border-panel)',
        padding: '16px',
        boxShadow: 'var(--glow-panel)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h3 style={{ fontSize: '14px', fontWeight: 'bold', color: 'var(--text-primary)', margin: 0 }}>Themes</h3>
        <button
          onClick={onClose}
          style={{ background: 'none', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', fontSize: '16px', padding: 0 }}
        >
          ✕
        </button>
      </div>

      <div>
        {THEME_ROWS.map((row) => {
          const isActive = theme === row.id
          return (
            <div
              key={row.id}
              data-theme-preview={row.id}
              onClick={() => {
                setTheme(row.id)
                onClose()
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 8px',
                borderRadius: 'var(--radius-md)',
                marginBottom: '6px',
                cursor: 'pointer',
                outline: isActive ? '2px solid var(--text-primary)' : 'none',
                outlineOffset: '2px',
              }}
            >
              <div style={{ display: 'flex', gap: '4px' }}>
                {SWATCHES.map((swatch, i) => (
                  <div
                    key={i}
                    style={{
                      width: '28px',
                      height: '28px',
                      borderRadius: '50%',
                      background: swatch,
                    }}
                  />
                ))}
              </div>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', width: '48px', textAlign: 'right' }}>
                {row.label}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
