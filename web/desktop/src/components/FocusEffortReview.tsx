import { useLayoutEffect, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import { browserSessionGuard } from '../platform/browserSession'
import { readFocusEffort, previewFocusEffort, stageFocusEffort, submitFocusEffort, type FocusEffortReview as Review } from '../platform/focusEffort'
import type { FocusHistoryItem } from '../platform/focusHistory'
import type { RecoveryDraft } from '../platform/drafts'

const message = (error: unknown) => error instanceof Error ? error.message : 'Could not verify this Focus effort request.'

export default function FocusEffortReview({ vaultId, item, trigger, onClose, onAcknowledged, resolveSavedFocus }: {
  vaultId: string; item: FocusHistoryItem; trigger: HTMLElement; onClose: () => void
  onAcknowledged: (minutes: number) => void; resolveSavedFocus: () => HTMLElement | null
}) {
  const [minutes, setMinutes] = useState(String(item.elapsed_seconds / 60))
  const [review, setReview] = useState<Review | null>(null)
  const [kept, setKept] = useState<RecoveryDraft | null>(null)
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  const maximum = item.elapsed_seconds / 60
  const valid = /^[1-9][0-9]*$/.test(minutes) && Number(minutes) <= maximum
  useLayoutEffect(() => () => active.current?.abort(), [])

  const confirm = async () => {
    if (saved) { onClose(); return }
    if (active.current || !valid || !item.quest) return
    const controller = new AbortController()
    const guard = browserSessionGuard()
    const current = () => { controller.signal.throwIfAborted(); guard() }
    active.current = controller
    setBusy(true)
    setError(null)
    try {
      if (!review) {
        const next = await previewFocusEffort(vaultId, item, Number(minutes), controller.signal)
        current()
        setReview(next)
        return
      }
      const draft = kept ?? await stageFocusEffort(vaultId, review)
      current()
      setKept(draft)
      const warning = await submitFocusEffort(draft)
      current()
      setSaved(true)
      onAcknowledged(review.selection.minutes)
      if (warning) setError(warning)
    } catch (failure) {
      try { current(); setError(message(failure)) } catch { /* The owning scope retired. */ }
    } finally {
      active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <ConfirmDialog workspace returnFocus={trigger} resolveReturnFocus={() => saved || !trigger.isConnected ? resolveSavedFocus() : trigger}
    title={saved ? 'Focus effort saved' : review ? 'Confirm Quest effort' : 'Review Focus effort'}
    body={saved ? 'The confirmed effort appears in completed Focus history.'
      : 'Count completed Focus minutes toward the linked Quest. This does not complete the Quest or award XP.'}
    confirmLabel={saved ? 'Done' : kept ? 'Check original effort save' : review ? 'Confirm effort' : 'Review minutes'}
    cancelLabel={review && !kept ? 'Change minutes' : 'Close'} confirmDisabled={!valid} isBusy={busy}
    error={error} initialFocusRef={input}
    onConfirm={() => void confirm()} onCancel={() => { if (review && !kept) { setReview(null); setError(null) } else onClose() }}>
    {review ? <p className="text-[var(--text-primary)]">{review.selection.minutes} min on {review.questTitle}</p>
      : <label className="focus-durations">Completed minutes (up to {maximum})
        <input ref={input} value={minutes} inputMode="numeric" disabled={busy} aria-invalid={!valid}
          onChange={event => setMinutes(event.target.value)} />
      </label>}
  </ConfirmDialog>
}

export function FocusEffortRecovery({ draft, onBusyChange, onSaved, onDiscard }: {
  draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>; onDiscard: (draft: RecoveryDraft) => void
}) {
  const [busy, setBusy] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  let minutes: number | null = null
  try { minutes = readFocusEffort(draft).minutes } catch { /* The original bytes remain available for export. */ }
  const submit = async () => {
    if (minutes === null || running.current) return
    running.current = true
    const guard = browserSessionGuard()
    setBusy(true)
    onBusyChange(true)
    setError(null)
    try {
      if (!acknowledged) {
        const warning = await submitFocusEffort(draft)
        guard()
        setAcknowledged(true)
        if (warning) { setError(warning); return }
      }
      await onSaved()
    } catch (failure) {
      try { guard(); setError(message(failure)) } catch { /* The owning scope retired. */ }
    } finally {
      running.current = false
      try { guard(); setBusy(false); onBusyChange(false) } catch { /* The owning scope retired. */ }
    }
  }
  return <section className="sapphire page-quest-embedded" aria-label="Confirmed Focus effort recovery">
    <h3>{draft.title}</h3>
    <p>{minutes === null ? 'The original request could not be verified.' : minutes + ' completed minutes'}</p>
    {!acknowledged && <p role="status">Outcome unknown. Check the original save or export the request to preserve it.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="research-dialog-actions">
      <Button disabled={busy || minutes === null} onClick={() => void submit()}>
        {acknowledged ? 'Refresh saved effort' : 'Check original effort save'}
      </Button>
      {acknowledged && error && <Button variant="ghost" disabled={busy} onClick={() => onDiscard(draft)}>
        Remove verified local copy
      </Button>}
    </div>
  </section>
}
