import { useEffect, useRef, useState } from 'react'
import { pendingNativeCaptureTriage, readNativeCaptureTriageProjection, reviewNativeCaptureCloudFiling } from '../platform/nativeCaptureTriage'
import type { NativeCaptureCloudComparison, NativeCaptureTriageProjection, NativeCaptureTriageRecovery } from '../platform/nativeCaptureTriage'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { useCaptureStore } from '../store/captureStore'
import { useAuthStore } from '../store/authStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useQuestStore } from '../store/questStore'
import type { CaptureItem } from '../types/workspace'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import { Download, RefreshCw } from './ui/icons'
import { exportRecoveryValue } from './recoveryExport'
import NativeCaptureCloudReviewPanel from './NativeCaptureCloudReviewPanel'
import ReadOnlyText from './ui/ReadOnlyText'
import NativeCaptureDecisionPanel from './NativeCaptureDecisionPanel'

const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure)
const labels = { prepared: 'Filing request kept on this device. Not submitted.', queued: 'Filed locally. Waiting for cloud acceptance.',
  synced: 'The filing queue was acknowledged by the cloud.', needs_review: 'Filing needs review. The original request is retained.',
  read_only: 'Filing is read-only until its retained data can be verified.', discarded: 'Unsubmitted filing request discarded.' }

