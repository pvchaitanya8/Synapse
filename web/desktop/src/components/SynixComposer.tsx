import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useSynixStore } from '../store/synixStore'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import { readSynixPrompt, SynixPromptCheckpoint, type SynixPrompt } from '../platform/synixPromptRecovery'
import type { BrowserDraftLease } from '../platform/browserSession'
import type { RecoveryDraft } from '../platform/drafts'
import { isDesktop } from '../platform/runtime'
import Textarea from './ui/Textarea'
import { Button } from './ui/Button'
import { ArrowDown, RefreshCw, Send, ShieldCheck, StopCircle } from './ui/icons'
import { addCalendarDays, supportedTimeZones, systemTimeZone, todayDateKey } from '../utils/calendarModel'
import { calendarSelectionFromWindow, calendarWindowFromSelection, type SynixCalendarSelection } from '../utils/synixCalendarWindow'

export type SynixComposerHandle = { keep: () => Promise<void>; suggest: (text: string) => void }
type Props = { vaultId: string; conversationId: string | null; previous: RecoveryDraft | null;
  fieldRef: RefObject<HTMLTextAreaElement | null>; isFollowing: boolean; followLatest: () => void; onDirty: (dirty: boolean) => void }

export default forwardRef<SynixComposerHandle, Props>(function SynixComposer({ vaultId, conversationId, previous, fieldRef, isFollowing, followLatest, onDirty }, ref) {
  const synix = useSynixStore()
  const [input, setInput] = useState(() => previous ? readSynixPrompt(previous).text : '')
  const [calendarEnabled, setCalendarEnabled] = useState(() => Boolean(previous && (readSynixPrompt(previous).calendarWindow || readSynixPrompt(previous).calendarSelection)))
  const [selection, setSelection] = useState<SynixCalendarSelection>(() => {
    const prompt = previous ? readSynixPrompt(previous) : undefined
    const saved = prompt?.calendarWindow
    const timezone = systemTimeZone(), startDay = todayDateKey(timezone)
    return prompt?.calendarSelection ?? (saved ? calendarSelectionFromWindow(saved) : { startDay, endDay: addCalendarDays(startDay, 6), timezone })
  })
  const calendar = useMemo(() => {
    if (!calendarEnabled) return { window: undefined, error: null }
    try { return { window: calendarWindowFromSelection(selection), error: null } }
    catch (failure) { return { window: undefined, error: failure instanceof Error ? failure.message : 'Choose a valid Calendar window.' } }
  }, [calendarEnabled, selection])
  const timezones = useMemo(() => Array.from(new Set(['UTC', selection.timezone, ...supportedTimeZones()])), [selection.timezone])
  const [composing, setComposing] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const composition = useRef(false)
  const sending = useRef(false)
  const mounted = useRef(true)
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { onDirty(Boolean(input.trim())); return () => onDirty(false) }, [input, onDirty])
  useEffect(() => {
    if (!previous || synix.isMessagesLoading || document.querySelector('[role="dialog"][data-state="open"]')) return
    const frame = requestAnimationFrame(() => fieldRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [previous, fieldRef, synix.isMessagesLoading])
  // Keep incomplete date edits as raw selections without making them sendable windows.
  const values = useMemo<SynixPrompt>(() => ({ text: input, conversationId,
    ...(calendarEnabled ? { calendarSelection: selection } : {}),
    ...(calendar.window ? { calendarWindow: calendar.window } : {}) }), [input, conversationId, calendar.window, calendarEnabled, selection])
  const leave = useCallback(() => {
    if (previous && useSynixStore.getState().recoveredPrompt?.generation === previous.generation) useSynixStore.setState({ recoveredPrompt: null })
    setInput(''); setError(null)
  }, [previous])
  const create = useCallback((lease: BrowserDraftLease, id: string, editorId: string) =>
    new SynixPromptCheckpoint(lease, id, editorId, previous?.editorId === editorId ? previous : null), [previous])
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId, entityId: conversationId ?? 'new-conversation',
    values, composing, frozen: preparing, dirty: Boolean(input.trim()), label: 'Unsent Synix question', prefix: 'synix-prompt',
    onLeave: leave, create, previous })
  useImperativeHandle(ref, () => ({ keep: async () => {
    if (preparing || sending.current) throw new Error('Wait until this question is prepared before changing conversations.')
    if (isDesktop() && input.trim()) throw new Error('Your question is unsent. Send or clear it before changing conversations.')
    await checkpoint.close()
  }, suggest: text => {
    // Starter prompts never replace separately composed text.
    if (!input.trim() && !composition.current && !preparing && !checkpoint.paused) { setInput(text); fieldRef.current?.focus() }
  } }))
  const providerReady = synix.modelStatus === 'ready'
  const historyUnavailable = Boolean(synix.messageLoadError) || (!conversationId && synix.conversationListStatus !== 'ready')
  const disabled = composing || preparing || checkpoint.paused || synix.isMessagesLoading || synix.isStreaming || !providerReady || historyUnavailable

  const send = async (prompt = input, retryLast = false) => {
    if (disabled || composition.current || sending.current || !prompt.trim()) return
    if (!retryLast && calendar.error) return
    if (prompt.trim().length > 4000) { setError('Keep your question to 4,000 characters before sending. Your text remains editable.'); return }
    const ownsInput = !retryLast && prompt === input
    sending.current = true; setPreparing(true); setError(null)
    let transferred = false
    try {
      if (ownsInput) await checkpoint.beforeSubmit()
      const source = ownsInput ? checkpoint.retainedDraft() : null
      if (!conversationId) await synix.createConversation()
      await useSynixStore.getState().sendMessage(prompt.trim(), {
        ...(retryLast ? { retryLast: true } : calendar.window ? { calendarWindow: calendar.window } : {}),
        ...(source ? { sourceDraft: source } : {}),
        onStaged: () => {
          transferred = true
          if (mounted.current) {
            if (source) checkpoint.transferred(source)
            else if (ownsInput) checkpoint.reset()
            if (ownsInput) setInput(current => current === prompt ? '' : current)
            setPreparing(false)
          }
          if (previous && useSynixStore.getState().recoveredPrompt?.generation === previous.generation) useSynixStore.setState({ recoveredPrompt: null })
        },
      })
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : 'Could not prepare this request. Your question remains here.')
    } finally {
      sending.current = false
      if (mounted.current) {
        if (ownsInput && !transferred) {
          try { checkpoint.resume() } catch { /* A retired session cannot reopen the composer. */ }
        }
        setPreparing(false)
      }
    }
  }

  return <div className="synix-composer">
    {(error || checkpoint.state.error) && <div className="research-error" role="alert">{error ?? checkpoint.state.error}
      {checkpoint.state.error && <Button size="sm" variant="ghost" onClick={() => void checkpoint.keep().catch(failure => setError(String(failure)))}>Retry keeping question</Button>}
    </div>}
    {synix.lastFailedPrompt && !synix.isStreaming && <button type="button" className="synix-retry-prompt" disabled={disabled || !conversationId} onClick={() => void send(synix.lastFailedPrompt ?? '', true)}><RefreshCw size={13} />Retry last prompt</button>}
    <div className="synix-calendar-controls">
      <label className="synix-calendar-toggle"><input type="checkbox" checked={calendarEnabled} disabled={preparing || checkpoint.paused}
        onChange={event => { setCalendarEnabled(event.target.checked); setError(null) }} />Include Calendar window</label>
      {calendarEnabled && <fieldset disabled={preparing || checkpoint.paused}>
        <legend className="sr-only">Calendar context window</legend>
        <label>From<input type="date" aria-label="Calendar window from" value={selection.startDay} onChange={event => setSelection(current => ({ ...current, startDay: event.target.value }))} /></label>
        <label>Through<input type="date" aria-label="Calendar window through" value={selection.endDay} onChange={event => setSelection(current => ({ ...current, endDay: event.target.value }))} /></label>
        <label>Timezone<select aria-label="Calendar window timezone" value={selection.timezone} onChange={event => setSelection(current => ({ ...current, timezone: event.target.value }))}>
          {timezones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </select></label>
      </fieldset>}
      {calendar.error && <p className="research-error" role="alert">{calendar.error}</p>}
    </div>
    <div>
      <Textarea ref={fieldRef} aria-label="Message Synix" placeholder={providerReady ? 'Ask Synix about this vault...' : 'Provider unavailable'} rows={1} autoGrow value={input}
        disabled={synix.isMessagesLoading || preparing || checkpoint.paused} onChange={event => setInput(event.target.value)}
        onCompositionStart={() => { composition.current = true; setComposing(true) }} onCompositionEnd={() => { composition.current = false; setComposing(false) }}
        onKeyDown={event => {
          if (composition.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (!disabled && input.trim()) void send() }
        }} />
      {synix.isStreaming ? <button type="button" className="synix-send-button" aria-label="Stop response" onClick={synix.cancelResponse}><StopCircle size={17} /></button>
        : <button type="button" className="synix-send-button" aria-label="Send message" disabled={disabled || Boolean(calendar.error) || !input.trim()} onClick={() => void send()}><Send size={17} /></button>}
    </div>
    {!isDesktop() && input.trim() && <p role="status">{composing ? 'Finish composing to keep this question.' : checkpoint.state.status === 'kept' ? 'Question kept on this browser.' : checkpoint.state.status === 'error' ? 'Question not kept. Keep this tab open.' : 'Keeping question...'}</p>}
    <div className="synix-composer-footer">
      <p><ShieldCheck size={12} aria-hidden="true" />Changes require approval. AI-excluded content is not retrieved.</p>
      {!isFollowing && <Button size="sm" variant="ghost" className="synix-follow-latest" onClick={() => { followLatest(); fieldRef.current?.focus({ preventScroll: true }) }}><ArrowDown size={14} aria-hidden="true" />Latest messages</Button>}
    </div>
  </div>
})
