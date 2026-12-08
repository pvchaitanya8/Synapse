import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import NativeCaptureFilingReview from './NativeCaptureFilingReview'
import NativeCaptureRecoveryDialog from './NativeCaptureRecoveryDialog'
import { inspectNativeCaptureRestore, pendingNativeCaptureRestore } from '../platform/nativeCaptureRestore'
import type { NativeCaptureRestoreRecovery } from '../platform/nativeCaptureRestore'
import { useAuthStore } from '../store/authStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { Button } from './ui/Button'

type Props = Omit<ComponentProps<typeof NativeCaptureFilingReview>, 'operationId'>
type Inspection = { refresh:number;version:number;entry:NativeCaptureRestoreRecovery|null;error:string|null;settled:boolean }
const states = { prepared: 'A restore request is retained but not submitted.', queued: 'Restore queued on this device. Waiting for cloud acceptance.',
  needs_review: 'The cloud did not accept this restore. Its original request needs review.', read_only: 'This restore is read-only until its retained request can be verified.',
  synced: 'The restore queue was acknowledged.', discarded: 'The unsubmitted restore was discarded.', resolved:'The cloud version was adopted on this device.' }

/** Both lifecycle owners must clear before editing; no historical snapshot unlocks an old form. */
export default function NativeCaptureSourceReview(props: Props) {
  const { vaultId, captureId, refresh, onBlocked, onBusy } = props
  const userId = useAuthStore(state => state.user?.id), locked = useAuthStore(state => state.isLocked), authenticated = useAuthStore(state => state.isAuthenticated)
  const [owner,setOwner] = useState(() => ({ userId,vaultId,captureId,retired:false,guard:workspaceSessionGuard() }))
  let active = Boolean(!owner.retired && authenticated && !locked && userId && owner.userId === userId && owner.vaultId === vaultId && owner.captureId === captureId)
  try { owner.guard() } catch { active = false }
  if (!active && !owner.retired) setOwner({ ...owner,retired:true })
  const visible = useRef(false)
  useLayoutEffect(() => { visible.current=active;return () => { visible.current=false } },[active])
  const [filingBlocked, setFilingBlocked] = useState(true), [filingBusy, setFilingBusy] = useState(false)
  const [inspection,setInspection] = useState<Inspection|null>(null)
  const [version, setVersion] = useState(0), [history, setHistory] = useState(false)
  const currentInspection = inspection?.version === version && inspection.refresh === refresh ? inspection : null
  const loading = !currentInspection, entry = currentInspection?.entry ?? null, error = currentInspection?.error ?? null, settled = currentInspection?.settled ?? false
  const restoreBlocked = loading || Boolean(entry) || Boolean(error) || settled
  const sawPending = useRef(false), sequence = useRef(0), historyButton = useRef<HTMLButtonElement>(null), heading = useRef<HTMLHeadingElement>(null)
  const vaultName = useWorkspaceStore(state => state.vaults.find(row => row.id === vaultId)?.name ?? 'Cloud vault')
  useLayoutEffect(() => { onBlocked(!active || restoreBlocked || filingBlocked) }, [active, restoreBlocked, filingBlocked, onBlocked])
  useEffect(() => { onBusy?.(filingBusy || history); return () => onBusy?.(false) }, [filingBusy, history, onBusy])
  useEffect(() => {
    const requests = sequence, request = ++requests.current, guard = workspaceSessionGuard()
    const current = () => { try { guard(); return visible.current && request === requests.current } catch { return false } }
    if (!active || !userId) return
    void pendingNativeCaptureRestore(vaultId, captureId).then(result => {
      if (!current()) return
      if (result) {
        inspectNativeCaptureRestore(result, result.reference, userId)
        if (result.reference.vault_id !== vaultId || result.capture_id !== captureId) throw new Error('The retained restore belongs to another Capture.')
        sawPending.current = true
      }
      setInspection({refresh,version,entry:result ?? null,error:null,settled:sawPending.current && !result})
    }).catch(failure => { if (current()) setInspection({refresh,version,entry:null,settled:false,error:failure instanceof Error ? failure.message : String(failure)}) })
    return () => { requests.current++ }
  }, [active, userId, vaultId, captureId, refresh, version])
  if (!active) return null
  return <>
    {restoreBlocked && <section className="capture-filing-review" aria-label="Capture restore status" aria-busy={loading}>
      <h3 ref={heading} tabIndex={-1}>Capture restore</h3>
      <p role="status">{loading ? 'Checking retained restore requests...' : settled ? 'The retained restore was resolved. Close and reopen this Capture to review its current saved version.' : entry ? states[entry.state] : 'Restore status is unavailable. Editing remains paused.'}</p>
      {error && <p className="research-error" role="alert">{error}</p>}
      <div className="recovery-actions"><Button variant="ghost" disabled={loading || filingBusy || history} onClick={() => setVersion(value => value + 1)}>Refresh restore status</Button>
        {entry && <Button ref={historyButton} variant="ghost" disabled={loading || filingBusy || history} onClick={() => setHistory(true)}>Inspect retained restores</Button>}</div>
    </section>}
    {!restoreBlocked && <NativeCaptureFilingReview {...props} onBlocked={setFilingBlocked} onBusy={setFilingBusy} />}
    {history && <NativeCaptureRecoveryDialog vaultId={vaultId} vaultName={vaultName} initialMode="restores" onClose={() => { setHistory(false); setVersion(value => value + 1) }}
      restoreFocus={() => { try { owner.guard(); if (visible.current) (historyButton.current ?? heading.current)?.focus() } catch { /* Retired scope. */ } }}
      onResolved={props.onResolved} />}
  </>
}
