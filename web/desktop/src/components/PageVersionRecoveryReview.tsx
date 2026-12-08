import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { inspectSubmittedPageVersion, readSubmittedPageVersion, retrySubmittedPageVersion, type PageVersionRecoveryReview as Review } from '../platform/pageVersionRecovery'
import { snapshotLines } from '../utils/pageVersionDiff'
import { Button } from './ui/Button'

export default function PageVersionRecoveryReview({ draft, onBusyChange, onSaved, onDiscard }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onSaved: () => Promise<void>; onDiscard: () => void
}) {
  const [review, setReview] = useState<Review | null>(null), [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0), writing = useRef(false)
  let value: ReturnType<typeof readSubmittedPageVersion> | null = null
  try { value = readSubmittedPageVersion(draft) } catch { /* Preserve unfamiliar payloads for export. */ }
  const check = useCallback(async () => {
    const request = ++sequence.current, guard = browserSessionGuard()
    setReview(null); setError(null); setBusy(true)
    try { const result = await inspectSubmittedPageVersion(draft); guard(); if (sequence.current === request) setReview(result) }
    catch (failure) { try { guard() } catch { return }; if (sequence.current === request) setError(failure instanceof Error ? failure.message : 'Could not check the original Page.') }
    finally { if (sequence.current === request) setBusy(false) }
  }, [draft])
  useEffect(() => { const requests = sequence; void check(); return () => { requests.current++ } }, [check])
  const retry = async () => {
    if (!review || busy || writing.current) return
    const request = sequence.current, guard = browserSessionGuard()
    writing.current = true; setBusy(true); onBusyChange(true); setError(null)
    try { await retrySubmittedPageVersion(draft); guard(); if (sequence.current === request) await onSaved() }
    catch (failure) { try { guard() } catch { return }; if (sequence.current === request) { setReview(null); setError(failure instanceof Error ? failure.message : 'The save was not acknowledged. Your original request remains available.') } }
    finally { writing.current = false; if (sequence.current === request) { setBusy(false); onBusyChange(false) } }
  }
  return <section className="page-version-recovery-review" aria-label="Submitted page version review" aria-busy={busy}>
    <h3>Submitted snapshot</h3>
    {error && <p role="alert" className="research-error">{error}</p>}
    {value ? <><p className="recovery-field">{value.title}</p><details><summary>Original snapshot content</summary><pre className="page-version-recovery-content">{snapshotLines(value.snapshot).join('\n')}</pre></details></>
      : <p>This request is read-only. Export it to preserve all fields.</p>}
    {review && <p>Original Page: <strong>{String(review.page.entity?.title)}</strong>. {review.version.state === 'available' ? 'A saved version exists; retry verifies the original acknowledgment.' : 'This version is not currently saved.'}</p>}
    <p>Retry uses the original snapshot and operation. It does not capture current Page content or restore deleted versions. Discarding the request does not undo a save already received by the server.</p>
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard snapshot request</Button>
      <Button variant="ghost" disabled={busy} onClick={() => void check()}>Check saved version</Button>
      <Button disabled={busy || !review || !value} onClick={() => void retry()}>{busy ? 'Checking snapshot...' : 'Retry original snapshot'}</Button>
    </div>
  </section>
}
