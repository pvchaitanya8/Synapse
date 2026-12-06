import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { QuestCollection } from '../types/workspace'
import { browserDraftLease, browserRequest, browserSessionGuard, type BrowserDraftLease } from '../platform/browserSession'
import { listDrafts, readDraft, type RecoveryDraft } from '../platform/drafts'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import { exportPageQuestOperation, inspectPageQuestOperation, loadPageQuestSource, newPageQuestForm, PageQuestCheckpoint, pageQuestRequest,
  readPageQuestForm, reopenRejectedPageQuest, stagePageQuest, submitPageQuest,
  type PageQuestForm, type PageQuestRequest, type PageQuestSource } from '../platform/pageQuests'
import ConfirmDialog from './ConfirmDialog'
import Select from './ui/Select'
import Textarea from './ui/Textarea'
import DateTimeField from './ui/DateTimeField'
import { Button } from './ui/Button'
import { Plus, Trash2 } from './ui/icons'
import { exportRecoveryDrafts } from './recoveryExport'
import '../styles/sapphire.css'
import '../styles/pageQuests.css'

type Saved = Awaited<ReturnType<typeof submitPageQuest>>
const recoveryActionStyle = { height: 'auto', minHeight: 'var(--touch-control-size)', padding: '10px 16px', whiteSpace: 'normal', lineHeight: 1.4 } satisfies CSSProperties
export default function PageQuestEditor({ vaultId, pageId, previous, embedded = false, returnFocus,
  onClose, onSaved, onResumeDraft, onBeforeLeave, onBusyChange, onDiscardDraft }: {
  vaultId: string; pageId: string; previous?: RecoveryDraft; embedded?: boolean; returnFocus?: HTMLElement | null
  onClose: () => void; onSaved: (result: Saved) => Promise<void>; onResumeDraft: (draft: RecoveryDraft) => void
  onBeforeLeave?: (keep: (() => Promise<void>) | null) => void
  onBusyChange?: (busy: boolean) => void
  onDiscardDraft?: (draft: RecoveryDraft) => void
}) {
  const [values, setValues] = useState<PageQuestForm | null>(() => previous?.workflow === 'page_quest_form' ? readPageQuestForm(previous) : null)
  const [data, setData] = useState<{ source: PageQuestSource; collections: QuestCollection[] } | null>(null)
  const [operation, setOperation] = useState<RecoveryDraft | null>(() => previous?.workflow === 'page_quest_operation' ? previous : null)
  const [review, setReview] = useState<{ signature: string; source: PageQuestSource; body: PageQuestRequest } | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false)
  const [edited, setEdited] = useState(false)
  const [composing, setComposing] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [retry, setRetry] = useState(0), [saved, setSaved] = useState(false)
  const alive = useRef(true), writing = useRef(false), acknowledged = useRef(false)
  const request = useRef<AbortController | null>(null), fields = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLInputElement>(null), errorElement = useRef<HTMLParagraphElement>(null)
  const create = useCallback((lease: BrowserDraftLease, vault: string, editor: string) =>
    new PageQuestCheckpoint(lease, vault, previous?.workflow === 'page_quest_form' ? previous : null, editor), [previous])
  const dirty = edited && Boolean(data) && !operation && !saved
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId, entityId: values?.identity.id, values,
    dirty, composing, frozen: loading || busy || Boolean(operation) || saved, onLeave: onClose,
    label: 'Private Quest preview', prefix: 'page-quest', create,
    previous: previous?.workflow === 'page_quest_form' ? previous : undefined, registerNavigation: !embedded })
  const blocked = loading || busy || checkpoint.paused || Boolean(operation) || saved
  const badCollection = Boolean(values?.collectionId && data && !data.collections.some(item => item.id === values.collectionId))
  useEffect(() => { alive.current = true; return () => { alive.current = false; request.current?.abort() } }, [])
  useEffect(() => {
    const controller = new AbortController(), guard = browserSessionGuard()
    request.current = controller
    const current = () => { try { guard(); return alive.current && !controller.signal.aborted } catch { return false } }
    void (async () => {
      const lease = browserDraftLease()
      if (!lease || (previous && previous.userId !== lease.userId)) throw new Error('Open the account that owns this preview.')
      if (previous) {
        const stored = await readDraft(previous.key)
        if (!stored || stored.generation !== previous.generation) throw new Error('This preview changed. Reopen Recovery drafts.')
        if (previous.workflow === 'page_quest_operation') { inspectPageQuestOperation(stored); if (current()) setLoading(false); return }
      } else {
        const drafts = await listDrafts(lease.userId)
        const pending = drafts.filter(draft => draft.workflow === 'page_quest_operation' && draft.vaultId === vaultId)
          .find(draft => inspectPageQuestOperation(draft).source.id === pageId)
        if (pending) { if (current()) { setOperation(pending); setLoading(false) } return }
      }
      const [source, collections] = await Promise.all([loadPageQuestSource(vaultId, pageId, controller.signal),
        browserRequest<QuestCollection[]>(`/vaults/${encodeURIComponent(vaultId)}/quest-collections`, { signal: controller.signal, cache: 'no-store' })])
      if (!current()) return
      if (!Array.isArray(collections) || collections.some(item => item.vault_id !== vaultId || item.is_deleted)) throw new Error('Quest Collections could not be verified.')
      setData({ source, collections }); setValues(previous ? readPageQuestForm(previous) : newPageQuestForm(source)); setLoading(false)
    })().catch(failure => { if (current()) { setError(failure instanceof Error ? failure.message : 'The preview could not be opened.'); setLoading(false) } })
    return () => controller.abort()
  }, [vaultId, pageId, previous, retry])
  useLayoutEffect(() => {
    // The async source check can finish before React commits the new input.
    const input = title.current
    const focused = document.activeElement
    if (!loading && input && !input.matches(':disabled')
      && (!fields.current?.contains(focused) || focused === errorElement.current)) input.focus()
  }, [loading])
  useEffect(() => { if (error) (fields.current?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? errorElement.current)?.focus() }, [error])
  const keep = checkpoint.keep
  useEffect(() => { onBusyChange?.(busy || checkpoint.paused); return () => onBusyChange?.(false) }, [onBusyChange, busy, checkpoint.paused])
  useEffect(() => {
    onBeforeLeave?.(async () => { if (writing.current) throw new Error('Wait for the original save to finish.'); if (dirty) await keep() })
    return () => onBeforeLeave?.(null)
  }, [onBeforeLeave, dirty, keep])
  function update(change: (current: PageQuestForm) => PageQuestForm) {
    if (blocked || writing.current) return
    setValues(current => current ? change(current) : current); setEdited(true); setReview(null); setError('')
  }
  async function close() {
    if (writing.current || checkpoint.paused) return
    try { if (dirty) await checkpoint.close(); else onClose() }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Keep this tab open to preserve the preview.') }
  }
  async function submit() {
    if (writing.current || busy || loading || saved || checkpoint.paused || composing) return
    if (!operation && (!values || !data || badCollection)) return
    writing.current = true; setBusy(true); setError('')
    const guard = browserSessionGuard()
    const current = () => { try { guard(); return alive.current } catch { return false } }
    let submitted = operation
    try {
      if (!submitted && values && data) {
        if (!review || review.signature !== JSON.stringify(values)) {
          setEdited(true)
          await keep()
          const controller = new AbortController(); request.current = controller
          const fresh = await loadPageQuestSource(vaultId, pageId, controller.signal)
          const body = pageQuestRequest(values, fresh)
          if (!current()) return
          setData({ ...data, source: fresh }); setReview({ signature: JSON.stringify(values), source: fresh, body })
          return
        }
        await checkpoint.beforeSubmit()
        const raw = checkpoint.retainedDraft()
        if (!raw) throw new Error('Keep the preview on this device before saving.')
        submitted = await stagePageQuest(raw, review.source, review.body)
        if (!current()) return
        checkpoint.transferred(raw); setOperation(submitted); setEdited(false); setReview(null)
      }
      if (!submitted) return
      const result = await submitPageQuest(submitted)
      acknowledged.current = true
      if (!current()) return
      setSaved(true); setNotice(result.cleanupWarning ?? 'Quest saved.')
      await onSaved(result)
    } catch (failure) {
      if (!current()) return
      if (acknowledged.current) { setError('The Quest was saved, but the workspace could not refresh. Close this preview and reopen Quests.'); return }
      if (submitted) {
        const latest = await readDraft(submitted.key).catch(() => null)
        if (current() && latest) setOperation(latest)
      } else { checkpoint.resume(); setReview(null) }
      if (current()) setError(failure instanceof Error ? failure.message : 'The original request is kept. Check its save before trying another preview.')
    } finally { writing.current = false; if (current()) setBusy(false) }
  }
  async function reopen() {
    if (!operation || writing.current) return
    writing.current = true; setBusy(true)
    const guard = browserSessionGuard()
    try { const draft = await reopenRejectedPageQuest(operation); guard(); if (alive.current) onResumeDraft(draft) }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'The original operation remains in Recovery drafts.') }
    finally { writing.current = false; if (alive.current) setBusy(false) }
  }
  async function discardPreview() {
    if (!onDiscardDraft || writing.current || checkpoint.paused) return
    writing.current = true; setBusy(true)
    const guard = browserSessionGuard()
    try {
      if (dirty) await keep()
      const retained = operation ?? checkpoint.retainedDraft() ?? previous
      if (!retained) throw new Error('Reopen Recovery drafts before discarding this preview.')
      guard(); if (alive.current) onDiscardDraft(retained)
    } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'Keep this tab open to preserve the preview.') }
    finally { writing.current = false; if (alive.current) setBusy(false) }
  }
  async function exportOriginal() {
    if (!operation || writing.current || checkpoint.paused) return
    writing.current = true; setBusy(true)
    try { await exportPageQuestOperation(operation, verified => exportRecoveryDrafts([verified])) }
    catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : 'The current save record could not be exported.') }
    finally { writing.current = false; if (alive.current) setBusy(false) }
  }
  const frozen = operation ? inspectPageQuestOperation(operation) : null
  const label = operation ? 'Check original save' : review ? 'Create reviewed Quest' : 'Review Quest'
  const body = <div ref={fields} className="page-quest-content" onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
    {loading && <p role="status">Checking the source and private workspace…</p>}
    {frozen ? <section className="page-quest-retained">
      <h3>{frozen.body.title}</h3><p>The original request is kept. Check it before editing or saving again.</p>
      <dl><dt>Priority</dt><dd>{frozen.body.priority}</dd><dt>Steps</dt><dd>{frozen.body.steps.length}</dd></dl>
      <Button variant="ghost" disabled={busy} onClick={() => { void exportOriginal() }}>Export original Quest save</Button>
      {operation?.payload.rejection === 'source_changed' && <Button variant="ghost" disabled={busy} onClick={() => { void reopen() }}>Review changed source</Button>}
    </section> : values && data && <>
      <div className="page-quest-source"><small>Private source link</small><strong>{data.source.title}</strong>
        {data.source.exclude_from_ai && <span>The Quest will inherit AI exclusion from this source.</span>}
        {values.source.revision !== data.source.revision && <p>The saved source changed. Review its current context before creating the Quest.</p>}</div>
      <fieldset className="page-quest-fields" disabled={blocked}>
        <legend className="sr-only">Private Quest properties</legend>
        <label className="page-quest-wide">Quest title<input ref={title} maxLength={200} value={values.title} aria-invalid={Boolean(error && !values.title.trim()) || undefined}
          onChange={event => update(value => ({ ...value, title: event.target.value }))} /></label>
        <label className="page-quest-wide">Notes<Textarea rows={3} maxLength={16_000} value={values.description} onChange={event => update(value => ({ ...value, description: event.target.value }))} /></label>
        <label>Priority<Select layer="dialog" ariaLabel="Priority" value={values.priority} options={['none', 'low', 'medium', 'high', 'urgent'].map(value => ({ value, label: value === 'none' ? 'No priority' : value[0].toUpperCase() + value.slice(1) }))}
          onValueChange={value => { if (['none', 'low', 'medium', 'high', 'urgent'].includes(value)) update(current => ({ ...current, priority: value as PageQuestForm['priority'] })) }} /></label>
        <label>Quest Collection<Select layer="dialog" ariaLabel="Quest Collection" value={values.collectionId ?? ''}
          options={[{ value: '', label: 'Inbox' }, ...data.collections.map(item => ({ value: item.id, label: item.name })), ...(badCollection ? [{ value: values.collectionId!, label: 'Previous Quest Collection unavailable', disabled: true }] : [])]}
          onValueChange={collectionId => update(value => ({ ...value, collectionId: collectionId || null }))} /></label>
        <div className="page-quest-wide"><DateTimeField ariaLabel="Deadline" value={values.dueLocal} timeZone={values.timeZone}
          onValueChange={dueLocal => update(value => ({ ...value, dueLocal }))} /></div>
        <label className="page-quest-check page-quest-wide"><input type="checkbox" checked={values.addToMyDay} onChange={event => update(value => ({ ...value, addToMyDay: event.target.checked }))} />Add to My Day without changing the deadline</label>
        <div className="page-quest-wide"><h3>Steps</h3>{values.steps.map((step, index) => <div className="page-quest-step" key={step.id}>
          <label>Step {index + 1}<input maxLength={200} value={step.title} aria-invalid={Boolean(error && !step.title.trim()) || undefined}
            onChange={event => update(value => ({ ...value, steps: value.steps.map(item => item.id === step.id ? { ...item, title: event.target.value } : item) }))} /></label>
          <Button variant="ghost" aria-label={`Remove step ${index + 1}`} onClick={() => update(value => ({ ...value, steps: value.steps.filter(item => item.id !== step.id) }))}><Trash2 size={16} /></Button>
        </div>)}<Button variant="ghost" disabled={values.steps.length >= 64} onClick={() => update(value => ({ ...value, steps: [...value.steps, { id: crypto.randomUUID(), title: '' }] }))}><Plus size={16} />Add step</Button></div>
      </fieldset>
      {badCollection && <p role="alert">Choose an available Quest Collection or Inbox before reviewing.</p>}
      {review && <p role="status">Reviewed: one private Quest, {review.body.steps.length} steps and an exact Page link. {review.body.my_day_date ? `My Day: ${review.body.my_day_date}.` : ''} Create only when these fields are ready.</p>}
      {checkpoint.state.status !== 'idle' && <p role={checkpoint.state.error ? 'alert' : 'status'}>{checkpoint.state.error ?? (checkpoint.state.status === 'kept' ? 'Preview kept on this device; not created yet.' : 'Keeping the preview on this device…')}</p>}
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" tabIndex={-1} ref={errorElement}>{error}</p>}
    {!loading && !operation && !data && <Button variant="ghost" onClick={() => { setError(''); setLoading(true); setRetry(value => value + 1) }}>Retry source check</Button>}
  </div>
  const disabled = saved || loading || (!operation && (!values || !data || badCollection))
  if (!embedded) return <ConfirmDialog workspace title="Private Quest preview" body="Review personal work linked to this Page. The Quest and its steps stay private."
    contentClassName="sapphire page-quest-dialog" confirmLabel={label} confirmDisabled={disabled} cancelLabel={saved ? 'Close' : 'Keep and close'}
    isBusy={busy || checkpoint.paused} initialFocusRef={title} returnFocus={returnFocus}
    onCancel={() => { void close() }} onConfirm={() => { void submit() }}>{body}</ConfirmDialog>
  return <form className="sapphire page-quest-embedded" noValidate onSubmit={event => { event.preventDefault(); void submit() }}>{body}
    <div className="research-dialog-actions page-quest-actions"><Button type="submit" style={recoveryActionStyle} disabled={disabled || busy || checkpoint.paused}>{label}</Button>
      <Button variant="ghost" style={recoveryActionStyle} disabled={busy} onClick={() => { void close() }}>Keep and close</Button>
      {onDiscardDraft && <Button variant="ghost" style={recoveryActionStyle} disabled={busy || checkpoint.paused} onClick={() => { void discardPreview() }}>Discard private Quest draft</Button>}</div></form>
}
