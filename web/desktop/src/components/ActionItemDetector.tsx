import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { useWorkspaceStore } from '../store/workspaceStore'

interface ActionItem {
  text: string
  blockId: string
}

// Patterns that indicate actionable language
const ACTION_PATTERNS = [
  /\bTODO:?\s*(.+)/i,
  /\[ \]\s*(.+)/,
  /\bneed to\b\s*(.+)/i,
  /\bshould\b\s*(.+)/i,
  /\bmust\b\s*(.+)/i,
  /\baction item:?\s*(.+)/i,
  /\bremember to\b\s*(.+)/i,
]

interface ActionItemDetectorProps {
  pageId: string
}

export default function ActionItemDetector({ pageId }: ActionItemDetectorProps) {
  const blocks = useWorkspaceStore((s) => s.blocks)
  const [items, setItems] = useState<ActionItem[]>([])
  const [isVisible, setIsVisible] = useState(false)
  const [isDismissed, setIsDismissed] = useState(false)
  const lastScanRef = useRef<string>('')
  const lastPageIdRef = useRef(pageId)

  const pageBlocks = useMemo(
    () => blocks.filter((b) => b.page_id === pageId && !b.is_deleted),
    [blocks, pageId],
  )

  const scanBlocks = useCallback(() => {
    if (lastPageIdRef.current !== pageId) {
      lastPageIdRef.current = pageId
      lastScanRef.current = ''
      setIsDismissed(false)
    }

    // Build a content fingerprint to avoid rescanning unchanged content
    const fingerprint = pageBlocks.map((b) => b.content_hash || b.content).join('|')
    if (fingerprint === lastScanRef.current) return
    lastScanRef.current = fingerprint

    const detected: ActionItem[] = []
    for (const block of pageBlocks) {
      // Try to extract plain text from JSON content
      let text = block.content
      try {
        const parsed = JSON.parse(block.content)
        text = extractPlainText(parsed)
      } catch {
        // Plain text block
      }

      for (const pattern of ACTION_PATTERNS) {
        const match = text.match(pattern)
        if (match && match[1]) {
          detected.push({
            text: match[1].trim().slice(0, 120),
            blockId: block.id,
          })
          break // One match per block
        }
      }
    }

    if (detected.length > 0) {
      setItems(detected)
      setIsVisible(true)
      setIsDismissed(false)
    } else {
      setItems([])
      setIsVisible(false)
    }
  }, [pageBlocks, pageId])

  // Debounced scan after block changes (3s)
  useEffect(() => {
    const timer = setTimeout(scanBlocks, 3000)
    return () => clearTimeout(timer)
  }, [scanBlocks])

  if (!isVisible || isDismissed || items.length === 0) return null

  return (
    <div
      style={{
        position: 'fixed',
        bottom: '24px',
        right: '24px',
        maxWidth: '340px',
        backgroundColor: 'var(--bg-surface-2)',
        border: '1px solid var(--border-panel)',
        borderRadius: 'var(--radius-md, 8px)',
        boxShadow: 'var(--glow-panel)',
        padding: '14px',
        zIndex: 40,
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
          📋 {items.length} action item{items.length > 1 ? 's' : ''} detected
        </span>
        <button
          onClick={() => setIsDismissed(true)}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: '0.8rem',
            padding: '2px',
          }}
          title="Dismiss"
        >
          ✕
        </button>
      </div>

      {/* Items list */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '180px', overflowY: 'auto' }}>
        {items.slice(0, 5).map((item, idx) => (
          <div
            key={`${item.blockId}-${idx}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '6px',
              padding: '4px 8px',
              borderRadius: 'var(--radius-sm, 4px)',
              backgroundColor: 'var(--bg-surface-3)',
              fontSize: '0.75rem',
              color: 'var(--text-secondary)',
            }}
          >
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.text}
            </span>
          </div>
        ))}
      </div>

      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textAlign: 'center' }}>
        Use Synix Chat to create quests from these items
      </div>
    </div>
  )
}

/** Recursively extract text from TipTap JSON content. */
function extractPlainText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(extractPlainText).join(' ')
  if (typeof value === 'object' && value !== null) {
    const obj = value as Record<string, unknown>
    const parts: string[] = []
    if (typeof obj.text === 'string') parts.push(obj.text)
    if (obj.content) parts.push(extractPlainText(obj.content))
    return parts.join(' ')
  }
  return ''
}
