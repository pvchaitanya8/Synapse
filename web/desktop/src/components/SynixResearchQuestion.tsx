import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from './ui/Button'
import Textarea from './ui/Textarea'
import Select from './ui/Select'
import { SynixQuestAnswerReview } from './SynixQuestProposalReview'
import { SynixScheduleAnswerReview } from './SynixScheduleProposalReview'
import SynixVerifiedEvidence from './SynixVerifiedEvidence'
import { browserSessionGuard, type BrowserDraftLease } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { checkConnectedQuestion, clearAcknowledgedSynixQuestion, connectedFormCheckpoint, currentSynixEvidenceVersion,
  originalConnectedQuestion, readConnectedForm, readConnectedSources, sendConnectedQuestion, stageConnectedQuestion,
  watchSynixEvidenceChanges, type ConnectedAnswer, type ConnectedForm, type ConnectedOperationState, type ConnectedQuestion, type EligibleSynixSources,
  type SynixCalendarPreview, type SynixMode, type SynixScope } from '../platform/synixConnected'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import { useWorkspaceStore } from '../store/workspaceStore'

type Intent = NonNullable<ConnectedQuestion['intent']>

export default function SynixResearchQuestion({ vaultId, scope, mode, calendar, refreshUsage, providerAvailable, previous }: {
  vaultId: string; scope: SynixScope; mode: SynixMode | null; calendar: SynixCalendarPreview | null
  refreshUsage: (signal: AbortSignal) => Promise<void>
  providerAvailable: boolean; previous: RecoveryDraft | null
}) {
  const pages = useWorkspaceStore(state => state.pages)
  const [sourceResult, setSourceResult] = useState<{ key: string; version: string; pages: typeof pages; data: EligibleSynixSources | null } | null>(null)
  const [filter, setFilter] = useState('')
  const [restored] = useState(() => previous ? readConnectedForm(previous) : null)
  const [prompt, setPrompt] = useState(restored?.prompt ?? '')
  const [preferredIntent, setIntent] = useState<Intent | null>(restored?.intent ?? null)
  const [selected, setSelected] = useState<string[]>(restored?.source_ids ?? [])
  const [composing, setComposing] = useState(false)
  const [request, setRequest] = useState<RecoveryDraft | null>(null)
  const [settledOriginal, setSettledOriginal] = useState<string | null>(null)
  const [retryAllowed, setRetryAllowed] = useState(false)
  const [work, setWork] = useState<'dispatch' | 'check' | null>(null)
  const working = work !== null
  const [error, setError] = useState('')
  const [answer, setAnswer] = useState<{ authority: string; value: ConnectedAnswer; question: ConnectedQuestion } | null>(null)
  const [status, setStatus] = useState('')
  const [observed, setObserved] = useState<{ authority: string; operation: ConnectedOperationState } | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const owner = useRef<AbortController | null>(null)
  const cancelRequest = useRef<AbortController | null>(null)
  const clearSearch = useRef<HTMLInputElement>(null)
  const promptField = useRef<HTMLTextAreaElement>(null)
  const checkOriginal = useRef<HTMLButtonElement>(null)
  const restoreCheckFocus = useRef(false)
  const researchEligible = scope.grants.some(grant => grant.enabled && (grant.category === 'page' || grant.category === 'collection_record'))
  const calendarEligible = scope.grants.some(grant => grant.enabled && grant.category === 'calendar')
  const intent = preferredIntent ?? (!researchEligible && calendarEligible ? 'schedule_preview' : 'research')
  const scheduling = intent === 'schedule_preview'
  const form = useMemo<ConnectedForm>(() => scheduling ? {
    prompt, source_ids: [], intent, calendar_window: calendar?.window ?? restored?.calendar_window,
    calendar_revision: calendar?.snapshot_revision ?? restored?.calendar_revision,
  } : { prompt, source_ids: selected, intent }, [calendar, intent, prompt, restored, scheduling, selected])
  const clearComposer = useCallback(() => { setPrompt(''); setSelected([]) }, [])
  const checkpointFor = useCallback((lease: BrowserDraftLease, vault: string, editor: string) =>
    connectedFormCheckpoint(lease, vault, editor, previous?.editorId === editor ? previous : null), [previous])
  const checkpoint = useUnsubmittedFormCheckpoint({
    vaultId, entityId: 'connected-question', values: form, dirty: Boolean(prompt.trim()), composing, frozen: working,
    label: 'Unsent Synix question', prefix: 'synix-connected', onLeave: clearComposer, create: checkpointFor, previous,
  })
  useEffect(() => () => { owner.current?.abort(); cancelRequest.current?.abort() }, [])
  const modeGeneration = mode?.generation
  const available = mode?.minimal === false && Boolean(scope.consent?.enabled && (researchEligible || calendarEligible))
  useEffect(() => { if (previous && available) promptField.current?.focus() }, [available, previous])
  const authority = JSON.stringify([modeGeneration, scope.consent?.revision, scope.grants])
  const visibleTurn = available && answer?.authority === authority ? answer : null
  const visibleAnswer = visibleTurn?.value
  const admittedOperation = observed?.operation.operation_id === request?.entityId && observed?.operation.status === 'pending'
  const pendingOperation = available && admittedOperation && observed?.authority === authority ? observed.operation : null
  const originalSettled = request !== null && request.entityId === settledOriginal
  useEffect(() => {
    if (!originalSettled || working || cancelling || !restoreCheckFocus.current) return
    restoreCheckFocus.current = false
    if (document.activeElement === document.body) checkOriginal.current?.focus()
  }, [cancelling, originalSettled, working])
  const progressStatus = !request ? 'Preparing the protected question…'
    : pendingOperation?.provider_progress === 'generating' ? 'Receiving the simulated provider stream…'
      : pendingOperation?.provider_progress === 'accepted' ? 'The simulated provider accepted the question…'
        : pendingOperation ? 'The original question is recorded and pending…' : 'Waiting for dispatch confirmation…'
  const selectionLimit = intent === 'quest_preview' ? 1 : 8
  const sourceKey = JSON.stringify([vaultId, authority, filter, selected])
  const currentSources = available && !scheduling && sourceResult?.key === sourceKey && sourceResult.pages === pages ? sourceResult : null
  const catalogue = currentSources?.data
  const matches = Array.from(new Map([...catalogue?.selected ?? [], ...catalogue?.matches ?? []]
    .map(source => [source.id, source])).values())
  const lostSelection = Boolean(catalogue && catalogue.selected.length !== selected.length)
  const canSend = available && providerAvailable && scope.consent && scope.consent.requests_used < scope.consent.request_limit
    && !checkpoint.paused && !working && !composing && !request && prompt.trim()
    && (scheduling ? calendarEligible && Boolean(calendar) : researchEligible && selected.length > 0
      && selected.length <= selectionLimit && Boolean(catalogue && !lostSelection))

  useEffect(() => {
    if (!available || scheduling || modeGeneration === undefined) return
    const guard = browserSessionGuard()
    let controller: AbortController | null = null
    let timer: number | undefined
    const read = () => {
      window.clearTimeout(timer)
      controller?.abort()
      setSourceResult(null)
      if (document.visibilityState !== 'visible') return
      const version = currentSynixEvidenceVersion()
      if (version === null) {
        timer = window.setTimeout(read, 250)
        return
      }
      const active = new AbortController()
      controller = active
      const publish = (data: EligibleSynixSources | null) => {
        try {
          guard()
          if (!active.signal.aborted && useWorkspaceStore.getState().activeVaultId === vaultId
            && currentSynixEvidenceVersion() === version && document.visibilityState === 'visible') {
            setSourceResult({ key: sourceKey, version, pages, data })
          }
        } catch { /* The original workspace retired. */ }
      }
      void readConnectedSources(vaultId, modeGeneration, filter, selected, active.signal).then(publish, () => publish(null))
    }
    const stopWatching = watchSynixEvidenceChanges(read)
    timer = window.setTimeout(read, filter ? 160 : 0)
    document.addEventListener('visibilitychange', read)
    return () => { stopWatching(); window.clearTimeout(timer); controller?.abort(); document.removeEventListener('visibilitychange', read) }
  }, [available, filter, modeGeneration, pages, scheduling, selected, sourceKey, vaultId])

  useEffect(() => {
    if (!request || work !== 'dispatch' || !available || cancelling) return
    const controller = new AbortController()
    let timer: number
    let confirmedDispatch = false
    const poll = async () => {
      try {
        if (document.visibilityState === 'visible') {
          const operation = await checkConnectedQuestion(request, false, controller.signal)
          if (controller.signal.aborted || useWorkspaceStore.getState().activeVaultId !== vaultId) return
          setObserved({ authority, operation })
          if (operation.status === 'pending' && !confirmedDispatch) {
            confirmedDispatch = true
            void refreshUsage(controller.signal).catch(() => undefined)
          }
          if (operation.status !== 'pending' && operation.status !== 'unrecorded') {
            setSettledOriginal(operation.operation_id)
            return
          }
        }
      } catch {
        if (controller.signal.aborted) return
      }
      timer = window.setTimeout(() => void poll(), 850)
    }
    timer = window.setTimeout(() => void poll(), 250)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [authority, available, cancelling, refreshUsage, request, vaultId, work])

  const run = async (action: (signal: AbortSignal, current: () => boolean) => Promise<void>, mayUseQuota = false) => {
    if (owner.current) return
    const controller = new AbortController(), guard = browserSessionGuard()
    owner.current = controller
    const current = () => {
      guard()
      return !controller.signal.aborted && useWorkspaceStore.getState().activeVaultId === vaultId
    }
    setWork(mayUseQuota ? 'dispatch' : 'check'); setError(''); setStatus(''); setObserved(null)
    try { await action(controller.signal, current) }
    catch {
      try {
        if (current() && !cancelRequest.current) setError('The question outcome is unverified. Check the protected original before sending again.')
      } catch { /* A retired browser cannot reveal a result. */ }
    } finally {
      if (mayUseQuota && !controller.signal.aborted) await refreshUsage(controller.signal).catch(() => undefined)
      if (owner.current === controller) owner.current = null
      if (!controller.signal.aborted) setWork(null)
    }
  }

  const acknowledge = async (original: RecoveryDraft, value: ConnectedAnswer, current: () => boolean) => {
    if (!current() || cancelRequest.current) return
    const question = originalConnectedQuestion(original)
    setAnswer({ authority, value, question })
    setStatus('Answer received from the simulation.')
    if (value.proposals?.length || value.schedule_proposals?.length) {
      setRequest(null)
      return
    }
    try {
      if (await clearAcknowledgedSynixQuestion(original) && current()) setRequest(null)
    } catch { /* Acknowledged answer remains visible. Recovery retains the original if cleanup failed. */ }
  }

  const send = () => {
    if (!canSend || modeGeneration === undefined || (!scheduling && currentSynixEvidenceVersion() !== currentSources?.version)) return
    void run(async (signal, current) => {
      let saved = false
      try {
        const values = await checkpoint.beforeSubmit()
        const source = checkpoint.retainedDraft()
        if (!values || !source || !current()) throw new Error('The original form could not be verified.')
        const original = await stageConnectedQuestion(vaultId, {
          ...values, operation_id: crypto.randomUUID(), mode_generation: modeGeneration,
        }, source)
        saved = true
        if (!current()) return
        checkpoint.transferred(source)
        clearComposer()
        setAnswer(null)
        setRequest(original)
        setRetryAllowed(false)
        const result = await sendConnectedQuestion(original, signal)
        await acknowledge(original, result, current)
      } finally {
        if (!saved && current()) checkpoint.resume()
      }
    }, true)
  }

  const check = () => {
    if (!request) return
    void run(async (signal, current) => {
      const original = request
      const state = await checkConnectedQuestion(original, false, signal)
      if (!current()) return
      setRetryAllowed(state.status === 'unrecorded')
      if (state.status === 'complete') {
        const result = await sendConnectedQuestion(original, signal, true)
        await acknowledge(original, result, current)
      } else if (state.status === 'unrecorded') {
        setStatus('No dispatch is recorded. You can retry the exact protected question.')
      } else if (state.status !== 'pending') {
        setStatus(state.status === 'cancelled' ? 'The original question was cancelled. It remains in Recovery.' : 'The original question failed. It remains in Recovery.')
        setRequest(null)
      } else setStatus('The original question is still pending.')
    })
  }

  const retry = () => {
    if (!request || !retryAllowed || !available || !providerAvailable) return
    const original = request
    setRetryAllowed(false)
    void run(async (signal, current) => {
      const result = await sendConnectedQuestion(original, signal)
      await acknowledge(original, result, current)
    }, true)
  }

  const cancel = async (keepFocus: boolean) => {
    if (!request || originalSettled || cancelRequest.current || (working && !admittedOperation)) return
    const controller = new AbortController(), guard = browserSessionGuard()
    cancelRequest.current = controller
    setCancelling(true)
    setRetryAllowed(false)
    try {
      const result = await checkConnectedQuestion(request, true, controller.signal)
      guard()
      if (controller.signal.aborted) return
      if (result.status !== 'pending' && result.status !== 'unrecorded') {
        restoreCheckFocus.current = keepFocus
        setSettledOriginal(result.operation_id)
      }
      if (result.status === 'cancelled') {
        owner.current?.abort()
        owner.current = null
        setWork(null)
        setError('')
        setStatus(pendingOperation?.provider_progress
          ? 'The original question was cancelled. The simulated provider already received its input.'
          : 'The original question was cancelled. The simulated provider may already have received its input.')
        await refreshUsage(controller.signal).catch(() => undefined)
      } else setStatus('The operation had already settled. Check its protected receipt.')
    } catch {
      try { guard(); if (!controller.signal.aborted) setError('Cancellation could not be verified. Check the original question.') }
      catch { /* Retired session. */ }
    } finally {
      if (cancelRequest.current === controller) {
        cancelRequest.current = null
        if (!controller.signal.aborted) setCancelling(false)
      }
    }
  }

  return <section className="synix-scope-question" aria-label="Ask from authorized sources">
    <h3>Ask from selected sources</h3>
    {available && !providerAvailable && <p>The OpenAI simulation is unavailable in this workspace.</p>}
    {mode?.minimal !== false ? <p>AI is paused in this browser session.</p> : !available ? <p>Grant a source category and approve the simulation first.</p> :
      <form noValidate onSubmit={event => { event.preventDefault(); send() }}>
        <Select<Intent> ariaLabel="Synix request" value={intent} disabled={working || Boolean(request)}
          options={[
            ...(researchEligible ? [{ value: 'research' as const, label: 'Research question' }, { value: 'quest_preview' as const, label: 'Suggest Quests' }] : []),
            ...(calendarEligible ? [{ value: 'schedule_preview' as const, label: 'Suggest Time Blocks' }] : []),
          ]}
          onValueChange={value => { setIntent(value); if (value === 'quest_preview') setSelected(current => current.slice(0, 1)) }} />
        {scheduling ? <p>{calendar ? 'The simulation will use the eligible events above. Review each proposed time block before saving.'
          : 'Preview eligible Calendar events for the day you want to plan.'}</p> : <>
        <label>Find a Page or Collection record<input ref={clearSearch} type="search" value={filter} maxLength={128} onChange={event => setFilter(event.target.value)} /></label>
        {filter && <Button size="sm" variant="ghost" onClick={() => { setFilter(''); clearSearch.current?.focus() }}>Clear source search</Button>}
        <fieldset disabled={working || Boolean(request)}>
          <legend>{selected.length} of {selectionLimit} selected</legend>
          {matches.map(source => <label key={source.id}>
            <input type="checkbox" checked={selected.includes(source.id)} aria-label={source.title}
              disabled={selected.length === selectionLimit && !selected.includes(source.id)}
              onChange={event => setSelected(current => event.target.checked ? [...current, source.id] : current.filter(id => id !== source.id))} />
            {source.title}<small>{source.kind === 'page' ? 'Page' : 'Collection record'}</small>
          </label>)}
          {!currentSources && <p role="status">Checking current source access…</p>}
          {currentSources && !catalogue && <p>Source access could not be verified. Refresh the workspace to try again.</p>}
          {catalogue && !matches.length && <p>No current matching sources.</p>}
          {catalogue?.partial && <p>Showing up to 24 matches. Refine the search for more.</p>}
          {lostSelection && <Button size="sm" variant="ghost" onClick={() =>
            setSelected(catalogue?.selected.map(source => source.id) ?? [])}>Remove unavailable selections</Button>}
        </fieldset>
        </>}
        <label>{scheduling ? 'Scheduling question' : 'Research question'}<Textarea ref={promptField} value={prompt} rows={3} maxLength={4000} autoGrow
          disabled={working || Boolean(request)} onChange={event => setPrompt(event.target.value)}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} /></label>
        <Button type="submit" disabled={!canSend} aria-busy={working}>Ask Synix · Simulation</Button>
      </form>}
    {request && <div className="synix-scope-question-actions">
      <Button ref={checkOriginal} size="sm" variant="ghost" disabled={working || cancelling} onClick={check}>Check original question</Button>
      {retryAllowed && available && providerAvailable && <Button size="sm" variant="ghost" disabled={working} onClick={retry}>Retry exact question</Button>}
      {!originalSettled && <Button size="sm" variant="ghost" disabled={cancelling || (working && !admittedOperation)}
        onClick={event => void cancel(event.currentTarget === document.activeElement)}>Cancel original question</Button>}
    </div>}
    {error && <p className="synix-errors" role="alert">{error}</p>}
    <p role="status">{cancelling ? 'Confirming cancellation…'
      : status || (work === 'check' ? 'Checking the original question…' : work === 'dispatch' ? progressStatus : '')}</p>
    {visibleAnswer && visibleTurn && <SynixVerifiedEvidence key={visibleAnswer.operation_id} vaultId={vaultId}
      value={visibleAnswer} original={visibleTurn.question} onUnavailable={() => {
        setAnswer(null); setStatus('Current access to the cited revision could not be verified.')
      }}>
      {answer => <>
        {visibleTurn.question.intent === 'quest_preview' && answer.proposals && answer.expires_at &&
          <SynixQuestAnswerReview vaultId={vaultId} question={visibleTurn.question} proposals={answer.proposals} expiresAt={answer.expires_at} />}
        {visibleTurn.question.intent === 'schedule_preview' &&
          <SynixScheduleAnswerReview vaultId={vaultId} original={visibleTurn.question} answer={answer} />}
      </>}
    </SynixVerifiedEvidence>}
  </section>
}
