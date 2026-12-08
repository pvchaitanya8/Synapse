import { useEffect, useRef, useState } from 'react'
import { BrowserRequestError, browserSessionGuard } from '../platform/browserSession'
import { reconcileCaptureArchive, refreshCaptureArchive } from '../platform/captureArchive'
import { captureTagReviewLabel, reconcileCaptureTag, refreshCaptureTags } from '../platform/captureTagRecovery'
import { missingVaultTagReceipt, reconcileVaultTag, refreshVaultTagList, vaultTagReviewLabel } from '../platform/vaultTagRecovery'
import { clearGraphCheckpoint, reconcileGraphCheckpoint } from '../platform/graphCheckpointRecovery'
import { reconcileGraphView } from '../platform/graphViewRecovery'
import { reconcilePageTemplateInsertion } from '../platform/pageTemplateInsertion'
import type { RecoveryDraft } from '../platform/drafts'
import { Button } from './ui/Button'

export default function ProtectedOperationRecovery({ draft, onBusyChange, onSaved, onDiscard }: {
  draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>; onDiscard: () => void
}) {
  const operation = draft.workflow === 'capture_archive' ? {
    title: 'Capture Archive change', check: 'Check original Archive change', retry: 'Retry original Archive change',
    missing: 'No receipt exists for this Capture Archive change.',
    absentMessage: 'No saved Archive change was found for this request. You can retry the same choice.',
    reconcile: reconcileCaptureArchive,
  } : draft.workflow === 'vault_tag' ? {
    title: 'Vault tag change', check: 'Check original Vault tag change', retry: 'Retry original Vault tag change',
    missing: missingVaultTagReceipt,
    absentMessage: 'No saved change was found for this tag request. You can retry the same choice.',
    reconcile: reconcileVaultTag,
  } : draft.workflow === 'capture_tag' ? {
    title: 'Capture tag change', check: 'Check original tag change', retry: 'Retry original tag change',
    missing: 'No receipt exists for this Capture tag change.',
    absentMessage: 'No saved tag change was found for this request. You can retry the same choice.',
    reconcile: reconcileCaptureTag,
  } : draft.workflow === 'page_template_insert' ? {
    title: 'Page template insertion', check: 'Check original insertion', retry: 'Retry original insertion',
    missing: 'No receipt exists for this template insertion.',
    absentMessage: 'No blocks were inserted with this identity. You can retry the original insertion.',
    reconcile: reconcilePageTemplateInsertion,
  } : draft.workflow === 'graph_view_save' ? {
    title: 'Graph view save', check: 'Check original view save', retry: 'Retry original view save',
    missing: 'No receipt exists for this Graph view.',
    absentMessage: 'No view was saved with this identity. You can retry the original name and filters.',
    reconcile: reconcileGraphView,
  } : {
    title: 'Graph checkpoint', check: 'Check original checkpoint', retry: 'Record current checkpoint',
    missing: 'No receipt exists for this Graph checkpoint.',
    absentMessage: 'No checkpoint was saved with this identity. Retrying will record the current Graph.',
    reconcile: reconcileGraphCheckpoint,
  }
  const [absent, setAbsent] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  const settle = async (readOnly: boolean) => {
    if (request.current || (!readOnly && !absent)) return
    const active = new AbortController(), guard = browserSessionGuard()
    const current = () => { guard(); active.signal.throwIfAborted() }
    request.current = active
    setAbsent(false); setBusy(true); onBusyChange(true); setMessage('')
    try {
      await operation.reconcile(draft, active.signal, readOnly)
      current()
      const cleared = await clearGraphCheckpoint(draft)
      current()
      if (cleared) {
        if (draft.workflow === 'capture_archive') await refreshCaptureArchive().catch(() => undefined)
        if (draft.workflow === 'capture_tag') await refreshCaptureTags(draft.vaultId, draft.entityId).catch(() => undefined)
        if (draft.workflow === 'vault_tag') await refreshVaultTagList(draft.vaultId).catch(() => undefined)
        current()
        await onSaved()
      }
      else setMessage(`The ${operation.title} was acknowledged. Its original identity remains in Recovery.`)
    } catch (error) {
      try {
        current()
        if (readOnly && error instanceof BrowserRequestError && error.status === 404
          && error.message === operation.missing) {
          setAbsent(true)
          setMessage(operation.absentMessage)
        } else setMessage(`The ${operation.title} could not be verified. The original identity remains in Recovery.`)
      } catch { /* A retired browser cannot show the result. */ }
    } finally {
      request.current = null
      if (!active.signal.aborted) { setBusy(false); onBusyChange(false) }
    }
  }

  return <section aria-label={`Reconcile ${operation.title}`} aria-busy={busy}>
    <p>Check the original {operation.title} before retrying.</p>
    {draft.workflow === 'capture_tag' && <p>{captureTagReviewLabel(draft)}</p>}
    {draft.workflow === 'vault_tag' && <p>{vaultTagReviewLabel(draft)}</p>}
    {message && <p role="status">{message}</p>}
    <div className="research-dialog-actions">
      <Button disabled={busy} onClick={() => void settle(true)}>{operation.check}</Button>
      {absent && <>
        <Button disabled={busy} onClick={() => void settle(false)}>{operation.retry}</Button>
        <Button variant="ghost" disabled={busy} onClick={onDiscard}>Discard local copy</Button>
      </>}
    </div>
  </section>
}
