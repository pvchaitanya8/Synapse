import { useCallback, useEffect, useRef, useState } from 'react'
import { buildNativeCaptureDecision, checkpointNativeCaptureDecision, discardNativeCaptureDecision,
  pendingNativeCaptureDecision, readNativeCaptureDecision, submitNativeCaptureDecision } from '../platform/nativeCaptureTriage'
import type { NativeCaptureCloudComparison, NativeCaptureDecisionRef, NativeCaptureFilingDecision,
  NativeCaptureResolutionReceipt, NativeCaptureResolutionRequest } from '../platform/nativeCaptureTriage'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import { Download, RefreshCw } from './ui/icons'
import { exportRecoveryValue } from './recoveryExport'

const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure)
const matches = (a: NativeCaptureDecisionRef, b: NativeCaptureDecisionRef) =>
  a.vault_id === b.vault_id && a.operation_id === b.operation_id && a.decision_id === b.decision_id && a.generation === b.generation

/** Approval is durable before submission; uncertain responses keep the exact identity and payload. */
export default function NativeCaptureDecisionPanel({ vaultId, captureId, operationId, comparison, busy, workspace,
  onBusy, onApplied, onReviewRequired, resolveReviewFocus }: {
  vaultId: string; captureId: string; operationId: string; comparison: NativeCaptureCloudComparison | null
  busy: boolean; workspace: boolean; onBusy: (busy: boolean) => void
  onApplied: (receipt: NativeCaptureResolutionReceipt) => Promise<void>
  onReviewRequired?: () => void
  resolveReviewFocus?: () => HTMLElement | null
}) {
  const [decision, setDecision] = useState<NativeCaptureFilingDecision | null>(null)
  const [attempt, setAttempt] = useState<{ payload: NativeCaptureResolutionRequest; reference: NativeCaptureDecisionRef } | null>(null)
  const [loading, setLoading] = useState(true), [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const [confirm, setConfirm] = useState<'apply' | 'discard' | null>(null)
  const [receipt, setReceipt] = useState<NativeCaptureResolutionReceipt | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const alive = useRef(false), running = useRef(false), sequence = useRef(0)
  const applyButton = useRef<HTMLButtonElement>(null), discardButton = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLParagraphElement>(null)
  const retiredComparison = useRef<NativeCaptureCloudComparison | null>(null)
  useEffect(() => { alive.current = true; running.current = false; const requests = sequence; return () => { alive.current = false; requests.current++ } }, [])
  const validate = useCallback((result: NativeCaptureFilingDecision, reference?: NativeCaptureDecisionRef) => {
    if (result.reference.vault_id !== vaultId || result.reference.operation_id !== operationId
      || reference && !matches(result.reference, reference)) throw new Error('This decision does not belong to the selected filing. Nothing was submitted.')
    return result
  }, [vaultId, operationId])
  const discover = useCallback(async () => {
    if (running.current) return
    const request = ++sequence.current, guard = workspaceSessionGuard()
    const current = () => { guard(); return alive.current && request === sequence.current }
    running.current = true; setWorking(true); onBusy(true); setLoading(true); setError(null)
    try {
      const result = await pendingNativeCaptureDecision(vaultId, operationId)
      if (current()) setDecision(result ? validate(result) : null)
    } catch (failure) { try { if (current()) setError(message(failure)) } catch { /* Retired session. */ } }
    finally { if (request === sequence.current) running.current = false; try { if (current()) { setLoading(false); setWorking(false); onBusy(false) } } catch { /* Retired session. */ } }
  }, [vaultId, operationId, onBusy, validate])
  // The keyed filing owns discovery. Comparison changes never replace an approved decision.
  useEffect(() => { void discover() }, [discover])
  const refresh = async (saved: NativeCaptureResolutionReceipt) => {
    const guard = workspaceSessionGuard()
    setRefreshError(null)
    try { await onApplied(saved) }
    catch (failure) { try { guard(); if (alive.current) setRefreshError(`The decision was applied, but the view could not refresh: ${message(failure)}`) } catch { /* Retired session. */ } }
  }
  const act = async (kind: 'apply' | 'retry' | 'export' | 'discard' | 'refresh') => {
    if (running.current || busy || loading) return
    const guard = workspaceSessionGuard(), request = sequence.current
    const current = () => { guard(); return alive.current && request === sequence.current }
    running.current = true; setWorking(true); onBusy(true); setError(null)
    try {
      if (kind === 'refresh') { if (receipt) await refresh(receipt); return }
      let owned = attempt, retained = decision
      if (kind === 'apply') {
        if (!comparison) throw new Error('Compare the current cloud version before making a decision.')
        owned = buildNativeCaptureDecision(comparison)
        setAttempt(owned)
      }
      if (kind === 'apply' || kind === 'retry') {
        if (owned) {
          retained = validate(await checkpointNativeCaptureDecision(owned.payload, owned.reference.generation), owned.reference)
          if (!current()) return
          setDecision(retained); setAttempt(null)
        }
        if (!retained?.request || !['pending', 'acknowledged'].includes(retained.state)) throw new Error('This decision is read-only. Export it or review a supported decision.')
        const saved = await submitNativeCaptureDecision(retained.reference)
        if (!current()) return
        if (saved.state !== 'device_resolved' || saved.vault_id !== vaultId || saved.operation_id !== operationId
          || saved.capture_id !== captureId || saved.resolution_id !== retained.reference.decision_id
          || saved.draft.draft_id !== retained.request.draft.draft_id || saved.draft.generation !== retained.request.draft.generation
          || saved.draft.vault_id !== vaultId || saved.draft.operation_id !== operationId || saved.draft.capture_id !== captureId) {
          throw new Error('The acknowledgment did not match this decision. Keep it and retry the unchanged request.')
        }
        setReceipt(saved); setConfirm(null)
        await refresh(saved)
        if (current()) status.current?.focus()
      } else {
        const reference = owned?.reference ?? retained?.reference
        if (!reference) throw new Error('No retained decision is selected.')
        if (kind === 'export') {
          const result = validate(await readNativeCaptureDecision(reference), reference)
          if (current()) exportRecoveryValue(result, `synapse-capture-decision-${reference.decision_id}.json`)
        } else {
          const result = validate(await discardNativeCaptureDecision(reference), reference)
          if (!current()) return
          if (result.state !== 'discarded') throw new Error('Decision discard was not acknowledged. Keep the unchanged reference.')
          setDecision(null); setAttempt(null); setConfirm(null)
          retiredComparison.current = comparison
          onReviewRequired?.()
          discardButton.current?.focus()
        }
      }
    } catch (failure) { try { if (current()) setError(message(failure)) } catch { /* Never install late private feedback. */ } }
    finally { if (request === sequence.current) running.current = false; try { if (current()) { setWorking(false); onBusy(false) } } catch { /* Retired session. */ } }
  }
  const retained = Boolean(decision || attempt)
  const unavailable = busy || loading || working
  const canApply = !retained && !receipt && comparison?.retirement?.can_prepare === true
    && comparison.saved.state === 'review' && comparison.local.entry.state === 'needs_review'
    && comparison !== retiredComparison.current
  return <section className="capture-filing-review" aria-label="Cloud version decision" aria-busy={unavailable}>
    <h4>Resolve this filing</h4>
    {receipt ? <>
      <p ref={status} tabIndex={-1} role="status">Cloud version applied on this device. Later Page/Quest work was kept in Device drafts. The original filing remains retained.</p>
      {refreshError && <p className="capture-error" role="alert">{refreshError}</p>}
      {refreshError && <Button variant="ghost" disabled={unavailable} onClick={() => void act('refresh')}><RefreshCw size={16} />Refresh applied decision</Button>}
    </> : <>
      <p ref={status} tabIndex={-1} role="status">{loading ? 'Checking retained decisions...' : retained
        ? 'A reviewed decision is retained. Retry uses the same request; it does not create another copy.'
        : 'Compare the cloud version before choosing how to resolve this filing.'}</p>
      {decision?.blocker && <p>{decision.blocker}</p>}
      {comparison && !retained && !comparison.retirement?.can_prepare && <p>{comparison.retirement?.reason ?? 'This comparison is read-only. Keep or export the original filing.'}</p>}
      {error && <p className="capture-error" role="alert">{error}</p>}
      <div className="capture-filing-actions">
        {!retained && error && <Button variant="ghost" disabled={unavailable} onClick={() => void discover()}>Check retained decision</Button>}
        {canApply && !error && <Button ref={applyButton} disabled={unavailable} onClick={() => setConfirm('apply')}>Use the cloud version</Button>}
        {retained && <>
          {(attempt || decision?.request && ['pending', 'acknowledged'].includes(decision.state)) && <Button disabled={unavailable} onClick={() => void act('retry')}>Retry unchanged decision</Button>}
          <Button variant="ghost" disabled={unavailable} onClick={() => void act('export')}><Download size={16} />Export retained decision</Button>
          {(attempt || decision?.state === 'pending') && <Button ref={discardButton} variant="ghost" disabled={unavailable} onClick={() => setConfirm('discard')}>Discard resolution decision</Button>}
        </>}
      </div>
    </>}
    {confirm && <ConfirmDialog workspace={workspace} resolveReturnFocus={() => (confirm === 'apply' ? applyButton.current : discardButton.current) ?? applyButton.current ?? (confirm === 'discard' ? resolveReviewFocus?.() : null) ?? status.current}
      title={confirm === 'apply' ? 'Use the cloud version?' : 'Discard this resolution decision?'}
      body={confirm === 'apply' ? 'Keep later local Page/Quest edits as a separate Device draft, then use the reviewed cloud Capture. The unpublished local destination leaves the active workspace. Your original filing stays retained. Missing or deleted cloud items are not recreated.'
        : 'Discard only this unacknowledged decision. Your original filing, Page/Quest edits and queued work stay unchanged. An already applied decision cannot be discarded.'}
      confirmLabel={confirm === 'apply' ? 'Preserve edits and use cloud' : 'Discard decision'} isDanger={confirm === 'discard'} isBusy={busy || working} error={error}
      onCancel={() => setConfirm(null)} onConfirm={() => void act(confirm === 'apply' ? retained ? 'retry' : 'apply' : 'discard')} />}
  </section>
}
