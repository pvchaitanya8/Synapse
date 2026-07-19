import { useEffect, useMemo, useRef, useState } from 'react'
import type { PageVersion } from '../types/workspace'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import ConfirmDialog from './ConfirmDialog'
import { useFocusTrap } from '../hooks/useFocusTrap'

type VersionHistoryPanelProps = {
  pageId: string
  pageTitle: string
  vaultId: string
  onClose: () => void
}



function formatDetailTimestamp(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  const time = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const day = date.getDate().toString().padStart(2, '0')
  const month = date.toLocaleString('en-US', { month: 'short' })
  const year = date.getFullYear()
  return `${time} / ${day} ${month} ${year}`
}

type DiffRow = {
  type: 'added' | 'removed' | 'unchanged'
  text: string
}

function buildLineDiff(previous: string, current: string): DiffRow[] {
  const previousLines = previous.split('\n')
  const currentLines = current.split('\n')
  const table: number[][] = Array.from({ length: previousLines.length + 1 }, () =>
    Array.from({ length: currentLines.length + 1 }, () => 0),
  )

  for (let i = previousLines.length - 1; i >= 0; i -= 1) {
    for (let j = currentLines.length - 1; j >= 0; j -= 1) {
      table[i][j] = previousLines[i] === currentLines[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }

  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < previousLines.length && j < currentLines.length) {
    if (previousLines[i] === currentLines[j]) {
      rows.push({ type: 'unchanged', text: currentLines[j] })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push({ type: 'removed', text: previousLines[i] })
      i += 1
    } else {
      rows.push({ type: 'added', text: currentLines[j] })
      j += 1
    }
  }
  while (i < previousLines.length) {
    rows.push({ type: 'removed', text: previousLines[i] })
    i += 1
  }
  while (j < currentLines.length) {
    rows.push({ type: 'added', text: currentLines[j] })
    j += 1
  }
  return rows
}

export default function VersionHistoryPanel({ pageId, pageTitle, onClose }: VersionHistoryPanelProps) {
  const pageVersions = useTagStore((state) => state.pageVersions)
  const loadPageVersions = useTagStore((state) => state.loadPageVersions)
  const deletePageVersion = useTagStore((state) => state.deletePageVersion)

  const restorePageVersion = useWorkspaceStore((state) => state.restorePageVersion)

  const [expandedVersionId, setExpandedVersionId] = useState<string | null>(null)
  const [isRestoring, setIsRestoring] = useState(false)
  const [restoreCandidate, setRestoreCandidate] = useState<PageVersion | null>(null)
  const [deleteCandidate, setDeleteCandidate] = useState<PageVersion | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)

  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, { active: true, onEscape: onClose })

  useEffect(() => {
    void loadPageVersions(pageId)
  }, [loadPageVersions, pageId])

  const versionsForPage = useMemo(
    () =>
      pageVersions
        .filter((version) => version.page_id === pageId)
        .slice()
        .sort((a, b) => b.version_number - a.version_number),
    [pageVersions, pageId],
  )

  const restoreVersion = async (version: PageVersion) => {
    setIsRestoring(true)
    setRestoreError(null)
    try {
      await restorePageVersion(version, pageTitle)
      await loadPageVersions(pageId)
      setRestoreCandidate(null)
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : 'Failed to restore version.')
    } finally {
      setIsRestoring(false)
    }
  }

  const confirmDeleteVersion = async () => {
    if (!deleteCandidate) return
    try {
      await deletePageVersion(deleteCandidate.id, pageId)
      setDeleteCandidate(null)
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : 'Failed to delete version.')
    }
  }

  const handleCopy = (content: string) => {
    void navigator.clipboard.writeText(content)
  }

  const selectedVersion = versionsForPage.find((v) => v.id === expandedVersionId) || versionsForPage[0]
  const previousVersion = selectedVersion
    ? versionsForPage.find((version) => version.version_number < selectedVersion.version_number)
    : null
  const diffRows = useMemo(
    () => selectedVersion ? buildLineDiff(previousVersion?.content_snapshot ?? '', selectedVersion.content_snapshot) : [],
    [previousVersion?.content_snapshot, selectedVersion],
  )
  const diffStats = useMemo(
    () => ({
      added: diffRows.filter((row) => row.type === 'added').length,
      removed: diffRows.filter((row) => row.type === 'removed').length,
    }),
    [diffRows],
  )

  const handleExport = (version: PageVersion) => {
    const blob = new Blob([version.content_snapshot], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${pageTitle || 'page'}-version-${version.version_number}.txt`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex bg-[var(--bg-void)]/70 backdrop-blur-[4px]"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="version-history-title"
        tabIndex={-1}
        className="m-auto flex max-h-[85vh] w-[80vw] max-w-[900px] flex-col overflow-hidden rounded-[var(--radius-card)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-panel)] p-4">
          <h2
            id="version-history-title"
            className="font-ui text-lg font-bold text-[var(--text-primary)]"
          >
            Version History
          </h2>
          <button
            aria-label="Close version history"
            className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {/* Timeline */}
        <div className="flex items-end gap-6 overflow-x-auto border-b border-[var(--border-panel)] p-6 px-8 scrollbar-thin scrollbar-track-transparent scrollbar-thumb-[var(--bg-surface-3)]">
          {versionsForPage.length === 0 ? (
             <div className="text-sm text-[var(--text-muted)]">No saved versions yet.</div>
          ) : (
            versionsForPage.map((version) => {
              const isSelected = selectedVersion?.id === version.id
              return (
                <div key={version.id} className="relative flex flex-col items-center gap-2">
                  <button
                    onClick={() => setExpandedVersionId(version.id)}
                    className="flex flex-col items-center gap-2 transition-transform hover:scale-105"
                  >
                    <div
                      className={`${isSelected ? 'h-10 w-10 bg-[var(--accent-blue-bright)] drop-shadow-[0_0_8px_var(--accent-blue-bright)]' : 'h-7 w-7 bg-[var(--accent-blue-deep)] opacity-70'}`}
                      style={{ clipPath: 'polygon(50% 0%, 100% 38%, 82% 100%, 18% 100%, 0% 38%)' }}
                    />
                    <span className="font-mono text-[0.65rem] text-[var(--text-secondary)]">
                      {new Date(version.created_at).toLocaleDateString()}
                    </span>
                  </button>
                  {isSelected && (
                    <span className="absolute -bottom-6 whitespace-nowrap font-mono text-[0.65rem] text-[var(--text-muted)]">
                      {formatDetailTimestamp(version.created_at)}
                    </span>
                  )}
                </div>
              )
            })
          )}
        </div>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden min-h-[300px]">
          {/* Left Column (60%) */}
          <div className="w-[60%] overflow-y-auto p-6">
            {selectedVersion ? (
              <div className="flex flex-col gap-1 font-mono text-xs">
                {diffRows.map((row, index) => (
                  <div
                    key={`${index}-${row.type}`}
                    className={`rounded-[var(--radius-sm)] px-2 py-1 ${
                      row.type === 'added'
                        ? 'bg-[color-mix(in_oklab,var(--diff-add)_14%,transparent)] text-[var(--diff-add)]'
                        : row.type === 'removed'
                          ? 'bg-[color-mix(in_oklab,var(--diff-remove)_12%,transparent)] text-[var(--diff-remove)]'
                          : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="mr-2 text-[var(--text-muted)]">{row.type === 'added' ? '+' : row.type === 'removed' ? '-' : ' '}</span>
                    <span className="whitespace-pre-wrap">{row.text || ' '}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-sm text-[var(--text-muted)]">Select a version to view its contents.</div>
            )}
          </div>

          {/* Right Column (40%) */}
          <div className="flex w-[40%] flex-col gap-4 border-l border-[var(--border-panel)] bg-[var(--bg-surface-2)] p-6">
            {selectedVersion && (
              <>
                <div className="flex flex-col gap-1">
                  <h3 className="font-ui font-bold text-[var(--text-primary)]">
                    Title: {selectedVersion.version_number ? `Version ${selectedVersion.version_number}` : `Version ${selectedVersion.id.slice(0, 8)}`}
                  </h3>
                  <p className="text-sm text-[var(--text-secondary)]">
                    Message: {selectedVersion.created_by === 'auto' ? 'Auto-save' : 'Manual save'}
                  </p>
                </div>

                {restoreError && (
                  <div
                    role="alert"
                    className="rounded-[var(--radius-sm)] border border-[var(--color-danger)] bg-[var(--bg-surface-1)] px-3 py-2 text-xs text-[var(--color-danger)]"
                  >
                    {restoreError}
                  </div>
                )}

                <div className="flex flex-col gap-1">
                  <p className="text-sm text-[var(--text-primary)]">
                    Changes: <span className="font-bold text-[var(--diff-add)]">+{diffStats.added}</span> additions <span className="font-bold text-[var(--diff-remove)]">-{diffStats.removed}</span> deletions
                  </p>
                  <p className="text-xs leading-5 text-[var(--text-muted)]">
                    Compared with {previousVersion ? `version ${previousVersion.version_number}` : 'an empty baseline'}.
                  </p>
                </div>

                <div className="mt-auto flex items-center justify-end gap-3 pt-4">
                  <button
                    aria-label="Delete this version"
                    className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-danger)] text-[var(--text-primary)] hover:opacity-90 transition-opacity"
                    onClick={() => setDeleteCandidate(selectedVersion)}
                    title="Delete Version"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                      <path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v6" /><path d="M14 11v6" />
                    </svg>
                  </button>
                  <button
                    aria-label="Copy version to clipboard"
                    className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--accent-blue-bright)] text-[var(--text-primary)] hover:opacity-90 transition-opacity"
                    onClick={() => handleCopy(selectedVersion.content_snapshot)}
                    title="Copy to Clipboard"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  </button>
                  <button
                    aria-label="Export this version"
                    className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-3)] border border-[var(--border-panel)] text-[var(--text-primary)] hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)] transition-colors"
                    onClick={() => handleExport(selectedVersion)}
                    title="Export Version"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" />
                    </svg>
                  </button>
                  <button
                    aria-label={isRestoring ? 'Restoring version…' : 'Restore this version'}
                    className="flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-3)] border border-[var(--border-panel)] text-[var(--text-primary)] hover:border-[var(--accent-blue-bright)] hover:text-[var(--accent-blue-bright)] transition-colors disabled:opacity-50"
                    onClick={() => {
                      setRestoreError(null)
                      setRestoreCandidate(selectedVersion)
                    }}
                    disabled={isRestoring}
                    title="Restore Version"
                  >
                    {isRestoring ? (
                      <span className="animate-spin text-xs">⏳</span>
                    ) : (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" />
                      </svg>
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {restoreCandidate && (
        <ConfirmDialog
          title="Restore version?"
          body="This will overwrite the current page content with the selected version. A snapshot of the current page will be saved first."
          confirmLabel="Restore Version"
          isBusy={isRestoring}
          onCancel={() => setRestoreCandidate(null)}
          onConfirm={() => void restoreVersion(restoreCandidate)}
        />
      )}
      {deleteCandidate && (
        <ConfirmDialog
          title="Delete this page version?"
          body={`Version ${deleteCandidate.version_number} of "${pageTitle}" will be removed from version history.`}
          confirmLabel="Delete version"
          isDanger
          onCancel={() => setDeleteCandidate(null)}
          onConfirm={() => void confirmDeleteVersion()}
        />
      )}
    </div>
  )
}
