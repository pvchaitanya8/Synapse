import { useCallback, useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Download, Search, X } from './ui/icons'
import ConfirmDialog from './ConfirmDialog'
import SmartMemoRecovery from './SmartMemoRecovery'
import { inspectBrowserDraft, recoverBrowserDraft } from '../platform/browserRepository'
import { listDrafts, readDraft, removeDraftBatch, type RecoveryDraft } from '../platform/drafts'
import { browserSessionGuard } from '../platform/browserSession'
import { compareRecovery, mergeRecovery, retainRecoveryChoices, recoveryLabel as label, type RecoveryField, type RecoverySnapshot } from '../platform/recoveryMerge'
import { groupRecoveryDrafts, orderedAtomicDrafts, recoveryStatus } from '../platform/recoverySet'
import AtomicRecoveryReview from './AtomicRecoveryReview'
import DatabankRecoveryReview from './DatabankRecoveryReview'
import DatabankSchemaRecoveryReview from './DatabankSchemaRecoveryReview'
import { submitDatabankChange } from '../platform/databank'
import RecoveryComparison from './RecoveryComparison'
import CalendarSeriesRestoreReview from './CalendarSeriesRestoreReview'
import QuestCollectionRestoreReview from './QuestCollectionRestoreReview'
import QuestUndoReview from './QuestUndoReview'
import FocusRecoveryReview from './FocusRecoveryReview'
import { FocusEffortRecovery } from './FocusEffortReview'
import { ResumeTimeBlockForm, TimeBlockRecovery } from './TimeBlockWorkbench'
import CalendarRecurrenceRecovery from './CalendarRecurrenceRecovery'
import ProtectedOperationRecovery from './ProtectedOperationRecovery'
import HabitSessionWorkbench from './HabitSessionWorkbench'
import SynixRecoveryReview from './SynixRecoveryReview'
import SynixPromptRecoveryReview from './SynixPromptRecoveryReview'
import SynixConnectedRecovery from './SynixConnectedRecovery'
import SynixQuestDecisionRecovery from './SynixQuestDecisionRecovery'
import SynixScheduleDecisionRecovery from './SynixScheduleDecisionRecovery'
import SynixDecisionRecoveryReview from './SynixDecisionRecoveryReview'
import type { SynixAgentResponse } from '../types/synix'
import { exportRecoveryDrafts } from './recoveryExport'
import CaptureFormRecoveryReview from './CaptureFormRecoveryReview'
import QuestCompletionRecoveryReview from './QuestCompletionRecoveryReview'
import QuestCaptureRecoveryReview from './QuestCaptureRecoveryReview'
import CollectionFormRecoveryReview from './CollectionFormRecoveryReview'
import QuestStepFormRecoveryReview from './QuestStepFormRecoveryReview'
import HabitFormRecoveryReview from './HabitFormRecoveryReview'
import QuestLinkFormRecoveryReview from './QuestLinkFormRecoveryReview'
import PageVersionFormRecoveryReview from './PageVersionFormRecoveryReview'
import PageVersionRecoveryReview from './PageVersionRecoveryReview'
import PageRestoreReviewPanel from './PageRestoreReviewPanel'
import PageQuestRecoveryReview from './PageQuestRecoveryReview'

type Props = { drafts: RecoveryDraft[]; listState?: 'checking' | 'unavailable' | 'ready'; vaultNames: Record<string, string>; onClose: () => void; onSaved: () => Promise<void>; onTrash: (vaultId: string, target?: 'quests') => void; restoreFocus: () => void; onSynixRecovered: (response: SynixAgentResponse, draft: RecoveryDraft) => void; onSynixPromptRecovered?: (draft: RecoveryDraft) => Promise<void>; onConnectedFormRecovered?: (draft: RecoveryDraft) => Promise<void>; onVersionTitleRecovered?: (draft: RecoveryDraft) => Promise<void> }

