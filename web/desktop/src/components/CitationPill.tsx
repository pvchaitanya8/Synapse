import { memo, useMemo } from 'react'
import type { PageRef } from '../types/synix'
import { useSynixStore } from '../store/synixStore'
import { Tooltip } from './ui/Tooltip'
import { ArrowUpRight, CalendarDays, CheckSquare, FileText, Inbox } from './ui/icons'

type CitationPillProps = {
  source: PageRef
  index: number
}

const CitationPill = memo(function CitationPill({ source, index }: CitationPillProps) {
  const openCitationSource = useSynixStore((state) => state.openCitationSource)
  const title = source.label || source.page_title || 'Untitled'
  const kind = source.entity_type === 'quest' ? 'Quest' : source.entity_type === 'calendar_event' ? 'Calendar event'
    : source.entity_type === 'capture' || source.entity_type === 'q_card' ? 'Capture' : 'Page'
  const SourceIcon = kind === 'Quest' ? CheckSquare : kind === 'Calendar event' ? CalendarDays : kind === 'Capture' ? Inbox : FileText
  const preview = useMemo(() => {
    const excerpt = source.excerpt.trim()
    return excerpt ? `${kind}: ${title}. ${excerpt.slice(0, 180)}` : `${kind}: ${title}`
  }, [source.excerpt, title, kind])

  return (
    <Tooltip content={preview}>
      <button type="button" className="citation-pill" onClick={() => void openCitationSource(source)}>
        <span>[{index}]</span><SourceIcon size={14} aria-hidden="true" /><strong>{title}</strong><ArrowUpRight size={12} aria-hidden="true" />
      </button>
    </Tooltip>
  )
})

export default CitationPill
