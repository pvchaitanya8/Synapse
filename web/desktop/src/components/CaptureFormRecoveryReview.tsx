import { useEffect, useRef, useState } from 'react'
import { inspectBrowserDraft } from '../platform/browserRepository'
import { readCaptureForm, type CaptureFormRecord } from '../platform/captureFormRecovery'
import { browserSessionGuard } from '../platform/browserSession'
import { listDrafts, readDraft, type RecoveryDraft } from '../platform/drafts'
import type { CaptureItem } from '../types/workspace'
import { useWorkspaceStore } from '../store/workspaceStore'
import CaptureEditorDialog from './CaptureEditorDialog'

export default function CaptureFormRecoveryReview({ draft, onSaved, onDiscard, onTrash }: {
  draft: RecoveryDraft; onSaved: () => Promise<void>; onDiscard: () => void; onTrash: (vaultId: string) => void
}) {
  const [values, setValues] = useState<CaptureFormRecord | null>(null)
  const [target, setTarget] = useState<CaptureItem | null>(null)
  const [editing, setEditing] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleted, setDeleted] = useState(false)
  const resume = useRef<HTMLButtonElement>(null)
  const sequence = useRef(0)
  const vaultReady = useWorkspaceStore(state => state.activeVaultId === draft.vaultId
    && state.vaults.some(vault => vault.id === draft.vaultId && vault.user_id === draft.userId
      && !vault.is_deleted && vault.vault_type === 'cloud'))
  useEffect(() => () => { sequence.current++ }, [])

  const review = async () => {
    const attempt = ++sequence.current
    const guard = browserSessionGuard()
    setLoading(true); setError(null); setDeleted(false); setValues(null)
    try {
      const stored = await readDraft(draft.key)
      guard()
      if (!stored || stored.generation !== draft.generation) throw new Error('This draft changed. Close and reopen Recovery drafts.')
      const raw = readCaptureForm(stored)
      const siblings = await listDrafts(draft.userId)
      guard()
      if (siblings.some(item => item.key !== draft.key && item.entityType === draft.entityType
        && item.entityId === draft.entityId && item.vaultId === draft.vaultId && (item.operationId || item.pendingOperationId))) {
        throw new Error('A submitted save for this capture still needs review. Resolve that Recovery draft before resuming this form.')
      }
      const snapshot = await inspectBrowserDraft(draft)
      guard()
      if (sequence.current !== attempt) return
      const workspace = useWorkspaceStore.getState()
      if (workspace.activeVaultId !== draft.vaultId
        || !workspace.vaults.some(vault => vault.id === draft.vaultId && vault.user_id === draft.userId && !vault.is_deleted && vault.vault_type === 'cloud')) {
        throw new Error('Open the original cloud vault before resuming this form.')
      }
      if (raw.baseline) {
        if (snapshot.state === 'deleted') { setDeleted(true); throw new Error('This capture is in Trash. Restore it before resuming; it will not be recreated.') }
        if (snapshot.state !== 'available' || !snapshot.entity) throw new Error('This capture is no longer available. Export this form to preserve your work.')
        if (snapshot.entity.vault_id !== draft.vaultId || snapshot.entity.user_id !== draft.userId) throw new Error('This capture is not available in the original workspace.')
        setTarget(snapshot.entity as unknown as CaptureItem)
      } else {
        if (snapshot.state !== 'missing') throw new Error('An item already uses this draft identity. Review its saved version; this form cannot overwrite it.')
        setTarget(null)
      }
      setValues(raw); setEditing(true)
    } catch (failure) {
      if (sequence.current === attempt) setError(failure instanceof Error ? failure.message : 'Could not reopen this form. Your draft remains available.')
    } finally { if (sequence.current === attempt) setLoading(false) }
  }

  return <>
    <p>This is an unsubmitted form, not a saved capture. Resume editing to review its values. Nothing is written until you choose Save capture.</p>
    <p>Existing captures keep the original revision. If the saved version changed, saving requires a separate conflict review.</p>
    {!vaultReady && <p role="status">Open the original cloud vault to resume this form. You can export its values while the workspace loads.</p>}
    {error && <p role="alert" className="research-error">{error}</p>}
    <div className="research-dialog-actions recovery-actions">
      <button type="button" disabled={loading} onClick={onDiscard}>Discard draft</button>
      {deleted && <button type="button" onClick={() => onTrash(draft.vaultId)}>Open Trash</button>}
      <button ref={resume} type="button" className="research-primary" disabled={loading || !vaultReady} onClick={() => void review()}>{loading ? 'Checking capture...' : 'Resume editing'}</button>
    </div>
    {editing && values && <CaptureEditorDialog open captureId={values.baseline?.id ?? null}
      recovered={{ draft, values, target }} onClose={() => setEditing(false)}
      restoreFocus={() => resume.current?.focus()} onTriaged={() => undefined}
      onAcknowledged={() => { void onSaved() }} />}
  </>
}