export default function RecoveryDialog({ drafts, listState = 'ready', vaultNames, onClose, onSaved, onTrash, restoreFocus, onSynixRecovered, onSynixPromptRecovered, onConnectedFormRecovered, onVersionTitleRecovered }: Props) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<RecoveryDraft | null>(null)
  const [selectedMembers, setSelectedMembers] = useState<RecoveryDraft[]>([])
  const [current, setCurrent] = useState<RecoverySnapshot | null>(null)
  const [fields, setFields] = useState<RecoveryField[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState<RecoveryDraft[] | null>(null)
  const request = useRef(0)
  const searchInput = useRef<HTMLInputElement>(null)
  const discardReturnFocus = useRef<HTMLElement | null>(null)
  const mounted = useRef(true)
  const writing = useRef(false)
  const exporting = useRef(false)
  const beforeLeave = useRef<(() => Promise<void>) | null>(null)
  const setBeforeLeave = useCallback((callback: (() => Promise<void>) | null) => { beforeLeave.current = callback }, [])
  useEffect(() => { mounted.current = true; const requests = request; return () => { mounted.current = false; requests.current++ } }, [])
  const owns = (sequence: number, guard: () => void) => {
    try { guard(); return mounted.current && request.current === sequence } catch { return false }
  }
  const changeBusy = useCallback((value: boolean) => { writing.current = value; setBusy(value) }, [])

  const inspect = async (draft: RecoveryDraft, retain: RecoveryField[] = []) => {
    const sequence = ++request.current
    const guard = browserSessionGuard()
    setSelected(draft); setSelectedMembers([]); setCurrent(null); setLoading(true); setError(null)
    try {
      const stored = await readDraft(draft.key)
      if (!owns(sequence, guard)) return
      if (!stored || stored.generation !== draft.generation) throw new Error('This draft changed. Close and reopen Recovery drafts.')
      if (draft.workflow === 'synix_connected_turn' || draft.workflow === 'synix_connected_form'
        || draft.workflow === 'synix_quest_decision' || draft.workflow === 'synix_schedule_decision'
        || draft.workflow === 'calendar_recurrence_edit' || draft.workflow === 'graph_checkpoint'
        || draft.workflow === 'graph_view_save' || draft.workflow === 'page_template_insert' || draft.workflow === 'smart_memo_operation'
        || draft.workflow === 'capture_archive' || draft.workflow === 'capture_tag' || draft.workflow === 'vault_tag') return true
      const snapshot = await inspectBrowserDraft(draft)
      if (!owns(sequence, guard)) return
      setCurrent(snapshot)
      setFields(retainRecoveryChoices(compareRecovery(draft, snapshot), retain))
      return true
    } catch (failure) {
      if (owns(sequence, guard)) setError(failure instanceof Error ? failure.message : 'Could not load the saved version.')
      return false
    } finally { if (owns(sequence, guard)) setLoading(false) }
  }

  const saved = async () => {
    const sequence = request.current
    const guard = browserSessionGuard()
    if (!owns(sequence, guard)) return
    changeBusy(false); setSelected(null); setSelectedMembers([]); setCurrent(null); setFields([])
    setNotice('Changes saved.'); searchInput.current?.focus()
    try { await onSaved() }
    catch { if (owns(sequence, guard)) setError('Changes were saved, but the workspace could not refresh. Reload to see the saved version.') }
  }

  const save = async (retryOriginal = false) => {
    if (!selected || writing.current || loading || (!retryOriginal && !current)) return
    let sequence = request.current
    const guard = browserSessionGuard()
    changeBusy(true); setError(null); setNotice(null)
    try {
      if (retryOriginal) await recoverBrowserDraft(selected)
      else {
        if (!current) return
        await recoverBrowserDraft(selected, { payload: mergeRecovery(current, fields), snapshot: current })
      }
      if (owns(sequence, guard)) await saved()
    } catch (failure) {
      if (!owns(sequence, guard)) return
      const message = failure instanceof Error ? failure.message : 'Recovery failed. Your draft is still available.'
      try {
        const latest = await readDraft(selected.key)
        if (!owns(sequence, guard)) return
        if (!latest) throw new Error('The recovery record is no longer available. Refresh Recovery drafts before retrying.')
        if (message.includes('revision conflict') || latest.generation !== selected.generation) {
          const compared = await inspect(latest, fields)
          sequence++
          if (!compared) return
        }
        if (owns(sequence, guard)) setError(message.includes('revision conflict')
          ? 'The saved version changed again. Review the updated comparison before saving. Choices for unchanged draft values have been retained.' : message)
      } catch (storageFailure) {
        if (owns(sequence, guard)) setError(`${message} ${storageFailure instanceof Error ? storageFailure.message : 'Reopen Recovery drafts before retrying.'}`)
      }
    } finally { if (owns(sequence, guard)) changeBusy(false) }
  }

  const exportDraft = async (draft: RecoveryDraft) => {
    if (exporting.current || writing.current) return
    exporting.current = true
    const sequence = request.current
    const guard = browserSessionGuard()
    try {
      const members = selectedMembers.length ? selectedMembers : [draft]
      const stored = await listDrafts(draft.userId)
      if (!owns(sequence, guard)) return
      const latest = members.map(member => stored.find(item => item.key === member.key))
      if (latest.some((item, index) => !item || item.userId !== members[index].userId || item.vaultId !== members[index].vaultId
        || item.entityId !== members[index].entityId || item.entityType !== members[index].entityType)) {
        throw new Error('These recovery records changed. Close and reopen Recovery drafts before exporting.')
      }
      const retained = latest.filter((item): item is RecoveryDraft => Boolean(item))
      if (members[0].pendingOperationId) {
        if (retained.some(item => !item.pendingOperationId || item.pendingOperationId !== retained[0].pendingOperationId)) {
          throw new Error('The retained change set changed membership. Reopen Recovery drafts before exporting.')
        }
        if (retained.every(item => item.pendingOperationSize !== undefined && item.pendingOperationIndex !== undefined)) orderedAtomicDrafts(retained)
      }
      exportRecoveryDrafts(retained)
    } catch (failure) {
      if (owns(sequence, guard)) setError(failure instanceof Error ? failure.message : 'Could not export the retained draft.')
    } finally { exporting.current = false }
  }
  const filtered = groupRecoveryDrafts(drafts).filter(members => members.some(draft => `${draft.title} ${vaultNames[draft.vaultId] ?? ''} ${draft.entityType}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())))
  const actionable = fields.some(field => field.editable && field.choice === 'draft')
  const unresolved = fields.some(field => field.editable && !field.choice)
  const canRetryOriginal = Boolean(selected?.operationId && (current?.state === 'available'
    || (current?.state === 'deleted' && selected.restore && selected.entityType === 'capture_item')))

  const leave = async (next: () => void) => {
    if (writing.current) return
    const guard = browserSessionGuard()
    const sequence = request.current
    changeBusy(true); setError(null)
    try {
      await beforeLeave.current?.()
      if (owns(sequence, guard)) { changeBusy(false); next() }
    } catch (failure) { if (owns(sequence, guard)) setError(failure instanceof Error ? failure.message : 'Keep this dialog open until your input is retained.') }
    finally { if (owns(sequence, guard)) changeBusy(false) }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !writing.current) void leave(onClose) }}><Dialog.Portal>
    <Dialog.Overlay className="research-overlay" />
    <Dialog.Content className="research-dialog recovery-dialog" onEscapeKeyDown={event => { if (writing.current) event.preventDefault() }} onInteractOutside={event => { if (writing.current) event.preventDefault() }} onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <div className="recovery-heading"><div><Dialog.Title>Recovery drafts</Dialog.Title><Dialog.Description>Review unsaved changes before saving them.</Dialog.Description></div><Dialog.Close asChild><button type="button" disabled={busy} aria-label="Close recovery"><X size={18} /></button></Dialog.Close></div>
      {error && <div role="alert" className="research-error">{error}</div>}
      {notice && <p role="status">{notice}</p>}
      <div className="research-search"><Search size={17} /><input ref={searchInput} aria-label="Search recovery drafts" placeholder="Search by title, vault, or type" value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear recovery search" onClick={() => { setQuery(''); searchInput.current?.focus() }}><X size={16} /></button>}</div>
      <div className="recovery-layout">
        <div className="recovery-list" aria-label="Recovery drafts">
          {filtered.map(members => <button key={members[0].key} type="button" disabled={busy} aria-pressed={selected?.key === members[0].key} onClick={() => { void leave(() => {
            if (writing.current) return
            setNotice(null); setError(null)
            if (members[0].pendingOperationId || members[0].workflow || (members[0].entityType === 'page_version' && members[0].operationId && members[0].baseRevision === null)) {
              request.current++; setSelected(members[0]); setSelectedMembers(members[0].pendingOperationId ? members : []); setCurrent(null); setFields([]); setLoading(false)
            } else void inspect(members[0])
          }) }}>
            <strong>{members[0].title}</strong><span>{vaultNames[members[0].vaultId] ?? 'Vault name unavailable'} · {label(members[0].entityType)}</span><time dateTime={members[0].savedAt}>{new Date(members[0].savedAt).toLocaleString()}</time><small>{recoveryStatus(members)}</small>
          </button>)}
          {!filtered.length && (listState === 'ready' ? <p>{drafts.length ? 'No matching drafts.' : 'No recovery drafts.'}</p>
            : <p>{listState === 'checking' ? 'Checking recovery drafts…' : 'Recovery drafts are unavailable.'}</p>)}
        </div>
        <section className="recovery-review" aria-label="Draft comparison" aria-busy={loading} onClickCapture={event => {
          if (event.target instanceof Element) {
            const trigger = event.target.closest('button')
            if (trigger instanceof HTMLElement) discardReturnFocus.current = trigger
          }
        }}>
          {!selected ? <p>Select a draft to review.</p> : <>
            <div className="recovery-heading"><h2>{selectedMembers.length ? 'Review change set' : selected.title}</h2>{selected.workflow !== 'graph_checkpoint' && selected.workflow !== 'graph_view_save' && selected.workflow !== 'page_template_insert' && selected.workflow !== 'calendar_recurrence_edit' && selected.workflow !== 'smart_memo_operation' && selected.workflow !== 'capture_archive' && selected.workflow !== 'capture_tag' && selected.workflow !== 'vault_tag' && <button type="button" disabled={busy} aria-label="Export draft" onClick={() => void exportDraft(selected)}><Download size={18} /></button>}</div>
            {selected.workflow === 'time_block_form' ? <ResumeTimeBlockForm key={selected.key + ':' + selected.generation}
              draft={selected} onBusyChange={changeBusy} onBeforeLeave={setBeforeLeave} onSaved={saved}
              onClose={() => { changeBusy(false); setSelected(null); void onSaved().catch(() => setError('The schedule was kept. Reopen Recovery drafts to refresh the list.')) }} />
            : selected.workflow === 'calendar_recurrence_edit' ? <CalendarRecurrenceRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onSaved={saved} onBusyChange={changeBusy} onDiscard={() => setDiscard([selected])} />
            : (selected.workflow === 'graph_checkpoint' || selected.workflow === 'graph_view_save' || selected.workflow === 'page_template_insert' || selected.workflow === 'capture_archive' || selected.workflow === 'capture_tag' || selected.workflow === 'vault_tag') ? <ProtectedOperationRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onSaved={saved} onBusyChange={changeBusy} onDiscard={() => setDiscard([selected])} />
            : selected.workflow === 'time_block_review' ? <TimeBlockRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={() => setDiscard([selected])} />
            : selected.workflow === 'smart_memo_operation' ? <SmartMemoRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onBusyChange={changeBusy} onSaved={saved} />
            : selected.workflow === 'synix_connected_turn' ? <SynixConnectedRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onBusyChange={changeBusy} onSaved={saved} />
            : selected.workflow === 'synix_quest_decision' ? <SynixQuestDecisionRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onBusyChange={changeBusy} onSaved={saved} />
            : selected.workflow === 'synix_schedule_decision' ? <SynixScheduleDecisionRecovery key={selected.key + ':' + selected.generation}
              draft={selected} onBusyChange={changeBusy} onSaved={saved} />
            : selected.workflow === 'synix_connected_form' ? <div className="synix-recovery-review"><p>Reopen this protected question to review its current sources before sending.</p>
              {onConnectedFormRecovered && <button type="button" disabled={busy} onClick={() => {
                changeBusy(true); setError(null)
                void onConnectedFormRecovered(selected).catch(failure => {
                  if (mounted.current) setError(failure instanceof Error ? failure.message : 'The protected question could not be opened.')
                }).finally(() => { if (mounted.current) changeBusy(false) })
              }}>Resume protected question</button>}
              <button type="button" disabled={busy} onClick={() => setDiscard([selected])}>Discard unsent question</button></div>
            : selected.workflow === 'habit_session_form' || selected.workflow === 'habit_session_operation' ? <HabitSessionWorkbench key={selected.key + ':' + selected.generation} habitId={selected.entityId} vaultId={selected.vaultId} draft={selected} embedded discardPending={Boolean(discard)} onBusyChange={changeBusy} onBeforeLeave={setBeforeLeave} onSaved={saved} onDiscard={draft => setDiscard([draft])} onClose={() => setSelected(null)} /> : selected.workflow === 'focus_effort' ? <FocusEffortRecovery key={selected.key + ':' + selected.generation} draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} /> : selected.workflow === 'focus_session' ? <FocusRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} discardPending={Boolean(discard)} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} /> : selected.workflow === 'quest_undo' ? <QuestUndoReview key={selected.key} questId={selected.entityId} vaultId={selected.vaultId} title={selected.title} draft={selected} embedded discardPending={Boolean(discard)} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} onClose={() => setSelected(null)} /> : selected.workflow === 'quest_collection_restore_form' || selected.workflow === 'quest_collection_restore_operation' ? <QuestCollectionRestoreReview key={selected.key} vaultId={selected.vaultId} collectionId={selected.entityId} previous={selected} embedded discardPending={Boolean(discard)} onBusyChange={changeBusy} onBeforeLeave={setBeforeLeave} onSaved={saved} onDiscard={draft => setDiscard([draft])} onClose={() => { setSelected(null); void onSaved().catch(() => setError('Restore choices were kept, but Recovery could not refresh. Close and reopen the dialog.')) }} /> : selected.workflow === 'databank_schema_form' ? <DatabankSchemaRecoveryReview key={selected.key}
              draft={selected} onBeforeLeave={setBeforeLeave} onDiscard={() => setDiscard([selected])}
              onSubmitted={async draft => {
                const sequence = ++request.current
                const guard = browserSessionGuard()
                setSelected(draft); setCurrent(null); setFields([]); changeBusy(true); setError(null)
                try {
                  const result = await submitDatabankChange(draft)
                  if (!owns(sequence, guard)) return
                  if (result.cleanupWarning) setNotice(result.cleanupWarning)
                  else await saved()
                } catch (failure) {
                  if (owns(sequence, guard)) setError(failure instanceof Error ? failure.message : 'Check the original schema save before editing again.')
                } finally { if (owns(sequence, guard)) changeBusy(false) }
              }} />
              : selected.workflow === 'databank_operation' ? <DatabankRecoveryReview key={selected.key}
              draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={() => setDiscard([selected])} />
              : selected.workflow === 'page_restore' ? <PageRestoreReviewPanel key={selected.key} pageId={selected.entityId} vaultId={selected.vaultId}
              versionId={String(selected.payload.source_version_id ?? '')} draft={selected} onBusyChange={changeBusy} onDraftChange={setSelected}
              onSaved={saved} onDiscard={draft => setDiscard([draft])} /> : <>
            {selected.entityType === 'page_version' && selected.operationId && selected.baseRevision === null && !selected.workflow && !selected.pendingOperationId ? <PageVersionRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={() => setDiscard([selected])} /> : selected.workflow === 'page_version_form' ? <PageVersionFormRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onDiscard={() => setDiscard([selected])} onResume={onVersionTitleRecovered} /> : selected.workflow === 'synix_prompt' ? <SynixPromptRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onDiscard={() => setDiscard([selected])} onResume={onSynixPromptRecovered} /> : selected.workflow === 'quest_link_form' ? <QuestLinkFormRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} onTrash={id => onTrash(id, 'quests')} onSubmitted={inspect} /> : <>
            {selected.workflow === 'page_quest_form' || selected.workflow === 'page_quest_operation' ? <PageQuestRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onBeforeLeave={setBeforeLeave} onDraftChange={setSelected} onSaved={saved} onDiscard={draft => setDiscard([draft])} onClose={() => { setSelected(null); void onSaved().catch(() => setError('The preview was kept, but the draft list could not refresh. Close and reopen Recovery drafts.')) }} /> : selected.workflow === 'habit_form' ? <HabitFormRecoveryReview key={selected.key} draft={selected} onBeforeLeave={setBeforeLeave} onDraftChange={setSelected} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} onSubmitted={inspect} /> : selected.workflow === 'quest_step_form' ? <QuestStepFormRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} onTrash={id => onTrash(id, 'quests')} onSubmitted={inspect} /> : selected.workflow === 'collection_form' ? <CollectionFormRecoveryReview key={selected.key} draft={selected} onDraftChange={setSelected} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} onTrash={id => onTrash(id, 'quests')} onSubmitted={inspect} /> : selected.workflow === 'quest_capture' ? <QuestCaptureRecoveryReview key={selected.key} draft={selected} onDraftChange={setSelected} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} onTrash={id => onTrash(id, 'quests')} /> : selected.workflow === 'quest_completion' ? <QuestCompletionRecoveryReview key={selected.key} draft={selected} onDraftChange={setSelected} onBusyChange={changeBusy} onSaved={saved} onDiscard={() => setDiscard([selected])} onTrash={id => onTrash(id, 'quests')} /> : selected.workflow === 'capture_form' ? <CaptureFormRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onSaved={saved} onDiscard={() => setDiscard([selected])} onTrash={onTrash} /> : selected.workflow === 'synix_review' ? <SynixDecisionRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onSaved={saved} onDiscard={() => setDiscard([selected])} /> : selected.workflow === 'synix_agent' ? <SynixRecoveryReview key={`${selected.key}:${selected.generation}`} draft={selected} onBusyChange={changeBusy} onRecovered={onSynixRecovered} onDiscard={() => setDiscard([selected])} /> : selected.workflow === 'calendar_series_restore' ? <CalendarSeriesRestoreReview key={selected.key} eventId={selected.entityId} vaultId={selected.vaultId} onBusyChange={changeBusy} onSaved={saved} onDiscard={draft => setDiscard([draft])} /> : selectedMembers.length ? <AtomicRecoveryReview key={selected.key} drafts={selectedMembers} busy={busy} onBusyChange={changeBusy} onSaved={saved} onDiscard={setDiscard} onTrash={onTrash} /> : <>
            {selected.baseline === undefined && <p className="recovery-warning">The original version was not recorded. Choose explicitly between differing fields.</p>}
            {loading ? <p role="status">Loading the saved version...</p> : !current ? <button type="button" onClick={() => void inspect(selected)}>Retry comparison</button> : current.state !== 'available' ? <div>
              <p>{current.state === 'deleted' ? selected.restore && selected.entityType === 'capture_item'
                ? 'This Capture restore is awaiting acknowledgment. Retry the original approved request, or return to Trash. Previous reminders remain off.'
                : 'This item is in Trash. Restore it before recovering edits.' : 'The item is not currently available. Export this draft to preserve your changes.'}</p>
              {current.state === 'deleted' && <button type="button" onClick={() => onTrash(selected.vaultId, ['quest', 'quest_collection'].includes(selected.entityType) ? 'quests' : undefined)}>Open Trash</button>}
              {current.state === 'missing' && selected.baseRevision === null && selected.operationId && <button type="button" disabled={busy} onClick={() => void save(true)}>Retry original creation</button>}
            </div> : <>
              <RecoveryComparison fields={fields} busy={busy} identity={selected.key} onChoice={(key, choice) => setFields(items => items.map(item => item.key === key ? { ...item, choice } : item))} />
            </>}
            <div className="research-dialog-actions recovery-actions"><button type="button" disabled={busy} onClick={() => setDiscard([selected])}>Discard draft</button>{canRetryOriginal && <button type="button" disabled={busy} onClick={() => void save(true)}>Retry original save</button>}{current?.state === 'available' && <button type="button" className="research-primary" disabled={busy || loading || unresolved || !actionable} onClick={() => void save()}>{busy ? 'Saving...' : 'Save reviewed changes'}</button>}</div>
            </>}
            </>}
            </>}
          </>}
        </section>
      </div>
      {discard && <ConfirmDialog workspace returnFocus={discardReturnFocus.current} title={discard[0].pendingOperationId ? 'Discard recovery change set?' : 'Discard recovery draft?'} body={discard[0].workflow === 'vault_tag' ? 'Remove the original tag change from this browser? Refresh Vault tags to check its saved outcome.' : discard[0].workflow === 'capture_tag' ? 'Remove the protected tag request from this browser? Refresh Capture to check its saved tags.' : discard[0].workflow === 'capture_archive' ? 'Remove the local Archive request? A request already sent can still be saved. Refresh Capture to verify its current state.' : discard[0].workflow === 'page_template_insert' ? 'Discard the original template request from this browser? Any acknowledged blocks stay in the Page.' : discard[0].workflow === 'graph_view_save' ? 'Discard the original Graph view save from this browser? Any acknowledged view stays saved in its Vault.' : discard[0].workflow === 'habit_session_form' || discard[0].workflow === 'habit_session_operation' ? 'Remove this local Habit input or original request? This does not cancel or undo a session, schedule or reversal already saved. Export it first to preserve its retry information.' : discard[0].workflow === 'focus_effort' ? 'Remove the local copy of this verified effort request? The acknowledged effort remains in saved Focus history.' : discard[0].workflow === 'focus_session' ? 'Remove this local completed Focus record? This does not cancel or undo a session already saved. Export its original request before discarding it.' : discard[0].workflow === 'page_quest_form' ? 'Remove this unsubmitted private Quest preview from this browser? No Quest has been created. Export it first to preserve your fields.' : discard[0].workflow === 'page_quest_operation' ? 'Remove the original private Quest save record from this browser? This does not cancel or undo a request already sent. Export its original request before discarding.' : discard[0].workflow === 'databank_schema_form' ? 'Remove this unsubmitted Collection schema from this browser? Saved properties and records will not change. Export the draft first to preserve it.' : discard[0].workflow === 'page_version_form' ? `Remove the unfinished version title "${discard[0].title}" from this browser? Saved Pages and versions will not change. Export it first to preserve your text.` : discard[0].workflow === 'synix_prompt' ? `Remove the unsent question "${discard[0].title}" from this browser? No AI request will be sent. Export it first to preserve your text.` : discard[0].workflow === 'quest_link_form' ? `Remove the unsubmitted link selection "${discard[0].title}" from this browser? Saved tasks and links will not change. Export it first to preserve your selection.` : discard[0].workflow === 'habit_form' ? `Remove the unsubmitted Habit form "${discard[0].title}" from this browser? Saved Habits will not change. Export it first to preserve your input.` : discard[0].workflow === 'quest_step_form' ? `Remove the unsubmitted step form "${discard[0].title}" from this browser? Saved tasks and steps will not change. Export it first to preserve your text.` : discard[0].workflow === 'collection_form' ? `Remove the unsubmitted collection form "${discard[0].title}" from this browser? Saved collections will not change. Export it first to preserve your name.` : discard[0].workflow === 'capture_form' ? `Remove the unsubmitted form "${discard[0].title}" from this browser? This does not change any saved capture. Export it first to preserve your work.` : discard[0].workflow ? `Remove the local ${discard[0].workflow === 'quest_capture' ? 'task capture' : discard[0].workflow === 'quest_completion' ? 'completion record' : discard[0].workflow === 'synix_review' ? 'AI decision' : discard[0].workflow === 'synix_agent' ? 'AI request' : 'restore record'} for "${discard[0].title}"? This does not cancel or undo a request already sent to the server. Export it first to preserve its retry information.` : discard[0].entityType === 'page_version' && discard[0].operationId && discard[0].baseRevision === null ? `Remove the local snapshot request for "${discard[0].title}"? This does not cancel or undo a save already received by the server. Export it first to preserve the original snapshot and retry information.` : discard[0].pendingOperationId ? `All ${discard.length} unsaved items in this change set will be removed from this browser. Saved items will not change.` : `Unsaved changes to "${discard[0].title}" will be removed from this browser. The saved item will not change.`} confirmLabel={discard[0].pendingOperationId ? 'Discard change set' : 'Discard draft'} isBusy={busy} onCancel={() => setDiscard(null)} onConfirm={() => {
        if (writing.current) return
        const sequence = request.current
        const guard = browserSessionGuard()
        changeBusy(true)
        void removeDraftBatch(discard).then(removed => {
          if (!owns(sequence, guard)) return
          if (!removed) throw new Error('A newer draft exists. Reopen it before discarding.')
          setDiscard(null); setSelected(null); setSelectedMembers([]); setCurrent(null); setNotice(discard[0].pendingOperationId ? 'Change set discarded.' : 'Draft discarded.'); searchInput.current?.focus()
        }).catch(failure => { if (owns(sequence, guard)) { setDiscard(null); setError(String(failure)) } }).finally(() => { if (owns(sequence, guard)) changeBusy(false) })
      }} />}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
