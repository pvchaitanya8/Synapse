import { useCallback, useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { inspectPageVersionForm, readPageVersionForm, type PageVersionFormReview } from '../platform/pageVersionFormRecovery'
import { Button } from './ui/Button'

export default function PageVersionFormRecoveryReview({ draft, onBusyChange, onDiscard, onResume }: {
  draft: RecoveryDraft; onBusyChange: (value: boolean) => void; onDiscard: () => void
  onResume?: (draft: RecoveryDraft) => Promise<void>
}) {
  const [review, setReview] = useState<PageVersionFormReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0), writing = useRef(false)
  let title: string | null = null
  try { title = readPageVersionForm(draft).title } catch { /* Unknown fields remain exportable, not editable. */ }
  const check = useCallback(async () => {
    const request = ++sequence.current, guard = browserSessionGuard()
    setReview(null); setError(null); setBusy(true)
    try { const value = await inspectPageVersionForm(draft); guard(); if (sequence.current === request) setReview(value) }
    catch (failure) { try { guard() } catch { return }; if (sequence.current === request) setError(String(failure)) }
    finally { if (sequence.current === request) setBusy(false) }
  }, [draft])
  useEffect(() => { const requests = sequence; void check(); return () => { requests.current++ } }, [check])
  const resume = async () => {
    if (!review || review.pending || busy || writing.current || !onResume) return
    const request = sequence.current, guard = browserSessionGuard()
    writing.current = true; setBusy(true); onBusyChange(true); setError(null)
    try { await onResume(draft); guard() }
    catch (failure) { try { guard() } catch { return }; if (sequence.current === request) setError(String(failure)) }
    finally { writing.current = false; if (sequence.current === request) { setBusy(false); onBusyChange(false) } }
  }
  return <section className="page-version-recovery-review" aria-label="Page version title review" aria-busy={busy}>
    {error && <p role="alert" className="research-error">{error}</p>}
    <h3>Unfinished version title</h3>
    {title !== null ? <p className="recovery-field">{title || 'No title entered'}</p> : <p>This form is read-only in this version. Export it to preserve its values.</p>}
    {review && <p>Original Page: <strong>{String(review.page.entity?.title)}</strong></p>}
    {review?.pending ? <p role="status">This version already has a submitted snapshot. Review that request before starting another save.</p>
      : <p>Resume opens this title on its original Page. Review the current Page before choosing Save version. Nothing is saved automatically.</p>}
    <div className="research-dialog-actions recovery-actions">
      <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard version title</Button>
      <Button variant="ghost" disabled={busy} onClick={() => void check()}>Check Page access</Button>
      <Button disabled={busy || !review || Boolean(review.pending) || !onResume || title === null} onClick={() => void resume()}>{busy ? 'Checking Page...' : 'Resume version title'}</Button>
    </div>
  </section>
}
