import { useState, useMemo, useRef, useEffect, type ReactNode } from 'react'
import { useWorkspaceStore } from '../store/workspaceStore'
import { GETTING_STARTED_STEPS } from '../data/gettingStarted'
import { FAQ_CATEGORIES, FAQ_ENTRIES, type FaqCategory } from '../data/faq'
import {
  SHORTCUT_CATEGORIES,
  getShortcutsByCategory,
  type ShortcutCategory,
} from '../utils/shortcuts'
import { CompassIcon, EditIcon, InboxIcon, SettingsIcon, SynixIcon } from '../components/icons'

type HelpTab = 'getting-started' | 'faq' | 'shortcuts'

const TAB_LABELS: Record<HelpTab, string> = {
  'getting-started': 'Getting Started',
  faq: 'FAQ',
  shortcuts: 'Keyboard Shortcuts',
}

function getShortcutCategoryIcon(category: ShortcutCategory): ReactNode {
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

// ── Inline markdown-lite renderer: **bold**, *italic*, `code` ──────────────
function RichText({ text }: { text: string }) {
  const parts: React.ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index))
    const raw = match[0]
    if (raw.startsWith('**')) {
      parts.push(<strong key={match.index} style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{raw.slice(2, -2)}</strong>)
    } else if (raw.startsWith('*')) {
      parts.push(<em key={match.index}>{raw.slice(1, -1)}</em>)
    } else {
      parts.push(
        <code
          key={match.index}
          style={{
            background: 'var(--bg-surface-3)',
            borderRadius: 'var(--radius-sm)',
            padding: '1px 5px',
            fontFamily: 'var(--font-mono)',
            fontSize: '12px',
            color: 'var(--accent-blue-bright)',
          }}
        >
          {raw.slice(1, -1)}
        </code>
      )
    }
    last = match.index + raw.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

// ── Getting Started tab ────────────────────────────────────────────────────
type AllowedView = 'hub' | 'pages' | 'quests' | 'calendar' | 'inbox' | 'settings' | 'vault-browser' | 'knowledge-graph' | 'trash'
const ALLOWED_VIEWS = new Set<string>(['hub', 'pages', 'quests', 'calendar', 'inbox', 'settings', 'vault-browser', 'knowledge-graph', 'trash'])

function GettingStartedTab() {
  const setActiveView = useWorkspaceStore((s) => s.setActiveView)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 720 }}>
      {GETTING_STARTED_STEPS.map((step, idx) => (
        <div
          key={step.id}
          style={{
            display: 'flex',
            gap: 20,
            padding: '20px 24px',
            background: 'var(--bg-surface-1)',
            border: '1px solid var(--border-panel)',
            borderRadius: 'var(--radius-card)',
          }}
        >
          {/* Step number + icon */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0, width: 52 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: '50%',
                background: 'var(--accent-blue-mid)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: 'var(--font-mono)',
                fontSize: 13,
                fontWeight: 700,
                color: 'var(--text-primary)',
              }}
            >
              {idx + 1}
            </div>
            <span style={{ fontSize: 24 }}>{step.icon}</span>
          </div>

          {/* Content */}
          <div style={{ flex: 1 }}>
            <h3 style={{ color: 'var(--text-primary)', fontSize: 16, fontWeight: 600, margin: '0 0 8px 0' }}>
              {step.title}
            </h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.6, margin: 0 }}>
              <RichText text={step.description} />
            </p>
            {step.action && (
              <button
                onClick={() => {
                  if (ALLOWED_VIEWS.has(step.action!.view)) {
                    setActiveView(step.action!.view as AllowedView)
                  }
                }}
                style={{
                  marginTop: 12,
                  background: 'none',
                  border: '1px solid var(--border-input)',
                  borderRadius: 'var(--radius-md)',
                  color: 'var(--accent-blue-bright)',
                  cursor: 'pointer',
                  fontSize: 13,
                  padding: '6px 14px',
                  transition: 'background 0.15s ease',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-surface-2)' }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'none' }}
              >
                {step.action.label} →
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── FAQ tab ────────────────────────────────────────────────────────────────
function FaqItem({ entry, isOpen, onToggle }: { entry: typeof FAQ_ENTRIES[0], isOpen: boolean, onToggle: () => void }) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)

  // Measure content height when opened
  useEffect(() => {
    if (isOpen && contentRef.current) {
      setHeight(contentRef.current.scrollHeight)
    }
  }, [isOpen])

  return (
    <div
      style={{
        background: 'var(--bg-surface-1)',
        border: `1px solid ${isOpen ? 'var(--border-input)' : 'var(--border-panel)'}`,
        borderRadius: 'var(--radius-card)',
        overflow: 'hidden',
        transition: 'border-color 0.15s ease',
      }}
    >
      <button
        onClick={onToggle}
        aria-expanded={isOpen}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '14px 18px',
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          textAlign: 'left',
          gap: 12,
        }}
      >
        <span style={{ color: 'var(--text-primary)', fontSize: 14, fontWeight: 500 }}>
          {entry.question}
        </span>
        <span
          style={{
            color: 'var(--text-muted)',
            fontSize: 12,
            flexShrink: 0,
            transition: 'transform 0.2s ease',
            transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
            display: 'inline-block',
          }}
        >
          ▸
        </span>
      </button>
      <div
        ref={contentRef}
        style={{
          maxHeight: isOpen ? `${height}px` : '0px',
          overflow: 'hidden',
          transition: 'max-height 0.2s ease',
        }}
      >
        <div
          style={{
            padding: '0 18px 16px 18px',
            borderTop: isOpen ? '1px solid var(--border-subtle)' : 'none',
            transition: 'border-color 0.2s ease',
          }}
        >
          <p style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.65, margin: '12px 0 0 0' }}>
            <RichText text={entry.answer} />
          </p>
          <span
            style={{
              display: 'inline-block',
              marginTop: 8,
              fontSize: 11,
              color: 'var(--text-muted)',
              background: 'var(--bg-surface-2)',
              borderRadius: 'var(--radius-pill)',
              padding: '2px 8px',
            }}
          >
            {entry.category}
          </span>
        </div>
      </div>
    </div>
  )
}

