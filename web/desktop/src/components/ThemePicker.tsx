import AppearanceControls from './AppearanceControls'
import { IconButton } from './ui/IconButton'
import { X } from './ui/icons'

export default function ThemePicker({ onClose }: { onClose: () => void }) {
  return (
    <section aria-label="Appearance" style={{ width: 280, maxWidth: '100%', padding: 16, background: 'var(--bg-surface-1)', border: 'var(--border-panel)', borderRadius: 'var(--radius-card)', boxShadow: 'var(--shadow-elevated)' }}>
      <div className="mb-4 flex items-center justify-between">
        <h3 className="font-semibold">Appearance</h3>
        <IconButton icon={X} label="Close appearance" onClick={onClose} />
      </div>
      <AppearanceControls />
    </section>
  )
}
