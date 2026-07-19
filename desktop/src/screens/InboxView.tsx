import { useEffect, useMemo, useState } from 'react'
import AirGapBlocker from '../components/AirGapBlocker'
import { useCaptureStore } from '../store/captureStore'
import { useQuestStore } from '../store/questStore'
import { useWorkspaceStore } from '../store/workspaceStore'

type TriageFormState = {
  captureId: string
  targetType: 'page' | 'quest'
  vaultId: string
  folderId: string
  collectionId: string
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString()
}

function truncateBody(value: string): string {
  return value.length > 220 ? `${value.slice(0, 220)}...` : value
}

export default function InboxView() {
  const activeVault = useWorkspaceStore((state) =>
    state.vaults.find((v) => v.id === state.activeVaultId)
  )
  const isLocalVaultActive = activeVault?.vault_type === 'local'

  const captures = useCaptureStore((state) => state.captures)
  const loadCaptures = useCaptureStore((state) => state.loadCaptures)
  const triageCapture = useCaptureStore((state) => state.triageCapture)

  const vaults = useWorkspaceStore((state) => state.vaults)
  const folders = useWorkspaceStore((state) => state.folders)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const loadFolders = useWorkspaceStore((state) => state.loadFolders)

  const collections = useQuestStore((state) => state.collections)
  const loadCollections = useQuestStore((state) => state.loadCollections)

  const [formState, setFormState] = useState<TriageFormState | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const untriagedCaptures = useMemo(
    () => captures.filter((capture) => !capture.is_deleted && !capture.is_triaged),
    [captures],
  )

  useEffect(() => {
    if (isLocalVaultActive || captures.length > 0) {
      return
    }
    void loadCaptures()
      .then(() => setLoadError(null))
      .catch((error) => setLoadError(String(error)))
  }, [captures.length, loadCaptures, isLocalVaultActive])

  useEffect(() => {
    if (!formState?.vaultId) {
      return
    }

    if (formState.targetType === 'page') {
      void loadFolders(formState.vaultId).catch((error) => setSubmitError(String(error)))
      return
    }

    void loadCollections(formState.vaultId).catch((error) => setSubmitError(String(error)))
  }, [formState, loadCollections, loadFolders])

  const openTriageForm = (captureId: string, targetType: 'page' | 'quest', captureVaultId: string | null) => {
    const defaultVaultId = captureVaultId ?? activeVaultId ?? vaults[0]?.id ?? ''
    setSubmitError(null)
    setFormState({
      captureId,
      targetType,
      vaultId: defaultVaultId,
      folderId: '',
      collectionId: '',
    })
  }

  const handleConfirm = async () => {
    if (!formState || !formState.vaultId || isSubmitting) {
      return
    }

    setIsSubmitting(true)
    setSubmitError(null)
    try {
      await triageCapture(
        formState.captureId,
        formState.targetType,
        formState.vaultId,
        formState.folderId || undefined,
        formState.collectionId || undefined,
      )
      setFormState(null)
    } catch (error) {
      setSubmitError(String(error))
    } finally {
      setIsSubmitting(false)
    }
  }

  if (isLocalVaultActive) {
    return <AirGapBlocker feature="Inbox" />
  }

  return (
    <section className="mx-auto max-w-4xl px-6 py-6">
      <header className="mb-5 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">Inbox</h1>
          <p className="text-sm text-[var(--text-muted)]">Review quick captures and file them into Pages or Quests.</p>
        </div>
      </header>

      {loadError ? (
        <div className="mb-4 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-3 py-2 text-sm text-[var(--color-danger)]">
          {loadError}
        </div>
      ) : null}

      <div className="space-y-4">
        {untriagedCaptures.length === 0 ? (
          <div className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-1)] px-5 py-8 text-center text-[var(--text-muted)]">
            Inbox is clear. New captures will show up here.
          </div>
        ) : (
          untriagedCaptures.map((capture) => {
            const isFormOpen = formState?.captureId === capture.id
            const folderOptions = folders.filter(
              (folder) => folder.vault_id === (formState?.vaultId ?? '') && !folder.is_deleted,
            )
            const collectionOptions = collections.filter(
              (collection) => collection.vault_id === (formState?.vaultId ?? '') && !collection.is_deleted,
            )

            return (
              <article
                key={capture.id}
                className="rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-1)] p-4"
              >
                <div className="mb-2 flex items-start justify-between gap-3">
                  <h2 className="text-base font-semibold text-[var(--text-primary)]">
                    {capture.title || 'Untitled capture'}
                  </h2>
                  <span className="rounded-full border border-[var(--border-default)] bg-[var(--surface-2)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
                    {capture.source}
                  </span>
                </div>

                <p className="mb-2 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">{truncateBody(capture.body)}</p>
                <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                  <span>{formatTime(capture.created_at)}</span>
                  {capture.is_pinned ? <span>Pinned</span> : null}
                  {capture.reminder_at ? <span>Reminder</span> : null}
                  <span className="rounded-[var(--radius-pill)] px-2 py-0.5" style={{ background: `var(--capture-color-${capture.color || 'default'})` }}>
                    {capture.color || 'default'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-2)]"
                    onClick={() => openTriageForm(capture.id, 'page', capture.vault_id)}
                  >
                    File as Page
                  </button>
                  <button
                    className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-2)]"
                    onClick={() => openTriageForm(capture.id, 'quest', capture.vault_id)}
                  >
                    File as Quest
                  </button>
                </div>

                {isFormOpen && formState ? (
                  <div className="mt-3 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-2)] p-3">
                    {submitError ? (
                      <div className="mb-3 rounded-[var(--radius-sm)] border border-[var(--color-danger)] px-3 py-2 text-xs text-[var(--color-danger)]">
                        {submitError}
                      </div>
                    ) : null}
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="text-xs text-[var(--text-secondary)]">
                        Vault
                        <select
                          className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)]"
                          value={formState.vaultId}
                          onChange={(event) => {
                            setSubmitError(null)
                            setFormState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    vaultId: event.target.value,
                                    folderId: '',
                                    collectionId: '',
                                  }
                                : prev,
                            )
                          }}
                        >
                          <option value="">Select vault</option>
                          {vaults.map((vault) => (
                            <option key={vault.id} value={vault.id}>
                              {vault.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      {formState.targetType === 'page' ? (
                        <label className="text-xs text-[var(--text-secondary)]">
                          Folder
                          <select
                            className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)]"
                            value={formState.folderId}
                            onChange={(event) => {
                              setSubmitError(null)
                              setFormState((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      folderId: event.target.value,
                                    }
                                  : prev,
                              )
                            }}
                          >
                            <option value="">Unfiled</option>
                            {folderOptions.map((folder) => (
                              <option key={folder.id} value={folder.id}>
                                {folder.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <label className="text-xs text-[var(--text-secondary)]">
                          Collection
                          <select
                            className="mt-1 w-full rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-1)] px-2 py-1.5 text-sm text-[var(--text-primary)]"
                            value={formState.collectionId}
                            onChange={(event) => {
                              setSubmitError(null)
                              setFormState((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      collectionId: event.target.value,
                                    }
                                  : prev,
                              )
                            }}
                          >
                            <option value="">No collection</option>
                            {collectionOptions.map((collection) => (
                              <option key={collection.id} value={collection.id}>
                                {collection.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>

                    <div className="mt-3 flex items-center gap-2">
                      <button
                        className="rounded-[var(--radius-sm)] bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--text-on-accent)] disabled:opacity-60"
                        disabled={!formState.vaultId || isSubmitting}
                        onClick={() => void handleConfirm()}
                      >
                        {isSubmitting ? 'Saving...' : 'Confirm'}
                      </button>
                      <button
                        className="rounded-[var(--radius-sm)] border border-[var(--border-default)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-1)]"
                        onClick={() => {
                          setSubmitError(null)
                          setFormState(null)
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : null}
              </article>
            )
          })
        )}
      </div>
    </section>
  )
}
