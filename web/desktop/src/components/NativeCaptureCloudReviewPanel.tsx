import { useLayoutEffect, useRef, useState } from 'react'
import type { NativeCaptureCloudComparison } from '../platform/nativeCaptureTriage'
import { captureComparisonSections } from '../platform/nativeCaptureCloudComparison'
import RecoveryComparison from './RecoveryComparison'
import { Button } from './ui/Button'
import ReadOnlyText from './ui/ReadOnlyText'

const noChoice = () => { /* Read-only comparison has no mutation choices. */ }
function CompleteFields({ value }: { value: object }) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Complete comparison fields</summary>
    {open && <ReadOnlyText className="capture-filing-text" label="Complete comparison fields" text={JSON.stringify(value, null, 2)} />}
  </details>
}

export default function NativeCaptureCloudReviewPanel({ comparison, onClose, busy }: {
  comparison: NativeCaptureCloudComparison; onClose: () => void; busy: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => { heading.current?.focus() }, [comparison])
  const { saved } = comparison
  return <section className="capture-cloud-review recovery-review" aria-label="Cloud filing comparison">
    <h3 ref={heading} tabIndex={-1}>Cloud filing comparison</h3>
    <p role="status">{saved.state === 'acknowledged' ? 'The original filing was accepted. Later cloud changes are included below.'
      : saved.state === 'unavailable' ? 'This filing cannot be applied to the current cloud state.'
        : saved.conflict ? 'The cloud Capture changed since this filing was prepared.' : 'The cloud Capture still matches the original source revision.'}</p>
    {saved.reason && <p className="capture-error" role="alert">{saved.reason}</p>}
    <p>Nothing has been replaced or submitted. Your original filing remains on this device.</p>
    {saved.state === 'unavailable' && <p>Missing or deleted items cannot be recreated here. Restore deleted items through Trash where you have access.</p>}
    {captureComparisonSections(comparison).map(section => <section key={section.key} aria-label={`${section.label} versions`}>
      <h4>{section.label}</h4>
      {!section.local && <p>This item is unavailable on this device.</p>}
      {!section.saved && <p>{saved.state === 'review' && section.key !== 'capture'
        ? 'This filing has not created this item in the cloud.' : 'This item is unavailable in the cloud comparison.'}</p>}
      {section.local?.is_deleted === true && <p>This device has this item in Trash.</p>}
      {section.saved?.is_deleted === true && <p>The cloud version is in Trash.</p>}
      <RecoveryComparison variant="capture-cloud" fields={section.fields} busy={busy}
        identity={`${saved.operation_id}-${section.key}`} onChoice={noChoice} />
      <CompleteFields value={{ original_filing: section.original, this_device: section.local, cloud_version: section.saved }} />
    </section>)}
    <div className="capture-filing-actions"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Hide cloud comparison</Button></div>
  </section>
}
