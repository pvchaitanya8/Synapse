import { useThemeStore } from '../store/themeStore'

const THEME_ROWS = [
  {
    id: 'blue' as const,
    label: 'Blue',
    swatches: [
      'linear-gradient(135deg, #C7D8FF, #7FA8FF)',
      'linear-gradient(135deg, #7FA8FF, #4080FF)',
      'linear-gradient(135deg, #4080FF, #1E55E0)',
      'linear-gradient(135deg, #1E55E0, #0D2D9A)',
      'linear-gradient(135deg, #0D2D9A, #060E3A)',
    ],
  },
  {
    id: 'purple' as const,
    label: 'Purple',
    swatches: [
      'linear-gradient(135deg, #E9D5FF, #C084FC)',
      'linear-gradient(135deg, #C084FC, #A855F7)',
      'linear-gradient(135deg, #A855F7, #7C3AED)',
      'linear-gradient(135deg, #7C3AED, #5B21B6)',
      'linear-gradient(135deg, #5B21B6, #2E1065)',
    ],
  },
  {
    id: 'pink' as const,
    label: 'Pink',
    swatches: [
      'linear-gradient(135deg, #FBCFE8, #F472B6)',
      'linear-gradient(135deg, #F472B6, #EC4899)',
      'linear-gradient(135deg, #EC4899, #DB2777)',
      'linear-gradient(135deg, #DB2777, #9D174D)',
      'linear-gradient(135deg, #9D174D, #500724)',
    ],
  },
  {
    id: 'teal' as const,
    label: 'Teal',
    swatches: [
      'linear-gradient(135deg, #CCFBF1, #5EEAD4)',
      'linear-gradient(135deg, #5EEAD4, #14B8A6)',
      'linear-gradient(135deg, #14B8A6, #0D9488)',
      'linear-gradient(135deg, #0D9488, #115E59)',
      'linear-gradient(135deg, #115E59, #042F2E)',
    ],
  },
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
                {row.swatches.map((swatch, i) => (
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
