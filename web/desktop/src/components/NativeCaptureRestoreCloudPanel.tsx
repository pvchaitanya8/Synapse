import { useLayoutEffect, useRef, useState } from 'react'
import type { NativeCaptureRestoreCloudComparison } from '../platform/nativeCaptureRestoreReview'
import { captureComparisonFields } from '../platform/nativeCaptureCloudComparison'
import RecoveryComparison from './RecoveryComparison'
import ReadOnlyText from './ui/ReadOnlyText'
import { Button } from './ui/Button'

const noChoice=()=>{ /* Comparison has no mutation choices. */ }
export default function NativeCaptureRestoreCloudPanel({comparison,onClose,busy}:{
  comparison:NativeCaptureRestoreCloudComparison;onClose:()=>void;busy:boolean
}) {
  const heading=useRef<HTMLHeadingElement>(null),[complete,setComplete]=useState(false)
  useLayoutEffect(()=>{heading.current?.focus()},[comparison])
  const {local,saved}=comparison,request=local.entry.request!
  // SQLite stores flags as integers. Normalize only the display, retaining raw fields below.
  const device=local.device ? {...local.device} : null
  if(device)for(const key of ['is_deleted','is_triaged','is_pinned'])if(device[key]===0||device[key]===1)device[key]=device[key]===1
  return <section className="capture-cloud-review recovery-review" aria-label="Cloud restore comparison">
    <h3 ref={heading} tabIndex={-1}>Cloud restore comparison</h3>
    <p role="status">{saved.state==='acknowledged'?'The original restore was accepted. This is the current cloud version, including later changes.'
      :saved.state==='unavailable'?'The cloud Capture is unavailable. Nothing can be recreated from this comparison.'
        :saved.conflict?'The cloud Capture changed after this restore was prepared.':'The cloud tombstone still matches the original restore revision.'}</p>
    {saved.reason&&<p className="capture-error" role="alert">{saved.reason}</p>}
    <p>Comparison only. Nothing has been imported, restored or submitted. The original request and device work remain unchanged.</p>
    {!device&&<p>This Capture is unavailable on this device.</p>}
    {saved.capture?.is_deleted===true&&<p>The cloud Capture is in Trash. Inspection does not restore it.</p>}
    <RecoveryComparison variant="capture-restore" identity={saved.operation_id} busy={busy}
      fields={captureComparisonFields(request.restored,device,saved.capture)} onChoice={noChoice}/>
    <details onToggle={event=>setComplete(event.currentTarget.open)}><summary>Complete restore comparison</summary>
      {complete&&<ReadOnlyText className="capture-filing-text" label="Complete restore comparison" text={JSON.stringify({
        original_tombstone:request.baseline,original_restore:request.restored,this_device:local.device,cloud_version:saved.capture},null,2)}/>}</details>
    <div className="capture-filing-actions"><Button variant="ghost" disabled={busy} onClick={onClose}>Hide restore comparison</Button></div>
  </section>
}
