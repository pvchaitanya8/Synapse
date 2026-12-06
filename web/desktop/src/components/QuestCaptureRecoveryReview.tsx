import { useEffect, useRef, useState } from 'react'
import { inspectBrowserDraft } from '../platform/browserRepository'
import { browserDraftLease } from '../platform/browserSession'
import { listDrafts, readDraft, removeDraft, type RecoveryDraft } from '../platform/drafts'
import { keepQuestCapture, questCaptureSession, readQuestCapture, type QuestCaptureRecord } from '../platform/questCaptureRecovery'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useQuestStore } from '../store/questStore'
import { questLocalTime, questScheduleInstant } from '../utils/questSchedule'
import { questRecurrenceParts } from '../utils/questRecurrence'
import DateTimeField from './ui/DateTimeField'
import DateField from './ui/DateField'
import Select from './ui/Select'

export default function QuestCaptureRecoveryReview({ draft, onBusyChange, onSaved, onDiscard, onTrash, onDraftChange }: {
  draft: RecoveryDraft; onBusyChange: (busy: boolean) => void; onSaved: () => Promise<void>
  onDiscard: (draft: RecoveryDraft) => void; onTrash: (vaultId: string) => void; onDraftChange: (draft: RecoveryDraft) => void
}) {
  const vault = useWorkspaceStore(state => state.vaults.find(item => item.id === state.activeVaultId))
  const collections = useQuestStore(state => state.collections)
  const [values, setValues] = useState<QuestCaptureRecord | null>(null)
  const [due, setDue] = useState('')
  const [reminder, setReminder] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [target, setTarget] = useState<'missing' | 'available' | 'deleted' | null>(null)
  const [busy, setBusy] = useState(false)
  const [retryOnly, setRetryOnly] = useState(false)
  const retained = useRef(draft)
  const acknowledged = useRef(false)
  const attempt = useRef<object>({})
  const frozen = useRef<QuestCaptureRecord | null>(null)
  const lock = useRef(false)
  const mounted = useRef(true)
  const composing = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const vaultReady = Boolean(vault && !vault.is_deleted && vault.vault_type === 'cloud' && vault.id === draft.vaultId && vault.user_id === draft.userId)
  const current = (guard: () => void) => {
    try { guard(); const workspace = useWorkspaceStore.getState(); return mounted.current && workspace.activeVaultId === draft.vaultId
      && workspace.vaults.some(item => item.id === draft.vaultId && item.user_id === draft.userId && item.vault_type === 'cloud' && !item.is_deleted) }
    catch { return false }
  }

  const review = async () => {
    if (lock.current || !vaultReady) return
    const guard = questCaptureSession(draft.userId)
    lock.current = true; setBusy(true); onBusyChange(true); setError(null); setValues(null); setTarget(null)
    try {
      const stored = await readDraft(draft.key)
      if (!current(guard)) return
      if (!stored || stored.generation !== retained.current.generation) throw new Error('This capture changed. Reopen Recovery drafts.')
      const form = readQuestCapture(stored)
      const pending = await listDrafts(draft.userId)
      if (!current(guard)) return
      if (pending.some(item => !item.workflow && (item.entityId === draft.entityId || item.entityId === form.identity.reminderId) && item.operationId)) {
        throw new Error('Review the submitted task change set first. Its acknowledgment is still uncertain.')
      }
      const snapshot = await inspectBrowserDraft(stored)
      if (!current(guard)) return
      setTarget(snapshot.state)
      if (snapshot.state === 'missing') {
        setValues(form); setDue(questLocalTime(form.form.dueDate) || form.form.dueDate || '')
        setReminder(questLocalTime(form.form.reminderAt) || form.form.reminderAt || '')
      }
    } catch (failure) { if (current(guard)) setError(failure instanceof Error ? failure.message : 'Could not review this capture.') }
    finally { lock.current = false; if (current(guard)) { setBusy(false); onBusyChange(false) } }
  }
  const save = async () => {
    if (lock.current || composing.current || !vaultReady || !values) return
    const guard = questCaptureSession(draft.userId)
    lock.current = true; setBusy(true); onBusyChange(true); setError(null)
    try {
      if (!frozen.current && !acknowledged.current) {
        if (!values.form.title.trim()) throw new Error('Enter a task title.')
        if (values.form.rrule) questRecurrenceParts(values.form.rrule)
        if (values.form.collectionId && !collections.some(item => item.id === values.form.collectionId && item.vault_id === draft.vaultId && !item.is_deleted)) {
          throw new Error('Choose an available collection, or explicitly select Tasks.')
        }
        const record: QuestCaptureRecord = { identity: values.identity, form: { ...values.form,
          title: values.form.title.trim(), dueDate: questScheduleInstant(due, undefined, values.form.dueDate),
          reminderAt: questScheduleInstant(reminder, undefined, values.form.reminderAt) } }
        const lease = browserDraftLease()
        if (!lease || lease.userId !== draft.userId) throw new Error('The workspace session changed.')
        const kept = await keepQuestCapture({ userId: draft.userId, vaultId: draft.vaultId,
          editorId: draft.editorId ?? 'quest-capture-review', values: record, previous: retained.current,
          isCurrent: () => current(guard), lease })
        if (!current(guard)) return
        retained.current = kept; onDraftChange(kept); frozen.current = record; setRetryOnly(true)
      }
      if (!acknowledged.current && frozen.current) {
        const { form, identity } = frozen.current
        await useQuestStore.getState().createQuest(draft.vaultId, form.title, 'todo', form.collectionId, null, {
          priority: form.priority, dueDate: form.dueDate, category: form.category, rrule: form.rrule, myDayDate: form.myDayDate,
          captureIdentity: identity, captureReminderAt: form.reminderAt, openAfterCreate: false, attempt: attempt.current,
        })
        if (!current(guard)) return
        acknowledged.current = true
      }
      if (!await removeDraft(retained.current.key, retained.current.generation)) throw new Error('Task saved, but a newer capture remains. Reopen Recovery drafts.')
      if (current(guard)) await onSaved()
    } catch (failure) { if (current(guard)) setError(failure instanceof Error ? failure.message : 'The capture was not acknowledged. Its draft remains available.') }
    finally { lock.current = false; if (current(guard)) { setBusy(false); onBusyChange(false) } }
  }
  const update = (patch: Partial<QuestCaptureRecord['form']>) => setValues(value => value ? { ...value, form: { ...value.form, ...patch } } : value)
  const disabled = busy || retryOnly || !vaultReady
  return <section aria-label="Task capture review" aria-busy={busy}>
    <p>Review the captured title and schedule before creating a task.</p>
    {!vaultReady && <p role="status">Open the original cloud vault to review this capture. Export remains available.</p>}
    {error && <p role="alert" className="research-error">{error}</p>}
    {target === 'available' && <p>This task identity is already saved. Discard the local capture after checking the task; it will not be recreated or overwritten.</p>}
    {target === 'deleted' && <p>This task is in Trash. Restore it there before making changes. <button type="button" disabled={busy} onClick={() => onTrash(draft.vaultId)}>Open Trash</button></p>}
    {!values && <button type="button" disabled={busy || !vaultReady} onClick={() => void review()}>Review task capture</button>}
    {values && <form className="recovery-capture-form" noValidate onSubmit={event => { event.preventDefault(); void save() }} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}>
      <p className="recovery-warning">Captured text: {values.form.rawTitle}</p>
      <label>Task title<input value={values.form.title} disabled={disabled} onChange={event => update({ title: event.target.value })} /></label>
      <Select ariaLabel="Task collection" layer="dialog" disabled={disabled} value={values.form.collectionId ?? '__tasks__'} onValueChange={value => update({ collectionId: value === '__tasks__' ? null : value })}
        options={[{ value: '__tasks__', label: 'Tasks' }, ...collections.filter(item => item.vault_id === draft.vaultId && !item.is_deleted).map(item => ({ value: item.id, label: item.name })),
          ...(values.form.collectionId && !collections.some(item => item.id === values.form.collectionId && item.vault_id === draft.vaultId && !item.is_deleted) ? [{ value: values.form.collectionId, label: 'Original collection unavailable' }] : [])]} />
      <DateTimeField ariaLabel="Task due" value={due} onValueChange={setDue} disabled={disabled} />
      <DateTimeField ariaLabel="Task reminder" value={reminder} onValueChange={setReminder} disabled={disabled} />
      <DateField ariaLabel="My Day date" value={values.form.myDayDate ?? ''} onValueChange={value => update({ myDayDate: value || null })} disabled={disabled} />
      <Select ariaLabel="Task priority" layer="dialog" value={values.form.priority} disabled={disabled}
        onValueChange={value => update({ priority: value as QuestCaptureRecord['form']['priority'] })} options={['none', 'low', 'medium', 'high', 'urgent'].map(value => ({ value, label: value }))} />
      <label>Category<input value={values.form.category ?? ''} disabled={disabled} onChange={event => update({ category: event.target.value || null })} /></label>
      <label>Repeat rule<input value={values.form.rrule ?? ''} disabled={disabled} onChange={event => update({ rrule: event.target.value || null })} /></label>
      <div className="research-dialog-actions"><button className="research-primary" type="submit" disabled={busy || !vaultReady}>{acknowledged.current ? 'Finish capture' : retryOnly ? 'Retry original capture' : 'Create reviewed task'}</button></div>
    </form>}
    <div className="research-dialog-actions"><button type="button" disabled={busy} onClick={() => onDiscard(retained.current)}>Discard capture</button></div>
  </section>
}
