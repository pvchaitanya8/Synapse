import { useEffect, useMemo, useRef, useState } from 'react'
import { useTagStore } from '../store/tagStore'
import type { EntityTag, Tag } from '../types/workspace'
import { TOKEN_ACCENT_PURPLE } from '../utils/tokens'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import { keepCaptureTag, reconcileCaptureTag, refreshCaptureTags, type CaptureTagChange } from '../platform/captureTagRecovery'
import { removeDraft } from '../platform/drafts'

type EntityType = 'page' | 'canvas' | 'quest' | 'calendar_event' | 'q_card'

type TagManagerProps = {
  entityType: EntityType
  entityId: string
  vaultId: string
  readOnly?: boolean
}

function normalizeTagName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export default function TagManager({ entityType, entityId, vaultId, readOnly = false }: TagManagerProps) {
  const tags = useTagStore((state) => state.tags)
  const entityTags = useTagStore((state) => state.entityTags)
  const loadTags = useTagStore((state) => state.loadTags)
  const loadEntityTagsForEntity = useTagStore((state) => state.loadEntityTagsForEntity)
  const createTag = useTagStore((state) => state.createTag)
  const applyTag = useTagStore((state) => state.applyTag)
  const removeTag = useTagStore((state) => state.removeTag)

  const pickerButton = useRef<HTMLButtonElement>(null)
  const activeChange = useRef<AbortController | null>(null)
  useEffect(() => () => activeChange.current?.abort(), [])
  const [isOpen, setIsOpen] = useState(false)
  const [newTagName, setNewTagName] = useState('')
  const [newTagColor, setNewTagColor] = useState(TOKEN_ACCENT_PURPLE)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [applyingTagId, setApplyingTagId] = useState<string | null>(null)
  const [removingEntityTagId, setRemovingEntityTagId] = useState<string | null>(null)
  const [isCreatingTag, setIsCreatingTag] = useState(false)

  useEffect(() => {
    void Promise.all([loadTags(vaultId), loadEntityTagsForEntity(entityType, entityId)]).catch((error) => {
      setErrorMessage(getErrorMessage(error, 'Could not load tags.'))
    })
  }, [loadTags, loadEntityTagsForEntity, vaultId, entityType, entityId])

  const vaultTags = useMemo(
    () => tags.filter((tag) => tag.vault_id === vaultId && !tag.is_deleted).sort((a, b) => a.name.localeCompare(b.name)),
    [tags, vaultId],
  )

  const currentEntityTags = useMemo(
    () => entityTags.filter((item) => item.entity_type === entityType && item.entity_id === entityId && !item.is_deleted),
    [entityTags, entityType, entityId],
  )

  const appliedTagIds = useMemo(() => new Set(currentEntityTags.map((item) => item.tag_id)), [currentEntityTags])

  const appliedTags = useMemo(
    () =>
      currentEntityTags
        .map((entityTag) => ({
          entityTag,
          tag: vaultTags.find((tag) => tag.id === entityTag.tag_id) ?? null,
        }))
        .filter((item): item is { entityTag: EntityTag; tag: Tag } => item.tag !== null),
    [currentEntityTags, vaultTags],
  )

  const availableTags = useMemo(() => vaultTags.filter((tag) => !appliedTagIds.has(tag.id)), [vaultTags, appliedTagIds])
  const normalizedNewTagName = normalizeTagName(newTagName)
  const duplicateNewTag = useMemo(
    () => vaultTags.find((tag) => normalizeTagName(tag.name).toLocaleLowerCase() === normalizedNewTagName.toLocaleLowerCase()),
    [normalizedNewTagName, vaultTags],
  )
  const createDisabled = isCreatingTag || !normalizedNewTagName || Boolean(duplicateNewTag)
  const hasPendingAction = isCreatingTag || Boolean(applyingTagId) || Boolean(removingEntityTagId)

  const changeCaptureTag = async (choice: CaptureTagChange, tagId?: string) => {
    if (activeChange.current) return
    const request = new AbortController(), guard = browserSessionGuard()
    const current = () => { guard(); request.signal.throwIfAborted() }
    activeChange.current = request
    try {
      const label = choice.action === 'create' ? choice.name : vaultTags.find(tag => tag.id === tagId)?.name ?? ''
      const retained = await keepCaptureTag(vaultId, entityId, choice, label, request.signal)
      current()
      try {
        await reconcileCaptureTag(retained, request.signal, false)
      } catch (failure) {
        current()
        throw new Error(failure instanceof BrowserRequestError && failure.status < 500
          ? failure.message + ' Check the original tag change in Recovery.'
          : 'The tag outcome is unknown. Check the original tag change in Recovery.')
      }
      const cleared = await removeDraft(retained.key, retained.generation).catch(() => false)
      current()
      await refreshCaptureTags(vaultId, entityId).catch(() => {
        throw new Error('The tag change was saved. Reopen Capture to refresh its tags.')
      })
      current()
      if (!cleared) throw new Error('The tag change was saved. Its original receipt remains in Recovery.')
    } finally {
      if (activeChange.current === request) activeChange.current = null
    }
  }

  const handleApplyTag = async (tagId: string) => {
    setErrorMessage(null)
    setApplyingTagId(tagId)
    try {
      if (entityType === 'q_card') await changeCaptureTag({ action: 'assign', tag_id: tagId }, tagId)
      else await applyTag(tagId, entityType, entityId)
    } catch (error) {
      setErrorMessage(getErrorMessage(error, 'Could not apply tag.'))
    } finally {
      setApplyingTagId(null)
    }
  }

  const handleRemoveTag = async (entityTagId: string, tagId: string) => {
    setErrorMessage(null)
    setRemovingEntityTagId(entityTagId)
    try {
      if (entityType === 'q_card') await changeCaptureTag({ action: 'remove', link_id: entityTagId }, tagId)
      else await removeTag(entityTagId, entityType, entityId, tagId)
    } catch (error) {
      setErrorMessage(getErrorMessage(error, 'Could not remove tag.'))
    } finally {
      setRemovingEntityTagId(null)
    }
  }

  const handleCreateTag = async () => {
    if (!normalizedNewTagName) {
      setErrorMessage('Tag name is required.')
      return
    }
    if (duplicateNewTag) {
      setErrorMessage('A tag with this name already exists in this vault.')
      return
    }

    setErrorMessage(null)
    setIsCreatingTag(true)
    try {
      if (entityType === 'q_card') await changeCaptureTag({ action: 'create', name: normalizedNewTagName, color: newTagColor })
      else {
        const tag = await createTag(vaultId, normalizedNewTagName, newTagColor)
        await applyTag(tag.id, entityType, entityId)
      }
      setNewTagName('')
    } catch (error) {
      setErrorMessage(getErrorMessage(error, 'Could not create tag.'))
    } finally {
      setIsCreatingTag(false)
    }
  }

  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-3">
      {errorMessage && (
        <div role="alert" className="mb-2 rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[color-mix(in_oklab,var(--color-danger)_12%,var(--bg-surface-1))] px-2 py-1.5 text-xs text-[var(--color-danger)]">
          {errorMessage}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {appliedTags.length === 0 && <span className="text-xs text-[var(--text-muted)]">No tags applied yet.</span>}
        {appliedTags.map(({ entityTag, tag }) => (
          <span key={entityTag.id}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-0.5 text-xs text-[var(--text-primary)]">
              {tag.color && /^#[0-9a-fA-F]{6}$/.test(tag.color) && (
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full border border-[var(--border-subtle)]"
                  style={{ backgroundColor: tag.color }} />
              )}
              {tag.icon_emoji ? `${tag.icon_emoji} ` : ''}
              {tag.name}
              {!readOnly && <button type="button"
                aria-label={`Remove tag ${tag.name}`}
                className="rounded-[var(--radius-sm)] px-1 text-[10px] leading-none transition-colors hover:bg-[var(--bg-surface-2)] disabled:cursor-not-allowed disabled:opacity-60"
                disabled={hasPendingAction}
                onClick={event => {
                  // The selected chip can disappear during the read that follows its removal.
                  if (document.activeElement === event.currentTarget) pickerButton.current?.focus()
                  void handleRemoveTag(entityTag.id, tag.id)
                }}
                title="Remove tag"
              >
                {removingEntityTagId === entityTag.id ? '...' : 'x'}
              </button>}
          </span>
        ))}
      </div>

      {!readOnly && <div className="relative mt-3">
        <button type="button"
          ref={pickerButton}
          aria-label="Add tag"
          aria-expanded={isOpen}
          className="rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1 text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          aria-disabled={hasPendingAction || undefined}
          onClick={() => { if (!hasPendingAction) setIsOpen(previous => !previous) }}
        >
          + Add Tag
        </button>

        {isOpen && (
          <div
            role="group"
            aria-label="Tag selector"
            className={entityType === 'q_card'
              ? 'capture-tag-picker'
              : 'absolute left-0 top-9 z-20 w-72 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] p-3 shadow-lg'}
          >
            <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Apply Existing</div>
            <div className="max-h-32 overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-1">
              {availableTags.length === 0 ? (
                <div className="px-2 py-1 text-xs text-[var(--text-muted)]">
                  {vaultTags.length ? 'All vault tags are already applied.' : 'No tags in this Vault yet.'}
                </div>
              ) : (
                availableTags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"

                    aria-label={`Apply tag ${tag.name}`}
                    className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={hasPendingAction}
                    onClick={() => void handleApplyTag(tag.id)}
                  >
                    <span>{applyingTagId === tag.id ? 'Applying...' : `${tag.icon_emoji ? `${tag.icon_emoji} ` : ''}${tag.name}`}</span>
                    {tag.color && (
                      <span
                        aria-hidden="true"
                        className="h-3 w-3 rounded-full border border-[var(--border-subtle)]"
                        style={{ backgroundColor: tag.color }}
                      />
                    )}
                  </button>
                ))
              )}
            </div>

            <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">Create New</div>
              <div className="flex items-center gap-2">
                <input
                  aria-label="New tag name"
                  maxLength={entityType === "q_card" ? 60 : undefined}
                  value={newTagName}
                  onKeyDown={event => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                    event.preventDefault()
                    if (!createDisabled && !hasPendingAction) void handleCreateTag()
                  }}
                  onChange={(event) => {
                    setNewTagName(event.target.value)
                    setErrorMessage(null)
                  }}
                  placeholder="Tag name"
                  className="flex-1 rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-base)] px-2 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-blue-bright)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={isCreatingTag}
                />
                <input
                  type="color"
                  value={newTagColor}
                  onChange={(event) => setNewTagColor(event.target.value)}
                  className="h-8 w-10 rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-base)]"
                  aria-label="Tag color"
                  disabled={isCreatingTag}
                />
              </div>
              {duplicateNewTag && (
                <p className="mt-1 text-xs text-[var(--color-warning)]">That tag already exists in this vault.</p>
              )}
              <button

                type="button"
                aria-label="Create and apply new tag"
                aria-busy={isCreatingTag}
                disabled={createDisabled}
                className="mt-2 w-full rounded-[var(--radius-sm)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] px-2 py-1.5 text-sm text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)] disabled:cursor-not-allowed disabled:opacity-60"
                onClick={() => void handleCreateTag()}
              >
                {isCreatingTag ? 'Creating...' : 'Create And Apply'}
              </button>
            </div>
          </div>
        )}
      </div>}
    </div>
  )
}
