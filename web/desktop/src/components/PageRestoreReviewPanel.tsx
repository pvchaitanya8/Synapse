import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { isDesktop } from '../platform/runtime'
import { checkpointPageRestore, inspectPageRestore, loadPageRestorePreview, pendingPageRestore, readPageRestoreDraft, retryPageRestore, type PageRestoreReview } from '../platform/pageRestoreRecovery'
import { readRestoreSnapshot, type PageRestorePreview } from '../platform/pageRestoreOperation'
import { snapshotLines } from '../utils/pageVersionDiff'
import { Button } from './ui/Button'

type Props = {
  pageId: string; vaultId: string; versionId: string; draft?: RecoveryDraft
  onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>; onCancel?: () => void
  onDraftChange?: (draft: RecoveryDraft) => void; onDiscard?: (draft: RecoveryDraft) => void
}

function CompleteFields({ snapshot }: { snapshot: string }) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Complete saved block fields</summary>
    {open && <pre className="page-restore-technical">{snapshot}</pre>}
  </details>
}

function Comparison({ preview, original }: { preview: PageRestorePreview; original?: string }) {
  const active = preview.blocks.filter(block => !block.is_deleted).sort((a, b) => a.ordering_index < b.ordering_index ? -1 : a.ordering_index > b.ordering_index ? 1 : a.id.localeCompare(b.id))
  const current = JSON.stringify(active), source = original ?? preview.source.content_snapshot
  const snapshot = readRestoreSnapshot(source, preview.page.id)
  return <div className="page-restore-comparison">
    <section aria-label="Current saved Page"><h4>Current Page</h4><p>{active.length} blocks · Saved as an automatic backup</p>
      <pre>{snapshotLines(current).join('\n').replaceAll(': (empty)', ': No text preview') || 'Empty Page'}</pre><CompleteFields snapshot={current} /></section>
    <section aria-label="Selected snapshot"><h4>Version {preview.source.version_number}</h4><p>{snapshot.supported ? `${snapshot.blocks.length} blocks` : 'Read-only snapshot'} · {preview.source.title}</p>
      <pre>{snapshotLines(source).join('\n').replaceAll(': (empty)', ': No text preview') || 'Empty Page'}</pre><CompleteFields snapshot={source} /></section>
  </div>
}

