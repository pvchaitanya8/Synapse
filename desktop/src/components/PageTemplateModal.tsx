import { useEffect, useState } from 'react'
import { CloseIcon } from './icons'
import type { PageTemplate } from '../store/workspaceStore'

function paragraph(text: string): Record<string, unknown> {
  return { type: 'paragraph', content: [{ type: 'text', text }] }
}

function heading(text: string, level: 1 | 2 | 3): Record<string, unknown> {
  return { type: 'heading', attrs: { level }, content: [{ type: 'text', text }] }
}

function bulletList(items: string[]): Record<string, unknown> {
  return {
    type: 'bulletList',
    content: items.map((item) => ({
      type: 'listItem',
      content: [paragraph(item)],
    })),
  }
}

const BUILT_IN_TEMPLATES: PageTemplate[] = [
  {
    id: 'blank',
    name: 'Blank',
    emoji: '📄',
    description: 'Start with an empty page and a single writing block.',
    content: { type: 'doc', content: [] },
  },
  {
    id: 'meeting-notes',
    name: 'Meeting Notes',
    emoji: '📋',
    description: 'Capture context, agenda, decisions, and follow-ups.',
    content: {
      type: 'doc',
      content: [
        heading('Meeting Notes', 1),
        paragraph('Date: '),
        paragraph('Attendees: '),
        heading('Agenda', 2),
        bulletList(['Topic one', 'Topic two', 'Topic three']),
        heading('Decisions', 2),
        bulletList(['Decision owner and rationale']),
        heading('Action Items', 2),
        paragraph('[ ] Owner - next step'),
      ],
    },
  },
  {
    id: 'project-brief',
    name: 'Project Brief',
    emoji: '🎯',
    description: 'Frame goals, scope, milestones, risks, and owners.',
    content: {
      type: 'doc',
      content: [
        heading('Project Brief', 1),
        paragraph('Overview: '),
        heading('Goals', 2),
        bulletList(['Primary outcome', 'Success metric', 'Key constraint']),
        heading('Timeline', 2),
        paragraph('Milestones and target dates: '),
        heading('Risks', 2),
        bulletList(['Risk, impact, mitigation']),
      ],
    },
  },
  {
    id: 'daily-journal',
    name: 'Daily Journal',
    emoji: '📅',
    description: 'Plan the day, track commitments, and close the loop.',
    content: {
      type: 'doc',
      content: [
        heading('Daily Journal', 1),
        paragraph('Date: '),
        heading('Morning Focus', 2),
        bulletList(['Top priority', 'Energy check', 'One thing to avoid']),
        heading('Tasks', 2),
        paragraph('[ ] First task'),
        paragraph('[ ] Second task'),
        heading('Evening Review', 2),
        paragraph('What worked, what changed, what carries forward: '),
      ],
    },
  },
  {
    id: 'research-notes',
    name: 'Research Notes',
    emoji: '🔬',
    description: 'Structure sources, findings, quotes, and references.',
    content: {
      type: 'doc',
      content: [
        heading('Research Notes', 1),
        paragraph('Source: '),
        paragraph('Question: '),
        heading('Key Findings', 2),
        bulletList(['Finding with evidence', 'Open question', 'Contradiction or caveat']),
        heading('Quotes', 2),
        paragraph('Quote - source/page'),
        heading('References', 2),
        bulletList(['Reference link or citation']),
      ],
    },
  },
]

type PageTemplateModalProps = {
  onSelect: (template: PageTemplate) => void | Promise<void>
  onClose: () => void
}

export default function PageTemplateModal({ onSelect, onClose }: PageTemplateModalProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const isCreating = selectedTemplateId !== null

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isCreating) return
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isCreating, onClose])

  const handleSelect = async (template: PageTemplate) => {
    if (isCreating) return
    setSelectedTemplateId(template.id)
    setError(null)
    try {
      await onSelect(template)
    } catch (selectError) {
      setError(selectError instanceof Error ? selectError.message : 'Failed to create the page.')
      setSelectedTemplateId(null)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[color-mix(in_oklab,var(--bg-base)_72%,transparent)] px-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        event.stopPropagation()
        if (isCreating) return
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="page-template-title"
        aria-busy={isCreating}
        className="w-full max-w-2xl rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] p-6 shadow-[var(--glow-panel)]"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between gap-3">
          <div>
            <h2 id="page-template-title" className="font-ui text-lg font-semibold text-[var(--text-primary)]">
              New Page
            </h2>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">Choose a starting structure.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close template picker"
            disabled={isCreating}
            className="flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--color-danger)]"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          {BUILT_IN_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              onClick={() => { void handleSelect(template) }}
              disabled={isCreating}
              className="flex min-h-[136px] flex-col items-start gap-2 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-4 text-left transition-all duration-150 hover:border-[var(--accent-blue-bright)] hover:bg-[var(--accent-surface)] focus:border-[var(--accent-blue-bright)] focus:outline-none disabled:cursor-wait disabled:opacity-70"
            >
              <span className="text-2xl leading-none" aria-hidden="true">{template.emoji}</span>
              <span className="text-sm font-semibold text-[var(--text-primary)]">{template.name}</span>
              <span className="text-xs leading-relaxed text-[var(--text-muted)]">
                {selectedTemplateId === template.id ? 'Creating page...' : template.description}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
