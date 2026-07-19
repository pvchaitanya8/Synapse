import React, { useMemo } from 'react'
import { useSynixStore } from '../store/synixStore'
import { useWorkspaceStore } from '../store/workspaceStore'

interface RelatedNotesPanelProps {
  pageId: string
  vaultId: string
}

export default function RelatedNotesPanel({ pageId, vaultId }: RelatedNotesPanelProps) {
  const ghostLinks = useSynixStore((s) => s.ghostLinks)
  const promoteGhostLink = useSynixStore((s) => s.promoteGhostLink)
  const updateGhostLinkStatus = useSynixStore((s) => s.updateGhostLinkStatus)
  const pages = useWorkspaceStore((s) => s.pages)
  const setActivePage = useWorkspaceStore((s) => s.setActivePage)

  const [isOpen, setIsOpen] = React.useState(true)

  // Group links by similarity tier
  const { strongMatches, relatedMatches } = useMemo(() => {
    const strong: typeof ghostLinks = []
    const related: typeof ghostLinks = []

    for (const link of ghostLinks) {
      if (link.similarity_score > 0.8) {
        strong.push(link)
      } else {
        related.push(link)
      }
    }

    return { strongMatches: strong, relatedMatches: related }
  }, [ghostLinks])

  if (ghostLinks.length === 0) return null

  // Resolve the "other" page for each link (the one that is NOT the current page)
  const resolveTarget = (link: typeof ghostLinks[0]) => {
    const targetId = link.source_page_id === pageId ? link.target_page_id : link.source_page_id
    const targetPage = pages.find((p) => p.id === targetId)
    return { targetId, targetPage }
  }

  const renderLinkItem = (link: typeof ghostLinks[0]) => {
    const { targetId, targetPage } = resolveTarget(link)
    return (
      <div
        key={link.id}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '6px 10px',
          borderRadius: 'var(--radius-sm, 6px)',
          backgroundColor: 'var(--surface-2)',
          transition: 'background-color 0.15s ease',
          cursor: 'default',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.backgroundColor = 'var(--surface-3)'
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.backgroundColor = 'var(--surface-2)'
        }}
      >
        {/* Clickable page title — navigates */}
        <button
          onClick={() => setActivePage(targetId)}
          style={{
            flex: 1,
            textAlign: 'left',
            background: 'none',
            border: 'none',
            color: 'var(--text-secondary)',
            fontSize: '0.82rem',
            cursor: 'pointer',
            padding: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={`Navigate to "${targetPage?.title ?? 'Unknown'}"`}
        >
          📄 {targetPage?.title ?? 'Unknown Page'}
          <span style={{ marginLeft: '6px', fontSize: '0.7rem', color: 'var(--text-muted)' }}>
            {(link.similarity_score * 100).toFixed(0)}%
          </span>
        </button>

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: '2px', flexShrink: 0 }}>
          {/* Promote to KG Edge */}
          <button
            onClick={() => void promoteGhostLink(link.id, vaultId)}
            title="Link permanently (saves to Knowledge Graph)"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--accent)',
              cursor: 'pointer',
              padding: '2px 4px',
              fontSize: '0.8rem',
              lineHeight: 1,
              borderRadius: 'var(--radius-sm, 4px)',
              transition: 'background-color 0.15s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--accent-surface)'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent'
            }}
          >
            🔗
          </button>

          {/* Dismiss */}
          <button
            onClick={() => void updateGhostLinkStatus(link.id, 'dismissed')}
            title="Dismiss suggestion"
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '2px 4px',
              fontSize: '0.8rem',
              lineHeight: 1,
              borderRadius: 'var(--radius-sm, 4px)',
              transition: 'background-color 0.15s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--surface-3)'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent'
            }}
          >
            ✕
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      style={{
        marginTop: '24px',
        borderRadius: 'var(--radius-md, 8px)',
        border: '1px dashed var(--border)',
        overflow: 'hidden',
      }}
    >
      {/* Header / Toggle */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          color: 'var(--text-muted)',
          fontSize: '0.75rem',
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          🔗 Related Notes
          <span
            style={{
              backgroundColor: 'var(--accent-surface)',
              color: 'var(--accent)',
              padding: '1px 6px',
              borderRadius: '10px',
              fontSize: '0.65rem',
              fontWeight: 500,
            }}
          >
            {ghostLinks.length}
          </span>
        </span>
        <span style={{ fontSize: '0.7rem', transition: 'transform 0.15s ease', transform: isOpen ? 'rotate(0deg)' : 'rotate(-90deg)' }}>
          ▼
        </span>
      </button>

      {isOpen && (
        <div style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {/* Strong Matches (>80%) */}
          {strongMatches.length > 0 && (
            <div>
              <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginBottom: '4px', fontWeight: 500 }}>
                🟢 Strong Match
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {strongMatches.map(renderLinkItem)}
              </div>
            </div>
          )}

          {/* Related (60-80%) */}
          {relatedMatches.length > 0 && (
            <div>
              <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginBottom: '4px', fontWeight: 500 }}>
                🔵 Related
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {relatedMatches.map(renderLinkItem)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