function FaqTab() {
  const [activeCat, setActiveCat] = useState<FaqCategory | 'All'>('All')
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const filtered = useMemo(
    () => activeCat === 'All' ? FAQ_ENTRIES : FAQ_ENTRIES.filter((e) => e.category === activeCat),
    [activeCat]
  )

  return (
    <div style={{ maxWidth: 720 }}>
      {/* Category pills */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 24 }}>
        {(['All', ...FAQ_CATEGORIES] as const).map((cat) => (
          <button
            key={cat}
            onClick={() => setActiveCat(cat)}
            style={{
              borderRadius: 'var(--radius-pill)',
              border: '1px solid var(--border-panel)',
              background: activeCat === cat ? 'var(--accent-blue-bright)' : 'var(--bg-surface-2)',
              color: 'var(--text-primary)',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: activeCat === cat ? 600 : 400,
              padding: '5px 14px',
              transition: 'background 0.15s ease',
            }}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Accordion entries */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {filtered.map((entry) => (
          <FaqItem
            key={entry.id}
            entry={entry}
            isOpen={expandedId === entry.id}
            onToggle={() => setExpandedId(expandedId === entry.id ? null : entry.id)}
          />
        ))}
      </div>
    </div>
  )
}

// ── Keyboard Shortcuts tab ─────────────────────────────────────────────────
function ShortcutsTab() {
  const byCategory = useMemo(() => getShortcutsByCategory(), [])

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: '8px 40px',
        maxWidth: 900,
      }}
    >
      {SHORTCUT_CATEGORIES.map((cat: ShortcutCategory) => {
        const shortcuts = byCategory.get(cat) ?? []
        if (shortcuts.length === 0) return null
        return (
          <div key={cat} style={{ marginBottom: 24 }}>
            <h3
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                margin: '0 0 12px 0',
                fontSize: 12,
                fontWeight: 700,
                color: 'var(--accent-blue-bright)',
                fontFamily: 'var(--font-mono)',
                textTransform: 'uppercase',
                letterSpacing: '2px',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center' }} aria-hidden="true">
                {getShortcutCategoryIcon(cat)}
              </span>
              {cat}
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {shortcuts.map((s) => (
                <div
                  key={s.keys}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '7px 10px',
                    borderRadius: 'var(--radius-sm)',
                    transition: 'background 0.1s ease',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-surface-2)' }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                >
                  <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{s.description}</span>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-surface-2)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '2px 8px',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                      marginLeft: 12,
                    }}
                  >
                    {s.keys}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── HelpScreen ─────────────────────────────────────────────────────────────
export default function HelpScreen() {
  const [activeTab, setActiveTab] = useState<HelpTab>('getting-started')

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: 'var(--bg-base)',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '20px 32px 0 32px',
          borderBottom: '1px solid var(--border-panel)',
          flexShrink: 0,
        }}
      >
        <h1
          style={{
            color: 'var(--text-primary)',
            fontSize: 22,
            fontWeight: 700,
            margin: '0 0 16px 0',
            fontFamily: 'var(--font-ui)',
          }}
        >
          Help & Documentation
        </h1>
      </div>

      {/* Tab bar */}
      <div
        style={{
          display: 'flex',
          gap: 4,
          padding: '12px 32px 0 32px',
          borderBottom: '1px solid var(--border-panel)',
          flexShrink: 0,
        }}
      >
        {(Object.keys(TAB_LABELS) as HelpTab[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              padding: '8px 18px',
              background: 'none',
              border: 'none',
              borderBottom: activeTab === tab
                ? '2px solid var(--accent-blue-bright)'
                : '2px solid transparent',
              color: activeTab === tab ? 'var(--text-primary)' : 'var(--text-secondary)',
              cursor: 'pointer',
              fontSize: 14,
              fontWeight: activeTab === tab ? 600 : 400,
              marginBottom: -1,
              transition: 'color 0.15s ease',
              fontFamily: 'var(--font-ui)',
            }}
          >
            {TAB_LABELS[tab]}
          </button>
        ))}
      </div>

      {/* Content */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '28px 32px' }}>
        {activeTab === 'getting-started' && <GettingStartedTab />}
        {activeTab === 'faq' && <FaqTab />}
        {activeTab === 'shortcuts' && <ShortcutsTab />}
      </div>
    </div>
  )
}
