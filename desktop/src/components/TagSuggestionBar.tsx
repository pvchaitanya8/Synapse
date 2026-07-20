import React from 'react'
import { useSynixStore } from '../store/synixStore'
import { useTagStore } from '../store/tagStore'

interface TagSuggestionBarProps {
  pageId: string
  vaultId: string
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export default function TagSuggestionBar({ pageId, vaultId }: TagSuggestionBarProps) {
  const tagSuggestions = useSynixStore((s) => s.tagSuggestions)
  const loadTagSuggestions = useSynixStore((s) => s.loadTagSuggestions)
  const dismissTagSuggestion = useSynixStore((s) => s.dismissTagSuggestion)
  const applyTagSuggestion = useSynixStore((s) => s.applyTagSuggestion)
  const loadEntityTags = useTagStore((s) => s.loadEntityTagsForEntity)

  const [isCollapsed, setIsCollapsed] = React.useState(false)
  const [busyTagId, setBusyTagId] = React.useState<string | null>(null)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)

  React.useEffect(() => {
    void loadTagSuggestions(pageId, vaultId).catch((error) => {
      setErrorMessage(getErrorMessage(error, 'Could not load tag suggestions.'))
    })
  }, [pageId, vaultId, loadTagSuggestions])

  const handleApplySuggestion = async (tagId: string) => {
    setErrorMessage(null)
    setBusyTagId(tagId)
    try {
      await applyTagSuggestion(pageId, tagId, vaultId)
      await loadEntityTags('page', pageId)
    } catch (error) {
      setErrorMessage(getErrorMessage(error, 'Could not apply tag suggestion.'))
    } finally {
      setBusyTagId(null)
    }
  }

  const handleDismissSuggestion = (index: number) => {
    setErrorMessage(null)
    dismissTagSuggestion(index)
  }

  if (tagSuggestions.length === 0 && !errorMessage) return null

  if (isCollapsed) {
    return (
      <button
        onClick={() => setIsCollapsed(false)}
        className="flex items-center gap-1 py-1 text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)]"
      >
        AI suggestions ({tagSuggestions.length})
      </button>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] py-1.5">
      <button
        type="button"
        className="text-[0.7rem] text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)]"
        onClick={() => setIsCollapsed(true)}
      >
        AI:
      </button>

      {errorMessage && (
        <span role="alert" className="rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-2 py-0.5 text-xs text-[var(--color-danger)]">
          {errorMessage}
        </span>
      )}

      {tagSuggestions.map((suggestion, index) => (
        <div
          key={suggestion.tag_id}
          className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--accent-surface)] px-2 py-0.5 text-[0.72rem] text-[var(--text-secondary)]"
        >
          {suggestion.icon_emoji && <span className="text-[0.7rem]">{suggestion.icon_emoji}</span>}
          <span>{suggestion.tag_name}</span>
          <span className="text-[0.6rem] text-[var(--text-muted)] opacity-70">{Math.round(suggestion.confidence * 100)}%</span>
          <button
            type="button"
            disabled={busyTagId !== null}
            onClick={() => void handleApplySuggestion(suggestion.tag_id)}
            title="Apply tag"
            className="px-1 text-[0.7rem] leading-none text-[var(--accent)] transition-colors hover:text-[var(--accent-blue-bright)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busyTagId === suggestion.tag_id ? '...' : 'Apply'}
          </button>
          <button
            type="button"
            disabled={busyTagId !== null}
            onClick={() => handleDismissSuggestion(index)}
            title="Dismiss suggestion"
            className="px-1 text-[0.8rem] leading-none text-[var(--text-muted)] transition-colors hover:text-[var(--text-secondary)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            x
          </button>
        </div>
      ))}
    </div>
  )
}
