import { useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { readDraft, type RecoveryDraft } from '../platform/drafts'
import { keepFocusRepair, previewFocusRepair, readFocusCompletion, retainedFocusRepair, submitFocusCompletion,
  submitFocusRepair, type FocusRepairPreview } from '../platform/focusHistory'
import { Button } from './ui/Button'

export default function FocusRecoveryReview({ draft, discardPending = false, onBusyChange, onSaved, onDiscard }: {
  draft: RecoveryDraft; discardPending?: boolean; onBusyChange: (busy: boolean) => void
  onSaved: () => Promise<void>; onDiscard: (draft: RecoveryDraft) => void
}) {
  const [busy, setBusy] = useState(false), [saved, setSaved] = useState(false), [error, setError] = useState<string | null>(null)
  const [workingDraft, setWorkingDraft] = useState(draft)
  const [preview, setPreview] = useState<FocusRepairPreview | null>(null)
  const submitting = useRef(false)
  let valid = true, linked = false, retained: FocusRepairPreview | null = null
  try {
    linked = readFocusCompletion(workingDraft).quest_id !== null
    retained = retainedFocusRepair(workingDraft)
  } catch { valid = false }
  const run = async (action: () => Promise<void>) => {
    if (submitting.current || discardPending || !valid) return
    const guard = browserSessionGuard()
    submitting.current = true; setBusy(true); onBusyChange(true); setError(null)
    try {
      await action()
    } catch (failure) {
      try { guard(); setError(failure instanceof Error ? failure.message : 'The history outcome is uncertain. Keep this original record.') } catch { /* Retired account cannot publish. */ }
    } finally {
      submitting.current = false
      try { guard(); setBusy(false); onBusyChange(false) } catch { /* Parent retires with its account. */ }
    }
  }
  const submit = () => run(async () => {
    const guard = browserSessionGuard()
    if (!saved) {
      let target = workingDraft
      if (preview && !retained) {
        target = await keepFocusRepair(workingDraft, preview)
        guard()
        setWorkingDraft(target)
        setPreview(null)
      }
      const result = retainedFocusRepair(target)
        ? await submitFocusRepair(target)
        : await submitFocusCompletion(target)
      guard(); setSaved(true)
      if (result.cleanupWarning) { setError(result.cleanupWarning); return }
    }
    try { await onSaved() }
    catch { guard(); setError('Focus history saved, but the workspace could not refresh. Refresh saved history again.') }
  })
  const reviewReplacement = () => run(async () => {
    const guard = browserSessionGuard()
    const result = await previewFocusRepair(workingDraft)
    guard()
    setPreview(result)
  })
  const discard = async () => {
    const guard = browserSessionGuard()
    try {
      const current = await readDraft(workingDraft.key)
      guard()
      if (!current || current.generation !== workingDraft.generation) throw new Error('This Focus record changed. Reopen Recovery drafts.')
      onDiscard(current)
    } catch (failure) { try { guard(); setError(failure instanceof Error ? failure.message : 'The record could not be checked.') } catch { /* Retired account. */ } }
  }
  return <section className="sapphire page-quest-embedded" aria-label="Completed Focus recovery">
    <h3>{draft.title}</h3>
    <p>{saved ? 'Completed history is saved.' : retained ? 'The unlinked replacement is kept. Check its original save to resolve the outcome.'
      : preview ? 'The server confirmed that the original save was rejected. You can save the same completed time without the Quest link.'
      : 'This timer has ended. Retry its original save to resolve the outcome without recording it twice.'} Quest status and XP are unchanged.</p>
    {preview && <p role="status">{preview.elapsed_seconds / 60} completed {preview.mode === 'work' ? 'Focus' : 'break'} minutes. No Quest link.</p>}
    {!valid && <p role="alert">The original history record cannot be verified. Export it before discarding it.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="research-dialog-actions">
      <Button disabled={busy || discardPending || !valid} onClick={() => { void submit() }}>
        {saved ? 'Refresh saved history' : retained ? 'Check original replacement' : preview ? 'Save completed time without Quest' : 'Retry original history save'}
      </Button>
      {!saved && !retained && (preview
        ? <Button variant="ghost" disabled={busy || discardPending} onClick={() => setPreview(null)}>Keep original request</Button>
        : linked && <Button variant="ghost" disabled={busy || discardPending || !valid}
            onClick={() => { void reviewReplacement() }}>Review saving without Quest</Button>)}
      <Button variant="ghost" disabled={busy || discardPending} onClick={() => { void discard() }}>Discard local history record</Button>
    </div>
  </section>
}
