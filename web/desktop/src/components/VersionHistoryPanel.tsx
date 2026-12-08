import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import type { PageVersion } from '../types/workspace'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import ConfirmDialog from './ConfirmDialog'
import { Copy, Download, History, RotateCcw, Trash2, X } from './ui/icons'
import { InspectorFrame } from './ui/InspectorFrame'
import { useOverlayIsolation } from './ui/overlayIsolation'
import { buildLineDiff, snapshotLines } from '../utils/pageVersionDiff'
import { formatPageVersionTime } from '../utils/pageVersionTime'
import { snapshotWordCount } from '../utils/pageWordCount'
import PageRestoreReviewPanel from './PageRestoreReviewPanel'
import { isDesktop } from '../platform/runtime'

type VersionHistoryPanelProps = {
  pageId: string; pageTitle: string; vaultId: string; onClose: () => void
  restoreBlockedReason?: string | null
  onBlocksRestored?: () => void
}
type Deletion = { version: PageVersion; attempt: object }

export default function VersionHistoryPanel({ pageId, pageTitle, vaultId, onClose, restoreBlockedReason, onBlocksRestored }: VersionHistoryPanelProps) {
  const pageVersions = useTagStore(state => state.pageVersions)
  const loadPageVersions = useTagStore(state => state.loadPageVersions)
  const deletePageVersion = useTagStore(state => state.deletePageVersion)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [restoreCandidate, setRestoreCandidate] = useState<PageVersion | null>(null)
  const [deleteCandidate, setDeleteCandidate] = useState<Deletion | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const scope = useRef<object | null>(null)
  const readSequence = useRef(0)
  const writing = useRef<object | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const restoreButton = useRef<HTMLButtonElement>(null)
  const { attach } = useOverlayIsolation()
  const nativeRestoreUnavailable = isDesktop()

  useLayoutEffect(() => {
    const owner = {}
    scope.current = owner
    writing.current = null; setBusy(false)
    setSelectedId(null); setLoading(true); setLoadError(null); setActionError(null); setNotice(null)
    setRestoreCandidate(null); setDeleteCandidate(null)
    return () => { if (scope.current === owner) scope.current = null }
  }, [pageId, vaultId])

  const owned = () => {
    const owner = scope.current, guard = workspaceSessionGuard()
    return () => {
      try { guard(); return owner !== null && scope.current === owner }
      catch { return false }
    }
  }

  const load = useCallback(async () => {
    const owner = scope.current, guard = workspaceSessionGuard(), sequence = ++readSequence.current
    const current = () => {
      try { guard(); return owner !== null && scope.current === owner && sequence === readSequence.current }
      catch { return false }
    }
    setLoading(true); setLoadError(null)
    try { await loadPageVersions(pageId) }
    catch (failure) { if (current()) setLoadError(failure instanceof Error ? failure.message : 'Could not load version history.') }
    finally { if (current()) setLoading(false) }
  }, [loadPageVersions, pageId])
  useEffect(() => { void load() }, [load, vaultId])

  const versions = useMemo(() => pageVersions.filter(version => version.page_id === pageId && !version.is_deleted)
    .slice().sort((a, b) => b.version_number - a.version_number), [pageId, pageVersions])
  const selected = versions.find(version => version.id === selectedId) ?? versions[0]
  const wordCounts = useMemo(() => new Map(versions.map(version => [version.id, snapshotWordCount(version.content_snapshot)])), [versions])
  const previous = selected ? versions.find(version => version.version_number < selected.version_number) : undefined
  const rows = useMemo(() => selected ? buildLineDiff(previous?.content_snapshot ?? '', selected.content_snapshot) : [], [previous?.content_snapshot, selected])
  const stats = useMemo(() => ({ added: rows.filter(row => row.type === 'added').length, removed: rows.filter(row => row.type === 'removed').length }), [rows])
  const unverified = loading || Boolean(loadError)
  const cancelRestore = () => {
    if (writing.current) return
    const current = owned()
    setRestoreCandidate(null); setActionError(null)
    requestAnimationFrame(() => { if (current()) restoreButton.current?.focus() })
  }
  const close = () => {
    if (writing.current || deleteCandidate) return
    if (restoreCandidate) cancelRestore()
    else onClose()
  }

  const remove = async (candidate: Deletion) => {
    if (writing.current || unverified) return
    const current = owned()
    const attempt = {}
    writing.current = attempt; setBusy(true); setActionError(null); setNotice(null)
    try {
      await deletePageVersion(candidate.version.id, pageId, candidate.attempt)
      if (current()) { setDeleteCandidate(null); setNotice('Page version deleted.') }
    } catch (failure) { if (current()) setActionError(failure instanceof Error ? failure.message : 'The result is uncertain. Retry the original deletion or review its recovery draft.') }
    finally { if (writing.current === attempt) writing.current = null; if (current()) setBusy(false) }
  }

  const copy = async (version: PageVersion) => {
    const current = owned()
    if (!current()) return
    setActionError(null); setNotice(null)
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable. Export this version instead.')
      await navigator.clipboard.writeText(snapshotLines(version.content_snapshot).join('\n'))
      if (current()) setNotice('Version copied.')
    } catch { if (current()) setActionError('Could not copy this version. Allow clipboard access or use Export.') }
  }

  const exportVersion = (version: PageVersion) => {
    const current = owned()
    let url: string | undefined
    try {
      if (!current()) return
      url = URL.createObjectURL(new Blob([JSON.stringify({ schema_version: 1, page_version: version }, null, 2)], { type: 'application/json;charset=utf-8' }))
      const anchor = document.createElement('a')
      anchor.href = url; anchor.download = `${pageTitle || 'page'}-version-${version.version_number}.json`
      anchor.click()
      if (current()) { setActionError(null); setNotice('Version export requested.') }
    } catch { if (current()) setActionError('Could not export the complete version. Try Export again. Copy includes readable text only.') }
    finally { if (url) URL.revokeObjectURL(url) }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}><Dialog.Portal>
    <Dialog.Overlay className="page-version-overlay" />
    <Dialog.Content ref={attach} className="page-version-dialog" aria-busy={busy}
      onOpenAutoFocus={event => { event.preventDefault(); closeButton.current?.focus() }}
      onCloseAutoFocus={event => event.preventDefault()}
      onEscapeKeyDown={event => { event.preventDefault(); close() }}
      onInteractOutside={event => { if (writing.current || deleteCandidate) event.preventDefault() }}>
      <InspectorFrame className="page-version-frame" bodyClassName="page-version-body" heading={<>
        <div><Dialog.Description>Page history</Dialog.Description><Dialog.Title>{pageTitle}</Dialog.Title></div>
        <button ref={closeButton} type="button" className="page-icon-button" aria-label="Close version history" disabled={busy} onClick={close}><X size={18} aria-hidden="true" /></button>
      </>}>
        {loadError && <div className="page-version-error" role="alert"><span>{loadError} {versions.length > 0 ? 'Showing cached versions. Refresh before restoring or deleting.' : 'History is unavailable, not empty.'}</span><button type="button" disabled={loading || busy} onClick={() => void load()}>Retry version history</button></div>}
        {actionError && !restoreCandidate && !deleteCandidate && <div className="page-version-error" role="alert">{actionError}</div>}
        {notice && <p className="page-version-notice" role="status">{notice}</p>}
        {nativeRestoreUnavailable && <p className="page-version-notice">Page history restore is not available on this device yet. Saved versions can still be inspected and exported.</p>}
        {restoreBlockedReason && <p className="page-version-notice" role="status">{restoreBlockedReason}</p>}
        {restoreCandidate ? <PageRestoreReviewPanel key={`${pageId}:${restoreCandidate.id}`} pageId={pageId} vaultId={vaultId} versionId={restoreCandidate.id}
          onBusyChange={value => { writing.current = value ? {} : null; setBusy(value) }}
          onCancel={cancelRestore}
          onSaved={async () => {
            const current = owned()
            const refresh = {}
            writing.current = refresh; setBusy(true); setNotice('Page restored.')
            try {
              await useWorkspaceStore.getState().loadBlocks()
              if (current()) { onBlocksRestored?.(); setRestoreCandidate(null); await load() }
            }
            catch {
              if (current()) { setRestoreCandidate(null); setActionError('Page restored, but saved content could not refresh. Reload to see the saved Page.') }
            } finally {
              if (writing.current === refresh) writing.current = null
              if (current()) {
                setBusy(false)
                requestAnimationFrame(() => { if (current()) closeButton.current?.focus() })
              }
            }
          }} /> : <div className="page-version-layout" aria-busy={loading}>
          <aside aria-label="Saved versions">
            {loading && <p role="status">Loading version history...</p>}
            {!loading && !loadError && versions.length === 0 && <div className="page-version-empty"><History size={22} aria-hidden="true" /><span>No saved versions yet.</span></div>}
            {versions.map(version => <button type="button" key={version.id} aria-pressed={selected?.id === version.id} disabled={busy} onClick={() => setSelectedId(version.id)}>
              <strong>{version.title || `Version ${version.version_number}`}</strong>
              <span>Version {version.version_number} · {formatPageVersionTime(version.created_at)}</span>
              <small>{version.created_by === 'auto' ? 'Automatic backup' : 'Named snapshot'} · {wordCounts.get(version.id) === null ? 'Word count unavailable' : `${wordCounts.get(version.id)} text words`}</small>
            </button>)}
          </aside>
          <main>
            {selected ? <>
              <div className="page-version-summary"><div><h3>{selected.title || `Version ${selected.version_number}`}</h3><p>Version {selected.version_number} · Compared with {previous ? `version ${previous.version_number}` : 'an empty page'}.</p></div><p><span className="is-added">+{stats.added}</span> <span className="is-removed">-{stats.removed}</span></p></div>
              <div className="page-version-diff" aria-label="Version changes">{rows.map((row, index) => <div key={`${row.type}-${index}`} data-change={row.type}><span aria-hidden="true">{row.type === 'added' ? '+' : row.type === 'removed' ? '-' : ' '}</span><code>{row.text || ' '}</code></div>)}</div>
              <footer>
                <button type="button" className="page-toolbar-button" disabled={busy || unverified} onClick={() => void copy(selected)}><Copy size={15} aria-hidden="true" />Copy</button>
                <button type="button" className="page-toolbar-button" disabled={busy || unverified} onClick={() => exportVersion(selected)}><Download size={15} aria-hidden="true" />Export</button>
                <button type="button" className="page-toolbar-button page-danger-action" disabled={busy || unverified} onClick={() => { setActionError(null); setDeleteCandidate({ version: selected, attempt: {} }) }}><Trash2 size={15} aria-hidden="true" />Delete</button>
                <button ref={restoreButton} type="button" className="research-primary" disabled={busy || unverified || nativeRestoreUnavailable || Boolean(restoreBlockedReason)} onClick={() => { if (restoreBlockedReason) return; setActionError(null); setRestoreCandidate(selected) }}><RotateCcw size={15} aria-hidden="true" />Restore</button>
              </footer>
            </> : <div className="page-version-empty"><History size={28} aria-hidden="true" /><span>{loading ? 'Loading the saved history.' : loadError ? 'Retry to inspect saved versions.' : 'Select a version to inspect it.'}</span></div>}
          </main>
        </div>}
      </InspectorFrame>
    </Dialog.Content>
  </Dialog.Portal>
    {deleteCandidate && <ConfirmDialog workspace title="Delete this page version?" body={`Version ${deleteCandidate.version.version_number} of "${pageTitle}" will be removed from history. This does not delete the Page.`} confirmLabel="Delete version" isBusy={busy} error={actionError} isDanger onCancel={() => { if (!writing.current) { setDeleteCandidate(null); setActionError(null) } }} onConfirm={() => void remove(deleteCandidate)} />}
  </Dialog.Root>
}
