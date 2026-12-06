import { useCallback, useEffect, useRef, useState } from 'react'
import { checkpointNativeRestoreResolution, discardNativeRestoreResolution, pendingNativeRestoreResolution,
  readNativeRestoreResolution, submitNativeRestoreResolution } from '../platform/nativeCaptureRestore'
import type { NativeCaptureRestoreRef } from '../platform/nativeCaptureRestore'
import type { NativeCaptureRestoreCloudComparison } from '../platform/nativeCaptureRestoreReview'
import { buildRestoreResolution, canResolveRestoreComparison, inspectRestoreResolutionReceipt, inspectRestoreResolutionRequest } from '../platform/nativeCaptureRestoreResolution'
import type { NativeRestoreResolutionRequest, NativeRestoreResolutionReceipt } from '../platform/nativeCaptureRestoreResolution'
import { equalRecoveryValue } from '../platform/recoveryMerge'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { Button } from './ui/Button'
import ConfirmDialog from './ConfirmDialog'
import { exportRecoveryValue } from './recoveryExport'

const message = (failure: unknown) => failure instanceof Error ? failure.message : String(failure)

export default function NativeRestoreResolutionPanel({ reference, userId, comparison, busy, onBusy, onApplied, onReviewRequired, onCopies }: {
  reference: NativeCaptureRestoreRef; userId: string; comparison: NativeCaptureRestoreCloudComparison|null; busy: boolean
  onBusy: (value:boolean)=>void; onApplied: ()=>Promise<void>; onReviewRequired: ()=>void; onCopies?: ()=>void
}) {
  const [request,setRequest]=useState<Readonly<NativeRestoreResolutionRequest>|null>(null)
  const [receipt,setReceipt]=useState<NativeRestoreResolutionReceipt|null>(null)
  const [loading,setLoading]=useState(true),[working,setWorking]=useState(false)
  const [error,setError]=useState<string|null>(null),[refreshError,setRefreshError]=useState<string|null>(null)
  const [confirm,setConfirm]=useState<'apply'|'discard'|null>(null)
  const alive=useRef(false),sequence=useRef(0),running=useRef(false)
  const apply=useRef<HTMLButtonElement>(null),discard=useRef<HTMLButtonElement>(null),status=useRef<HTMLParagraphElement>(null)
  const retiredComparison=useRef<NativeCaptureRestoreCloudComparison|null>(null)
  useEffect(()=>{alive.current=true;const requests=sequence;return()=>{alive.current=false;requests.current++}},[])
  const discover=useCallback(async()=>{
    if(running.current)return
    const ticket=++sequence.current,guard=workspaceSessionGuard()
    const current=()=>{guard();return alive.current&&ticket===sequence.current}
    setLoading(true);setError(null)
    try{
      const saved=await readNativeRestoreResolution(reference)
      if(!current())return
      if(saved){setReceipt(inspectRestoreResolutionReceipt(saved,reference));return}
      const pending=await pendingNativeRestoreResolution(reference)
      if(current())setRequest(pending?Object.freeze(structuredClone(inspectRestoreResolutionRequest(pending,reference))):null)
    }catch(failure){try{if(current())setError(message(failure))}catch{/* Retired private request. */}}
    finally{try{if(current())setLoading(false)}catch{/* Retired private request. */}}
  },[reference])
  useEffect(()=>{void discover()},[discover])
  const refresh=async()=>{
    const guard=workspaceSessionGuard();setRefreshError(null)
    try{await onApplied()}
    catch(failure){try{guard();if(alive.current)setRefreshError(`The decision was applied, but the view could not refresh: ${message(failure)}`)}catch{/* Retired view. */}}
  }
  const act=async(kind:'apply'|'retry'|'discard'|'export'|'refresh')=>{
    if(running.current||busy||loading)return
    const guard=workspaceSessionGuard(),ticket=sequence.current
    const current=()=>{guard();return alive.current&&ticket===sequence.current}
    running.current=true;setWorking(true);onBusy(true);setError(null)
    try{
      if(kind==='refresh'){await refresh();return}
      let exact=request
      if(kind==='apply'){
        if(!comparison)throw new Error('Compare the current cloud version before making a decision.')
        exact=buildRestoreResolution(comparison,userId);setRequest(exact)
      }
      if(!exact)throw new Error('No resolution decision is retained.')
      if(kind==='export'){
        if(current())exportRecoveryValue(exact,`synapse-restore-decision-${exact.resolution_id}.json`)
        return
      }
      if(kind==='discard'){
        await discardNativeRestoreResolution(exact)
        if(!current())return
        setRequest(null);setConfirm(null);retiredComparison.current=comparison;onReviewRequired();status.current?.focus()
      }else{
        // Reuse the same approval even when its checkpoint reply was lost.
        const retained=inspectRestoreResolutionRequest(await checkpointNativeRestoreResolution(exact),reference)
        if(!current())return
        if(!equalRecoveryValue(exact,retained))throw new Error('The checkpoint did not acknowledge this decision. Keep the original request.')
        const saved=inspectRestoreResolutionReceipt(await submitNativeRestoreResolution(exact),reference,exact)
        if(!current())return
        setReceipt(saved);setConfirm(null);await refresh()
        if(current())status.current?.focus()
      }
    }catch(failure){try{if(current())setError(message(failure))}catch{/* Never publish late private feedback. */}}
    finally{running.current=false;try{if(current()){setWorking(false);onBusy(false)}}catch{/* Retired session. */}}
  }
  const unavailable=busy||working||loading
  const eligible=comparison&&canResolveRestoreComparison(comparison)&&comparison!==retiredComparison.current
  return <section className="capture-filing-review" aria-label="Restore resolution">
    <h4>Resolve rejected restore</h4>
    <p ref={status} tabIndex={-1} role="status">{receipt?'The cloud version was adopted on this device. Earlier device notes were kept as a separate copy.':loading?'Checking retained decisions...':request?'A reviewed decision is retained. Retry keeps its original identity.':'Compare the current cloud version before choosing a resolution.'}</p>
    {error&&!confirm&&<p className="capture-error" role="alert">{error}</p>}
    {refreshError&&<p className="capture-error" role="alert">{refreshError}</p>}
    {!request&&!receipt&&comparison&&!eligible&&<p>{typeof comparison.resolution?.reason==='string'?comparison.resolution.reason:'This comparison is read-only. Keep or export the retained request.'}</p>}
    <div className="capture-filing-actions">
      {receipt?<>
        <Button variant="ghost" disabled={unavailable} onClick={()=>void act('refresh')}>Refresh current Capture view</Button>
        {onCopies&&<Button variant="ghost" disabled={unavailable} onClick={onCopies}>View preserved copies</Button>}
      </>:<>
        {!request&&error&&<Button variant="ghost" disabled={unavailable} onClick={()=>void discover()}>Check retained resolution</Button>}
        {!request&&!error&&eligible&&<Button ref={apply} disabled={unavailable} onClick={()=>{setError(null);setConfirm('apply')}}>Use the cloud version</Button>}
        {request&&<>
          <Button disabled={unavailable} onClick={()=>void act('retry')}>Retry unchanged resolution</Button>
          <Button variant="ghost" disabled={unavailable} onClick={()=>void act('export')}>Export resolution decision</Button>
          <Button ref={discard} variant="ghost" disabled={unavailable} onClick={()=>{setError(null);setConfirm('discard')}}>Discard resolution decision</Button>
        </>}
      </>}
    </div>
    {confirm&&<ConfirmDialog workspace title={confirm==='apply'?'Use the cloud version?':'Discard this resolution decision?'}
      body={confirm==='apply'?'Keep the current device Capture as a separate preserved copy, then adopt exactly the reviewed cloud version on this device. A cloud item in Trash stays deleted. Original requests and Page/Quest work stay unchanged.':'Discard only this unacknowledged resolution decision. The Capture, original restore and queued work stay unchanged. An applied decision cannot be discarded.'}
      confirmLabel={confirm==='apply'?'Preserve notes and use cloud':'Discard decision'} isDanger={confirm==='discard'} isBusy={busy||working} error={error}
      resolveReturnFocus={()=>apply.current??discard.current??status.current}
      onCancel={()=>setConfirm(null)} onConfirm={()=>void act(confirm==='apply'?request?'retry':'apply':'discard')}/>}
  </section>
}
