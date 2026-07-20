import React, { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useWorkspaceStore } from '../store/workspaceStore'
import { getShortcutsByCategory, type ShortcutCategory } from '../utils/shortcuts'
import {
  CloseIcon,
  CompassIcon,
  EditIcon,
  InboxIcon,
  KeyboardIcon,
  SettingsIcon,
  SynixIcon,
} from './icons'

interface KeyboardShortcutCheatsheetProps {
  isOpen: boolean
  onClose: () => void
}

function getCategoryIcon(category: ShortcutCategory): ReactNode {
  switch (category) {
    case 'Navigation':
      return <CompassIcon size={15} />
    case 'Editing':
      return <EditIcon size={15} />
    case 'AI':
      return <SynixIcon size={15} />
    case 'Capture':
      return <InboxIcon size={15} />
    case 'System':
      return <SettingsIcon size={15} />
  }
}

const KeyCombo = React.memo(function KeyCombo({ keys }: { keys: string }) {
  const parts = keys.split('+')
  return (
    <span style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
      {parts.map((part, i) => (
        <React.Fragment key={part}>
          <kbd
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: '24px',
              height: '24px',
              padding: '0 6px',
              borderRadius: 'var(--radius-sm)',
              border: 'var(--border-subtle)',
              backgroundColor: 'var(--bg-surface-2)',
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
              fontWeight: 600,
              boxShadow: '0 1px 0 var(--bg-surface-3)',
              whiteSpace: 'nowrap',
            }}
          >
            {part}
          </kbd>
          {i < parts.length - 1 && (
            <span
              style={{
                color: 'var(--text-muted)',
                fontSize: '10px',
                lineHeight: 1,
              }}
            >
              +
            </span>
          )}
        </React.Fragment>
      ))}
    </span>
  )
})

const CategorySection = React.memo(function CategorySection({
  category,
  shortcuts,
}: {
  category: ShortcutCategory
  shortcuts: { keys: string; description: string }[]
}) {
  return (
    <div style={{ marginBottom: '20px' }}>
      <h3
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          margin: '0 0 10px 0',
          fontSize: '13px',
          fontWeight: 600,
          color: 'var(--accent-blue-bright)',
          fontFamily: 'var(--font-mono)',
          textTransform: 'uppercase',
          letterSpacing: '2px',
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center' }} aria-hidden="true">
          {getCategoryIcon(category)}
        </span>
        {category}
      </h3>
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
        }}
      >
        {shortcuts.map((shortcut) => (
          <div
            key={shortcut.keys}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '16px',
              padding: '6px 10px',
              borderRadius: 'var(--radius-sm)',
              transition: 'background-color 150ms ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-surface-2)'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent'
            }}
          >
            <span
              style={{
                color: 'var(--text-secondary)',
                fontSize: '13px',
                fontFamily: 'var(--font-ui)',
                minWidth: 0,
              }}
            >
              {shortcut.description}
            </span>
            <KeyCombo keys={shortcut.keys} />
          </div>
        ))}
      </div>
    </div>
  )
})

export default function KeyboardShortcutCheatsheet({
  isOpen,
  onClose,
}: KeyboardShortcutCheatsheetProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const setActiveView = useWorkspaceStore((s) => s.setActiveView)

  const shortcutsByCategory = useMemo(() => getShortcutsByCategory(), [])

  useEffect(() => {
    if (isOpen) {
      previousFocusRef.current = document.activeElement as HTMLElement | null
      requestAnimationFrame(() => {
        dialogRef.current?.focus()
      })
    } else if (previousFocusRef.current) {
      previousFocusRef.current.focus()
      previousFocusRef.current = null
    }
  }, [isOpen])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
        return
      }

      if (e.key === 'Tab') {
        const dialog = dialogRef.current
        if (!dialog) return

        const focusableElements = dialog.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        )
        const firstFocusable = focusableElements[0]
        const lastFocusable = focusableElements[focusableElements.length - 1]

        if (e.shiftKey) {
          if (document.activeElement === firstFocusable) {
            e.preventDefault()
            lastFocusable?.focus()
          }
        } else if (document.activeElement === lastFocusable) {
          e.preventDefault()
          firstFocusable?.focus()
        }
      }
    },
    [onClose],
  )

  if (!isOpen) return null

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'color-mix(in srgb, var(--bg-void) 70%, transparent)',
        backdropFilter: 'blur(6px)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcut cheatsheet"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        style={{
          width: '100%',
          maxWidth: '720px',
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: 'var(--bg-surface-1)',
          border: 'var(--border-panel)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--glow-panel)',
          overflow: 'hidden',
          animation: 'slide-in-up var(--duration-normal) var(--ease-out) both',
          outline: 'none',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '20px 24px',
            borderBottom: 'var(--border-subtle)',
            flexShrink: 0,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <span style={{ display: 'inline-flex', color: 'var(--accent-blue-bright)' }} aria-hidden="true">
              <KeyboardIcon size={20} />
            </span>
            <h2
              style={{
                margin: 0,
                fontSize: '18px',
                fontWeight: 700,
                color: 'var(--text-primary)',
                fontFamily: 'var(--font-ui)',
              }}
            >
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              background: 'transparent',
              border: 'none',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              transition: 'var(--transition-fast)',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-surface-2)'
              e.currentTarget.style.color = 'var(--text-primary)'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent'
              e.currentTarget.style.color = 'var(--text-secondary)'
            }}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '24px',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '8px 32px',
            }}
          >
            <div>
              {(['Navigation', 'Editing', 'System'] as ShortcutCategory[]).map((cat) => {
                const shortcuts = shortcutsByCategory.get(cat) ?? []
                if (shortcuts.length === 0) return null
                return (
                  <CategorySection
                    key={cat}
                    category={cat}
                    shortcuts={shortcuts}
                  />
                )
              })}
            </div>

            <div>
              {(['AI', 'Capture'] as ShortcutCategory[]).map((cat) => {
                const shortcuts = shortcutsByCategory.get(cat) ?? []
                if (shortcuts.length === 0) return null
                return (
                  <CategorySection
                    key={cat}
                    category={cat}
                    shortcuts={shortcuts}
                  />
                )
              })}
            </div>
          </div>
        </div>

        <div
          style={{
            padding: '14px 24px',
            borderTop: 'var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            flexShrink: 0,
          }}
        >
          <span
            style={{
              color: 'var(--text-muted)',
              fontSize: '12px',
              fontFamily: 'var(--font-mono)',
            }}
          >
            Press
          </span>
          <KeyCombo keys="Ctrl+/" />
          <span
            style={{
              color: 'var(--text-muted)',
              fontSize: '12px',
              fontFamily: 'var(--font-mono)',
            }}
          >
            to toggle this panel
          </span>
          <span
            aria-hidden="true"
            style={{
              width: '1px',
              alignSelf: 'stretch',
              margin: '0 8px',
              backgroundColor: 'var(--border-subtle)',
            }}
          />
          <button
            onClick={() => {
              onClose()
              setActiveView('help')
            }}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--accent-blue-bright)',
              cursor: 'pointer',
              fontSize: '12px',
              fontFamily: 'var(--font-mono)',
              padding: 0,
              textDecoration: 'underline',
            }}
          >
            View full documentation
          </button>
        </div>
      </div>
    </div>
  )
}