/** Inspection is read-only. Retry and discard are separate, explicit decisions. */
export default function NativeCaptureFilingReview({ vaultId, captureId, operationId, refresh, onBlocked, onResolved, onCloudResolved, onDiscarded, onBusy, workspace = false }: {
  vaultId: string; captureId: string; refresh: number
  operationId?: string
  onBlocked: (blocked: boolean) => void
  onResolved: (saved: CaptureItem) => void
  onCloudResolved?: () => void
  onDiscarded?: () => void
  onBusy?: (busy: boolean) => void
  workspace?: boolean
}) {
  const [view,setView] = useState<NativeCaptureTriageProjection | null>(null)
  const [loading,setLoading] = useState(true)
  const [error,setError] = useState<string | null>(null)
  const [busy,setBusy] = useState(false)
  const [confirm,setConfirm] = useState<NativeCaptureTriageRecovery | null>(null)
  const [version,setVersion] = useState(0)
  const [comparison,setComparison] = useState<NativeCaptureCloudComparison | null>(null)
  const [comparisonFailed,setComparisonFailed] = useState(false)
  const userId = useAuthStore(state => state.user?.id)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const locked = useAuthStore(state => state.isLocked)
  const alive = useRef(false), submitting = useRef(false)
  const discardButton = useRef<HTMLButtonElement>(null)
  const compareButton = useRef<HTMLButtonElement>(null)
  const sequence = useRef(0)
  const resume = useCaptureStore(state => state.resumeNativeFiling)
  const discard = useCaptureStore(state => state.discardNativeFiling)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => { onBusy?.(busy); return () => onBusy?.(false) }, [busy,onBusy])
  useEffect(() => { if (comparisonFailed && error && !busy && !loading) compareButton.current?.focus() }, [comparisonFailed,error,busy,loading])
  useEffect(() => {
    const request = ++sequence.current, guard = workspaceSessionGuard()
    setComparison(null); setConfirm(null); setComparisonFailed(false)
    if (!userId || !authenticated || locked) { setView(null); setLoading(false); onBlocked(true); return }
    setView(null); setLoading(true); setError(null); onBlocked(true)
    const load = async () => {
      try {
        const retained = operationId ? { operation_id: operationId } : await pendingNativeCaptureTriage(vaultId,captureId)
        guard()
        const result = retained ? await readNativeCaptureTriageProjection(vaultId,retained.operation_id) : null
        guard()
        if (!alive.current || request !== sequence.current) return
        if (result && (result.entry.vault_id !== vaultId || result.entry.capture_id !== captureId
          || result.entry.baseline.user_id !== userId || result.entry.operation_id !== retained?.operation_id)) {
          throw new Error('This filing does not belong to the selected Capture. Editing remains paused.')
        }
        setView(result)
        onBlocked(Boolean(result && !['queued','synced','discarded'].includes(result.entry.state)))
      } catch (failure) {
        try { guard() } catch { return }
        if (alive.current && request === sequence.current) { setError(message(failure)); onBlocked(true) }
      } finally { if (alive.current && request === sequence.current) setLoading(false) }
    }
    void load()
  }, [vaultId,captureId,operationId,refresh,version,onBlocked,userId,authenticated,locked])
  const act = async (decision: 'retry' | 'discard' | 'export' | 'compare') => {
    if (!view || submitting.current || loading) return
    submitting.current = true; setBusy(true); setError(null); setComparisonFailed(false)
    const request = sequence.current
    const currentView = () => alive.current && request === sequence.current
    const guard = workspaceSessionGuard(), original = decision === 'discard' ? confirm : view.entry
    if (!original) { submitting.current = false; setBusy(false); return }
    try {
      if (decision === 'compare') {
        setComparison(null)
        const result = await reviewNativeCaptureCloudFiling(vaultId,original.operation_id)
        guard()
        if (!currentView()) return
        if (result.local.entry.vault_id !== vaultId || result.local.entry.capture_id !== captureId
          || result.local.entry.baseline.user_id !== userId || result.local.entry.operation_id !== original.operation_id
          || result.local.entry.request_hash !== original.request_hash || !/^[a-f0-9]{64}$/.test(result.local_generation)
          || !['review','acknowledged','unavailable'].includes(result.saved.state)
          || result.saved.vault_id !== vaultId || result.saved.capture_id !== captureId || result.saved.operation_id !== original.operation_id) {
          throw new Error('This comparison does not belong to the selected filing. Nothing has been changed.')
        }
        setView(result.local); setComparison(result)
        onBlocked(!['queued','synced','discarded'].includes(result.local.entry.state))
      } else if (decision === 'export') {
        const current = await readNativeCaptureTriageProjection(vaultId,original.operation_id)
        guard()
        if (!currentView()) return
        exportRecoveryValue(current,`synapse-capture-filing-${original.operation_id}.json`)
      } else if (decision === 'discard') {
        await discard(vaultId,original.operation_id,original.request_hash)
        guard()
        if (!currentView()) return
        setConfirm(null); setVersion(value => value+1); onDiscarded?.()
      } else {
        const saved = await resume(vaultId,original.operation_id)
        guard()
        if (!currentView()) return
        onResolved(saved)
      }
    } catch (failure) {
      try { guard() } catch { return }
      if (currentView()) { setError(message(failure)); setComparisonFailed(decision === 'compare') }
    } finally { submitting.current = false; try { guard(); if (alive.current) setBusy(false) } catch { /* Retired views publish nothing. */ } }
  }
  if (!authenticated || locked || !userId || (view && (view.entry.baseline.user_id !== userId
    || view.entry.vault_id !== vaultId || view.entry.capture_id !== captureId || operationId && view.entry.operation_id !== operationId))) return null
  if (!loading && !error && !view) return null
  const entry = view?.entry
  const canRetry = entry && ['prepared','queued','synced'].includes(entry.state)
  const canDiscard = entry && !entry.locally_committed && ['prepared','needs_review'].includes(entry.state)
  const canCompare = entry?.locally_committed && ['queued','synced','needs_review'].includes(entry.state)
  return <section className="capture-filing-review" aria-label="Retained Capture filing" aria-busy={loading || busy}>
    <h3>Capture filing</h3>
    <p role="status">{loading ? 'Checking retained filing...' : entry ? labels[entry.state] : 'Filing could not be checked. Editing is paused.'}</p>
    {entry && <>
      <p>{entry.operation.destination.kind === 'page' ? 'Page' : 'Quest'}: {entry.operation.destination.kind === 'page' ? entry.operation.destination.page.title : entry.operation.destination.quest.title}</p>
      {entry.reason && <p>{entry.reason}</p>}
      <details><summary>Review original content</summary><p className="capture-filing-text">{entry.baseline.title}</p><ReadOnlyText className="capture-filing-text" label="Original Capture text" text={entry.baseline.body} /></details>
      {entry.locally_committed && canRetry && <p>Later changes and deletions are not undone by retrying this filing.</p>}
    </>}
    {error && <p className="capture-error" role="alert">{error}</p>}
    <div className="capture-filing-actions">
      <Button type="button" variant="ghost" disabled={busy || loading} onClick={() => setVersion(value => value+1)}><RefreshCw size={16} />Check filing</Button>
      {entry && !operationId && <Button type="button" variant="ghost" disabled={busy || loading} onClick={() => void act('export')}><Download size={16} />Export filing</Button>}
      {canCompare && <Button ref={compareButton} type="button" variant="ghost" disabled={busy || loading} onClick={() => void act('compare')}><RefreshCw size={16} />Compare cloud version</Button>}
      {canRetry && <Button type="button" disabled={busy || loading} onClick={() => void act('retry')}>{entry?.locally_committed ? 'Open filed item' : 'Retry original filing'}</Button>}
      {canDiscard && entry && <Button ref={discardButton} type="button" variant="ghost" disabled={busy || loading} onClick={() => setConfirm(entry)}>Discard unsubmitted filing</Button>}
    </div>
    {comparison && <NativeCaptureCloudReviewPanel key={comparison.local_generation} comparison={comparison} busy={busy}
      onClose={() => { setComparison(null); compareButton.current?.focus() }} />}
    {entry?.locally_committed && <NativeCaptureDecisionPanel key={entry.operation_id} vaultId={vaultId} captureId={captureId}
      operationId={entry.operation_id} comparison={comparison} busy={busy} workspace={workspace} onBusy={setBusy}
      onReviewRequired={() => { setComparison(null); compareButton.current?.focus() }}
      resolveReviewFocus={() => compareButton.current}
      onApplied={async receipt => {
        const guard = workspaceSessionGuard(), request = sequence.current, target = entry.operation.destination
        const current = () => { guard(); if (!alive.current || request !== sequence.current) throw new Error('This recovery view has changed.') }
        current()
        // Acknowledged quarantine must not remain editable in an already loaded workspace.
        if (target.kind === 'page') {
          useWorkspaceStore.setState(state => ({ pages: state.pages.filter(row => row.id !== target.page.id),
            blocks: state.blocks.filter(row => row.page_id !== target.page.id),
            activePageId: state.activePageId === target.page.id ? null : state.activePageId }))
        } else {
          useQuestStore.setState(state => ({ quests: state.quests.filter(row => row.id !== target.quest.id),
            activeQuestId: state.activeQuestId === target.quest.id ? null : state.activeQuestId }))
        }
        setComparison(null); onBlocked(true)
        const result = await readNativeCaptureTriageProjection(vaultId,entry.operation_id)
        current()
        if (result.entry.operation_id !== entry.operation_id || result.entry.vault_id !== vaultId
          || result.entry.baseline.user_id !== userId || result.entry.capture_id !== captureId
          || result.entry.resolution?.resolution_id !== receipt.resolution_id
          || result.entry.resolution.state !== 'device_resolved' || result.entry.resolution.vault_id !== vaultId
          || result.entry.resolution.operation_id !== entry.operation_id || result.entry.resolution.capture_id !== captureId
          || result.entry.resolution.draft.draft_id !== receipt.draft.draft_id
          || result.entry.resolution.draft.generation !== receipt.draft.generation) throw new Error('The applied filing view could not be verified.')
        setView(result)
        await useCaptureStore.getState().loadCaptures(); current()
        if (target.kind === 'page') { await useWorkspaceStore.getState().loadPages(vaultId); current() }
        else { await useQuestStore.getState().loadQuests(vaultId); current() }
        if (!operationId) onCloudResolved?.()
      }} />}
    {confirm && <ConfirmDialog workspace={workspace} resolveReturnFocus={() => discardButton.current} title="Discard unsubmitted filing?" body="The retained filing request will be retired. Your Capture remains unchanged. No page, quest or queued cloud write will be deleted." confirmLabel="Discard filing request" isDanger isBusy={busy} error={error} onCancel={() => setConfirm(null)} onConfirm={() => void act('discard')} />}
  </section>
}