/** One whole-document choice. No field merge, optimistic replacement, or fresh retry payload. */
export default function PageRestoreReviewPanel({ pageId, vaultId, versionId, draft, onBusyChange, onSaved, onCancel, onDraftChange, onDiscard }: Props) {
  const [retained, setRetained] = useState<RecoveryDraft | undefined>(draft)
  const retainedRef = useRef<RecoveryDraft | undefined>(draft)
  const [preview, setPreview] = useState<PageRestorePreview | null>(null)
  const [review, setReview] = useState<PageRestoreReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [renewing, setRenewing] = useState(false)
  const sequence = useRef(0), writing = useRef(false), cancel = useRef<HTMLButtonElement>(null)
  const check = useCallback(async () => {
    const request = ++sequence.current, guard = browserSessionGuard()
    const current = () => { try { guard(); return request === sequence.current } catch { return false } }
    setLoading(true); setError(null); setPreview(null); setReview(null); setRenewing(false)
    try {
      if (isDesktop()) throw new Error('Reviewed Page restore is not available in this desktop build. No content has been changed.')
      const pending = retainedRef.current ?? await pendingPageRestore(pageId, vaultId)
      if (!current()) return
      if (pending) {
        readPageRestoreDraft(pending)
        retainedRef.current = pending; setRetained(pending)
        const status = await inspectPageRestore(pending)
        if (!current()) return
        setReview(status)
        if (status.state === 'review') setPreview(status.preview)
      } else {
        const value = await loadPageRestorePreview(pageId, versionId, vaultId)
        if (current()) setPreview(value)
      }
    } catch (failure) { if (current()) setError(failure instanceof Error ? failure.message : 'Could not read the saved Page. Nothing was restored.') }
    finally { if (current()) setLoading(false) }
  }, [pageId, vaultId, versionId])
  useEffect(() => {
    const requests = sequence
    void check(); cancel.current?.focus()
    return () => { requests.current++ }
  }, [check])
  useEffect(() => {
    if (!draft || writing.current || draft.generation === retainedRef.current?.generation) return
    retainedRef.current = draft; setRetained(draft)
    void check()
  }, [check, draft])

  const save = async () => {
    if (loading || writing.current || (!retained && !preview)) return
    const request = sequence.current, guard = browserSessionGuard()
    const current = () => { try { guard(); return request === sequence.current } catch { return false } }
    writing.current = true; setBusy(true); onBusyChange(true); setError(null)
    try {
      let pending = retainedRef.current
      if (!pending || renewing) {
        if (!preview) throw new Error('Review the saved Page before restoring.')
        pending = await checkpointPageRestore(preview, pending)
        if (!current()) return
        retainedRef.current = pending; setRetained(pending); onDraftChange?.(pending); setRenewing(false)
      }
      await retryPageRestore(pending)
      if (current()) await onSaved()
    } catch (failure) {
      if (current()) {
        setReview(null)
        setError(failure instanceof Error ? failure.message : 'The restore was not acknowledged. Its original request remains in Recovery drafts.')
      }
    } finally { writing.current = false; if (current()) { setBusy(false); onBusyChange(false) } }
  }
  let original: string | undefined
  try { if (retained) original = readPageRestoreDraft(retained).source_snapshot } catch { /* Unknown drafts remain read-only for export. */ }
  const sourceChanged = Boolean(preview && original !== undefined && preview.source.content_snapshot !== original)
  const blocked = loading || busy || error !== null || review?.state === 'unavailable' || sourceChanged
    || !retained && !preview?.snapshot_supported || review?.state === 'review' && review.conflict && !renewing
  return <section className="page-restore-review" aria-label="Page restore review" aria-busy={loading || busy}>
    <div><h3>Review Page restore</h3><p>Replace the complete Page with the selected snapshot. Current content will be saved as an automatic backup.</p></div>
    {loading && <p role="status">Checking saved content and the original restore...</p>}
    {error && <p role="alert" className="research-error">{error}</p>}
    {review?.state === 'acknowledged' && <p role="status">This restore was already saved. Verify the acknowledgment to clear its local record; content will not be written again.</p>}
    {review?.state === 'unavailable' && <p role="alert">{review.reason} Export or discard the request; restore deleted items through Trash.</p>}
    {review?.state === 'review' && review.conflict && <p role="alert">The saved Page changed. Review the current content before approving a replacement.</p>}
    {sourceChanged && <p role="alert">The selected historical snapshot changed. This request retains the original snapshot and cannot replace it implicitly. Export or discard it, then select a version in Page history.</p>}
    {preview && !preview.snapshot_supported && <p role="alert">{preview.unavailable_reason || 'This snapshot is read-only. Export it from Page history.'}</p>}
    {preview && <Comparison preview={preview} original={original} />}
    {!preview && original !== undefined && !loading && <section className="page-restore-comparison" aria-label="Retained snapshot"><div><h4>Original snapshot</h4>
      <pre>{snapshotLines(original).join('\n').replaceAll(': (empty)', ': No text preview') || 'Empty Page'}</pre><CompleteFields snapshot={original} /></div></section>}
    {retained && retained.payload.source_version_id !== versionId && <p>An earlier restore is awaiting verification. Resolve it before restoring a different version.</p>}
    <div className="research-dialog-actions recovery-actions">
      {onCancel && <Button ref={cancel} variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
      {onDiscard && retained && <Button variant="ghost" disabled={busy || loading} onClick={() => onDiscard(retained)}>Discard restore request</Button>}
      <Button variant="ghost" disabled={loading || busy} onClick={() => void check()}>Check saved Page</Button>
      {retained && review?.state === 'review' && !sourceChanged && !renewing && <Button variant="ghost" disabled={busy} onClick={() => setRenewing(true)}>Review replacement</Button>}
      <Button disabled={blocked} onClick={() => void save()}>{busy ? 'Verifying restore...' : review?.state === 'acknowledged' ? 'Verify acknowledgment' : renewing ? 'Approve replacement' : retained ? 'Retry original restore' : 'Restore reviewed version'}</Button>
    </div>
  </section>
}
