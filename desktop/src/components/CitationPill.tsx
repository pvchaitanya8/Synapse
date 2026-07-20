import React, { useCallback, useMemo, useState } from 'react'
import type { PageRef } from '../types/synix'
import { useSynixStore } from '../store/synixStore'

type CitationPillProps = {
  source: PageRef
  index: number
}

const CitationPill = React.memo(function CitationPill({ source, index }: CitationPillProps) {
  const [isHovered, setIsHovered] = useState(false)
  const openCitationSource = useSynixStore((s) => s.openCitationSource)

  const handleClick = useCallback(() => {
    openCitationSource(source)
  }, [openCitationSource, source])

  const truncatedTitle = useMemo(() => {
    const title = source.label || source.page_title || 'Untitled'
    return title.length > 28 ? `${title.slice(0, 25)}...` : title
  }, [source.label, source.page_title])

  const tooltipText = useMemo(() => {
    if (!source.excerpt) return source.page_title || 'Untitled'
    return source.excerpt.length > 120 ? `${source.excerpt.slice(0, 117)}...` : source.excerpt
  }, [source.excerpt, source.page_title])

  return (
    <button
      onClick={handleClick}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className="citation-pill"
      title={tooltipText}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '4px 10px',
        borderRadius: 'var(--radius-pill)',
        backgroundColor: 'var(--bg-surface-2)',
        border: '1px solid var(--accent-blue-bright)',
        cursor: 'pointer',
        transition: 'background-color 150ms ease, transform 150ms ease, box-shadow 150ms ease',
        transform: isHovered ? 'translateY(-1px)' : 'translateY(0)',
        boxShadow: isHovered ? 'var(--glow-blue)' : 'none',
        outline: 'none',
      }}
    >
      <span
        style={{
          fontFamily: 'var(--font-mono)',
          fontSize: '0.7rem',
          fontWeight: 600,
          color: 'var(--accent-blue-bright)',
          minWidth: '16px',
          textAlign: 'center',
        }}
      >
        [{index}]
      </span>

      <span
        style={{
          fontSize: '0.75rem',
          fontWeight: 500,
          color: 'var(--text-primary)',
          whiteSpace: 'nowrap',
        }}
      >
        {truncatedTitle}
      </span>

      {isHovered && tooltipText && (
        <div
          style={{
            position: 'absolute',
            bottom: 'calc(100% + 8px)',
            left: '50%',
            transform: 'translateX(-50%)',
            maxWidth: '280px',
            padding: '8px 12px',
            borderRadius: 'var(--radius-md)',
            backgroundColor: 'var(--bg-surface-3)',
            border: '1px solid var(--border-panel)',
            boxShadow: 'var(--glow-panel)',
            fontSize: '0.72rem',
            lineHeight: 1.4,
            color: 'var(--text-secondary)',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            zIndex: 100,
            pointerEvents: 'none',
          }}
        >
          {tooltipText}
          <div
            style={{
              position: 'absolute',
              bottom: '-5px',
              left: '50%',
              transform: 'translateX(-50%) rotate(45deg)',
              width: '8px',
              height: '8px',
              backgroundColor: 'var(--bg-surface-3)',
              borderRight: '1px solid var(--border-panel)',
              borderBottom: '1px solid var(--border-panel)',
            }}
          />
        </div>
      )}
    </button>
  )
})

export default CitationPill
