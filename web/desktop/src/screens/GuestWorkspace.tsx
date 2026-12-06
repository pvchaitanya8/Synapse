import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { LockKeyhole, ShieldCheck } from 'lucide-react'
import SapphireDashboard from '../components/SapphireDashboard'
import SapphireLock from '../components/ui/SapphireLock'
import { useSapphireMotion } from '../components/ui/useSapphireMotion'
import { Button } from '../components/ui/Button'
import { SynapseMarkIcon } from '../components/icons'
import { GuestRequestError, guestRequest, type GuestCapture, type GuestCaptureSummary, type GuestState } from '../platform/guestSession'
import {
  canStoreGuestProtection, clearGuestTabReview, currentGuestReview, forgetGuestTab, guestLockPending, persistGuestReview, readGuestPendingWork,
  releaseGuestReview, rememberGuestTab, retirementPending, setGuestLockPending, setRetirementPending,
  type GuestPendingReview, type PendingState,
} from '../platform/guestPendingWork'
import './guestWorkspace.css'

type View = GuestState | 'checking' | 'invitation' | 'unavailable'
type CaptureDraft = { title: string; body: string; operationId?: string }
const emptyDraft: CaptureDraft = { title: '', body: '' }
type ReviewExchange = {
  id: string
  scope: string
  replies: Map<string, PendingState>
  timeout: number
}

function pendingState(draft: CaptureDraft): PendingState {
  if (draft.operationId) return 'uncertain'
  return draft.title || draft.body ? 'draft' : 'clear'
}

export default function GuestWorkspace() {
  const [view, setView] = useState<View>('checking')
  const [error, setError] = useState('')
  const [authorityRenewedAt, setAuthorityRenewedAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<CaptureDraft>(emptyDraft)
  const [confirmExit, setConfirmExit] = useState<GuestPendingReview | 'locked' | 'checking' | null>(null)
  const ownReview = useRef<ReviewExchange | undefined>(undefined)
  const remoteReview = useRef<string | undefined>(undefined)
  const reportedDraft = useRef<PendingState>('clear')
  const [reviewBlocked, setReviewBlocked] = useState(false)
  const [lockPending, setLockPending] = useState(false)
  const volatileLock = useRef<string | undefined>(undefined)
  const [retirePending, setRetirePending] = useState(false)
  const [tab] = useState(() => crypto.randomUUID())
  const lastScope = useRef<string | undefined>(undefined)
  const authority = useRef<GuestState | undefined>(undefined)
  const version = useRef(0)
  const checking = useRef<number | undefined>(undefined)
  const operations = useRef(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const activityAt = useRef(0)

  const update = useCallback((state: GuestState) => {
    if (lastScope.current !== state.workspace_scope) {
      setDraft(emptyDraft)
      lastScope.current = state.workspace_scope
    }
    authority.current = state
    setAuthorityRenewedAt(Date.now())
    const retirement = retirementPending(state.workspace_scope)
    if (state.phase === 'locked') {
      setGuestLockPending(state.workspace_scope, false)
      volatileLock.current = undefined
    }
    const pendingLock = guestLockPending(state.workspace_scope) || volatileLock.current === state.workspace_scope
    setLockPending(pendingLock)
    setRetirePending(retirement)
    const unsafeStorage = state.phase === 'ready' && !canStoreGuestProtection(state.workspace_scope)
    if (unsafeStorage) {
      setError('Browser storage is unavailable. Synapse cannot keep the demo workspace protected.')
    }
    setView(retirement || pendingLock || unsafeStorage ? 'unavailable' : state)
    const activeReview = currentGuestReview(state.workspace_scope)
    setReviewBlocked(Boolean(activeReview && activeReview !== ownReview.current?.id))
  }, [])

  const fail = useCallback((failure: unknown) => {
    const status = failure instanceof GuestRequestError ? failure.status : 0
    if (status === 401 || status === 404 || status === 423 || status === 0 || status >= 500) {
      authority.current = undefined
      version.current++
      if (status === 401 && lastScope.current) {
        clearGuestTabReview(lastScope.current)
        lastScope.current = undefined
        setDraft(emptyDraft)
        setConfirmExit(null)
        setReviewBlocked(false)
        setRetirePending(false)
        setLockPending(false)
        volatileLock.current = undefined
      }
      setView(status === 401 ? 'invitation' : 'unavailable')
    }
    setError(failure instanceof GuestRequestError ? failure.message : 'Workspace access could not be verified.')
  }, [])

  const check = useCallback(async (conceal: boolean) => {
    if (operations.current) return
    if (conceal) {
      authority.current = undefined
      setView('checking')
    }
    if (checking.current !== undefined && checking.current === version.current) return
    const request = ++version.current
    checking.current = request
    try {
      const state = await guestRequest<GuestState>('session')
      if (request === version.current) update(state)
    } catch (failure) {
      if (request === version.current) fail(failure)
    } finally {
      if (checking.current === request) checking.current = undefined
    }
  }, [fail, update])

  useEffect(() => {
    void check(true)
    const bus = typeof BroadcastChannel === 'function' ? new BroadcastChannel('synapse-demo-privacy') : null
    channel.current = bus
    if (bus) bus.onmessage = event => {
      const message = event.data as { kind?: unknown; id?: unknown; scope?: unknown; tab?: unknown; state?: unknown }
      if (typeof message?.id === 'string' && typeof message.scope === 'string' && message.scope === lastScope.current) {
        if (message.kind === 'review') {
          remoteReview.current = message.id
          setReviewBlocked(true)
          bus.postMessage({ kind: 'review-result', id: message.id, scope: message.scope, tab, state: reportedDraft.current })
        } else if (message.kind === 'review-result' && ownReview.current?.id === message.id
          && typeof message.tab === 'string' && (message.state === 'clear' || message.state === 'draft' || message.state === 'uncertain')) {
          ownReview.current.replies.set(message.tab, message.state)
        } else if (message.kind === 'cancel-review' && remoteReview.current === message.id) {
          remoteReview.current = undefined
          setReviewBlocked(false)
        }
        return
      }
      if (event.data === 'lock-start' || event.data === 'lock' || event.data === 'unlock' || event.data === 'privacy' || event.data === 'retire') {
        version.current++
        setView('checking')
        void check(true)
      }
    }
    const conceal = () => { version.current++; authority.current = undefined; setView('checking') }
    const resume = () => {
      if (document.visibilityState === 'visible') void check(true)
      else conceal()
    }
    const offline = () => fail(new Error('Offline'))
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void check(false)
    }, 3000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pagehide', conceal)
    window.addEventListener('pageshow', resume)
    window.addEventListener('offline', offline)
    window.addEventListener('online', resume)
    return () => {
      version.current++
      if (ownReview.current) window.clearTimeout(ownReview.current.timeout)
      bus?.close()
      channel.current = null
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pagehide', conceal)
      window.removeEventListener('pageshow', resume)
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', resume)
    }
  }, [check, fail, tab])

  const workspaceScope = typeof view === 'object' ? view.workspace_scope : lastScope.current
  useEffect(() => {
    if (!workspaceScope) return
    reportedDraft.current = pendingState(draft)
    const report = () => rememberGuestTab(workspaceScope, tab, reportedDraft.current)
    report()
    const heartbeat = window.setInterval(report, 4000)
    const close = () => {
      if (!draft.operationId && !draft.title && !draft.body) forgetGuestTab(workspaceScope, tab)
    }
    window.addEventListener('pagehide', close)
    return () => { window.clearInterval(heartbeat); window.removeEventListener('pagehide', close) }
  }, [draft, tab, workspaceScope])

  function reviewExit() {
    const current = authority.current
    if (current?.phase === 'locked') { setConfirmExit('locked'); return }
    if (current?.phase !== 'ready' || reviewBlocked) return
    const previous = ownReview.current
    if (previous) window.clearTimeout(previous.timeout)
    setConfirmExit('checking')
    const id = previous?.id ?? crypto.randomUUID()
    const scope = current.workspace_scope
    const replies = new Map([[tab, pendingState(draft)]])
    const timeout = window.setTimeout(() => {
      if (authority.current?.workspace_scope !== scope || ownReview.current?.id !== id) return
      setConfirmExit(readGuestPendingWork(scope, replies))
    }, channel.current ? 400 : 0)
    ownReview.current = { id, scope, replies, timeout }
    persistGuestReview(scope, id)
    channel.current?.postMessage({ kind: 'review', id, scope })
  }

  function cancelExit() {
    setConfirmExit(null)
    if (ownReview.current) {
      const { id, scope, timeout } = ownReview.current
      window.clearTimeout(timeout)
      releaseGuestReview(scope, id)
      channel.current?.postMessage({ kind: 'cancel-review', id, scope })
      ownReview.current = undefined
    }
  }

  function confirmRetirement() {
    if (confirmExit === 'locked') { void act('retire', {}, true); return }
    if (!confirmExit || confirmExit === 'checking' || !ownReview.current) return
    const { id, scope, replies } = ownReview.current
    const latest = readGuestPendingWork(scope, replies)
    if (latest.pending !== confirmExit.pending || latest.unknown !== confirmExit.unknown
      || latest.storageUnavailable !== confirmExit.storageUnavailable
      || (currentGuestReview(scope) !== id && !latest.storageUnavailable)) {
      reviewExit()
      return
    }
    void act('retire', {}, true)
  }

  const deadline = typeof view === 'object' ? Math.min(
    Date.parse(view.expires_at), view.lock_at ? Date.parse(view.lock_at) : Infinity, authorityRenewedAt + 8000,
  ) : undefined
  useEffect(() => {
    if (!deadline) return
    const timer = window.setTimeout(() => {
      authority.current = undefined
      setView('checking')
      void check(true)
    }, Math.max(0, deadline - Date.now()))
    return () => window.clearTimeout(timer)
  }, [check, deadline])

  async function act(path: string, payload: object, conceal = false) {
    if (operations.current) return
    operations.current = true
    const request = ++version.current
    const current = authority.current
    if (path === 'lock' && current) {
      volatileLock.current = current.workspace_scope
      setGuestLockPending(current.workspace_scope, true)
      setLockPending(true)
      channel.current?.postMessage('lock-start')
    }
    if (path === 'retire' && current) {
      setRetirementPending(current.workspace_scope, true)
      setRetirePending(true)
    }
    if (conceal) setView('checking')
    setBusy(true)
    setError('')
    try {
      const next = await guestRequest<GuestState | undefined>(path, current, payload)
      if (request !== version.current) return
      if (next) update(next)
      else {
        authority.current = undefined
        setView('invitation')
        setDraft(emptyDraft)
        if (lastScope.current) clearGuestTabReview(lastScope.current)
        lastScope.current = undefined
        setConfirmExit(null)
        setReviewBlocked(false)
        setRetirePending(false)
        setLockPending(false)
        volatileLock.current = undefined
      }
      if (path === 'lock' || path === 'unlock' || path === 'retire' || path === 'privacy') channel.current?.postMessage(path)
    } catch (failure) {
      if (request === version.current) {
        if (path === 'retire') {
          setView('unavailable')
          setError('Session retirement could not be confirmed. The workspace remains hidden.')
        } else if (path === 'lock') {
          setView('unavailable')
          setError('App Lock has not been confirmed. The workspace remains hidden.')
        } else fail(failure)
      }
    } finally {
      operations.current = false
      setBusy(false)
      if (request !== version.current && document.visibilityState === 'visible') void check(true)
    }
  }

  async function retryLock() {
    try {
      const state = await guestRequest<GuestState>('session')
      update(state)
      if (state.phase === 'ready') await act('lock', {}, true)
    } catch (failure) {
      fail(failure)
    }
  }

  async function registerActivity() {
    const current = authority.current
    if (current?.phase !== 'ready' || operations.current || Date.now() - activityAt.current < 30000) return
    activityAt.current = Date.now()
    const request = version.current
    try {
      const next = await guestRequest<GuestState>('activity', current, {})
      if (version.current === request) update(next)
    } catch (failure) {
      if (version.current === request) fail(failure)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, path: string) {
    event.preventDefault()
    const form = event.currentTarget
    const inputs = new FormData(form)
    const values = Object.fromEntries(inputs)
    form.reset()
    if (path === 'profile' && !values.avatar) delete values.avatar
    void act(path, values)
  }

  const sapphireStage = view === 'checking' || (typeof view === 'object' && (view.phase === 'ready' || view.phase === 'locked'))
  return <main className={sapphireStage ? 'guest-shell sapphire guest-sapphire' : 'guest-shell'} onPointerDown={() => void registerActivity()} onKeyDown={() => void registerActivity()}>
    <header className="guest-header">
      <span><SynapseMarkIcon size={23} /> Synapse</span>
      <span>Demo workspace</span>
      {typeof view === 'object' && view.phase === 'ready' && view.pin_enabled &&
        <Button onClick={() => void act('lock', {}, true)}><LockKeyhole size={16} /> Lock</Button>}
    </header>
    {error && <p className="guest-error" role="alert">{error}</p>}
    {view === 'checking' && <section className="guest-status-stage" role="status"><SynapseMarkIcon size={28} aria-hidden />Checking demo access…</section>}
    {view === 'unavailable' && <section className="guest-access">
      <h1>Workspace unavailable</h1>
      {retirePending
        ? <Button disabled={busy} onClick={() => void act('retire', {}, true)}>Retry ending session</Button>
        : lockPending
          ? <Button disabled={busy} onClick={() => void retryLock()}>Retry lock</Button>
          : <Button onClick={() => void check(true)}>Verify access</Button>}
    </section>}
    {view === 'invitation' && <section className="guest-access">
      <ShieldCheck aria-hidden="true" />
      <h1>Enter Synapse</h1>
      <p>Use an invitation for this temporary demo workspace. Only enter synthetic information.</p>
      <form onSubmit={event => submit(event, 'redeem')}>
        <label>Invitation code<input name="invitation" type="password" required autoComplete="off" maxLength={43} /></label>
        <Button type="submit" disabled={busy}>Continue</Button>
      </form>
    </section>}
    {typeof view === 'object' && view.phase === 'profile' && <section className="guest-access">
      <h1>Create your demo profile</h1>
      <p>Use an alias. The session can last up to six hours and ends after one hour idle. After retirement, cleanup starts within 72 hours. If you forget an enrolled PIN you can end the session, but you cannot recover the workspace.</p>
      <form onSubmit={event => submit(event, 'profile')}>
        <label>Display name<input name="display_name" maxLength={80} required autoComplete="off" /></label>
        <label>Avatar <select name="avatar"><option value="">None</option><option value="orbit">Orbit</option><option value="prism">Prism</option><option value="signal">Signal</option></select></label>
        <Button type="submit" disabled={busy}>Continue</Button>
      </form>
    </section>}
    {typeof view === 'object' && view.phase === 'privacy' && <section className="guest-access">
      <h1>Set a session PIN</h1>
      <p>The PIN hides this demo workspace while your session is active. It does not encrypt your Vault or sign you in.</p>
      <form onSubmit={event => submit(event, 'privacy')}>
        <PinField />
        <div className="guest-actions">
          <Button type="submit" disabled={busy}>Set a session PIN</Button>
          <Button type="button" disabled={busy} onClick={() => void act('privacy', { pin: null })}>Skip</Button>
        </div>
      </form>
    </section>}
    {typeof view === 'object' && view.phase === 'locked' && <SapphireLock title="Demo workspace locked" verifying={busy}>
      <form onSubmit={event => submit(event, 'unlock')}>
        <PinField />
        <Button type="submit" disabled={busy}>Unlock</Button>
      </form>
    </SapphireLock>}
    {reviewBlocked && <p className="guest-error" role="status">Another tab is reviewing pending work before ending this session.</p>}
    {typeof view === 'object' && view.phase === 'ready' &&
      <Dashboard key={view.workspace_scope + ':' + view.lock_epoch} guest={view} current={() =>
        authority.current?.workspace_scope === view.workspace_scope && authority.current.lock_epoch === view.lock_epoch
        && authority.current.phase === 'ready' && canStoreGuestProtection(view.workspace_scope)}
        revalidate={async () => {
          try {
            const latest = await guestRequest<GuestState>('session')
            if (latest.workspace_scope !== view.workspace_scope || latest.lock_epoch !== view.lock_epoch || latest.phase !== 'ready') {
              void check(true)
              return false
            }
            return authority.current?.workspace_scope === view.workspace_scope && authority.current.lock_epoch === view.lock_epoch
          } catch (failure) {
            fail(failure)
            return false
          }
        }}
        draft={draft} setDraft={setDraft} editingBlocked={Boolean(confirmExit) || reviewBlocked || Boolean(currentGuestReview(view.workspace_scope))} />}
    {typeof view === 'object' && (view.phase === 'ready' || view.phase === 'locked') &&
      <footer className="guest-footer">
        {confirmExit ? <>
          <span>Access to this workspace will end. Unsaved work may be lost.</span>
          {confirmExit === 'checking' && <span role="status">Checking open guest tabs…</span>}
          {confirmExit !== 'locked' && confirmExit !== 'checking' && <>
            <span>{confirmExit.pending} tab(s) reported an unsaved draft or an unconfirmed save.</span>
            {(confirmExit.unknown > 0 || confirmExit.storageUnavailable || !channel.current) &&
              <span>Some tabs could not be verified and may have pending work.</span>}
            <Button onClick={reviewExit}>Refresh review</Button>
          </>}
          <Button onClick={confirmRetirement} disabled={busy || confirmExit === 'checking'}>Confirm end session</Button>
          <Button onClick={cancelExit}>Cancel</Button>
        </> : <Button onClick={reviewExit} disabled={reviewBlocked}>End session</Button>}
      </footer>}
  </main>
}

function PinField() {
  return <label>Session PIN<input name="pin" inputMode="numeric" autoComplete="off" type="password"
    pattern="[0-9]{6,12}" minLength={6} maxLength={12} required /></label>
}

function Dashboard({ guest, current, revalidate, draft, setDraft, editingBlocked }: {
  guest: GuestState; current: () => boolean; revalidate: () => Promise<boolean>; draft: CaptureDraft;
  setDraft: (draft: CaptureDraft) => void; editingBlocked: boolean
}) {
  const [captures, setCaptures] = useState<GuestCaptureSummary[]>([])
  const [captureStatus, setCaptureStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const acknowledgedCaptures = useRef(new Map<string, GuestCaptureSummary>())
  const [selection, setSelection] = useState<GuestCapture>()
  const [editing, setEditing] = useState(() => Boolean(draft.title || draft.body || draft.operationId))
  const detail = useRef<HTMLElement>(null)
  useSapphireMotion(detail, 'panel', editing)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const initialLoad = useRef(0)
  const openRequest = useRef(0)
  const session = useRef(guest)
  const fence = useRef(current)
  const verify = useRef(revalidate)

  useEffect(() => {
    const load = ++initialLoad.current
    void guestRequest<GuestCaptureSummary[]>('captures').then(async items => {
      if (!await verify.current()) return
      if (initialLoad.current === load && fence.current()) {
        const acknowledged = acknowledgedCaptures.current
        if (acknowledged.size) {
          setCaptures([...Array.from(acknowledged.values()).reverse(), ...items.filter(item => !acknowledged.has(item.id))])
          acknowledged.clear()
        } else {
          setCaptures(items)
        }
        setCaptureStatus('ready')
      }
    }).catch(() => {
      if (initialLoad.current === load && fence.current()) {
        setCaptureStatus('error')
        setError('Could not load captures.')
      }
    })
    return () => { initialLoad.current++ }
  }, [])

  async function openCapture(item: GuestCaptureSummary) {
    const request = ++openRequest.current
    const generation = initialLoad.current
    setEditing(false)
    setNotice('')
    setError('')
    try {
      const selected = await guestRequest<GuestCapture>('captures/' + encodeURIComponent(item.id))
      if (!await revalidate()) return
      if (request === openRequest.current && generation === initialLoad.current && fence.current()) setSelection(selected)
    } catch {
      if (request === openRequest.current && generation === initialLoad.current && fence.current()) setError('Could not reopen this capture.')
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || editingBlocked || currentGuestReview(guest.workspace_scope)) return
    const title = draft.title.trim()
    if (!title) return
    const operation = { operation_id: draft.operationId ?? crypto.randomUUID(), title, body: draft.body }
    setDraft({ title, body: draft.body, operationId: operation.operation_id })
    setSaving(true)
    setError('')
    setNotice('')
    const generation = initialLoad.current
    try {
      const saved = await guestRequest<GuestCapture>('captures', session.current, operation)
      if (!await revalidate()) return
      if (generation !== initialLoad.current || !fence.current()) return
      setDraft(emptyDraft)
      const summary = { id: saved.id, title: saved.title }
      if (captureStatus === 'loading') acknowledgedCaptures.current.set(summary.id, summary)
      setCaptures(items => [summary, ...items.filter(item => item.id !== summary.id)])
      setSelection(saved)
      setEditing(false)
      setNotice('Capture saved.')
    } catch {
      if (generation === initialLoad.current && fence.current()) setError('Save could not be confirmed. Retry to check the original operation.')
    } finally {
      if (generation === initialLoad.current && fence.current()) setSaving(false)
    }
  }

  return <div className="guest-dashboard">
    <SapphireDashboard name={guest.display_name ?? 'Demo workspace'} avatar={guest.avatar} captureLabel="Quick Capture" captureDisabled={editingBlocked}
      onCapture={() => {
        openRequest.current++
        setEditing(true)
        setNotice('')
        editorHeading.current?.focus()
      }}
      readings={{ captures: captureStatus === 'ready' ? { value: captures.length, detail: 'Saved captures' }
        : captureStatus === 'loading' ? 'loading' : undefined }} />
    <div className="guest-capture-workbench">
      <aside className="guest-capture-panel" aria-label="Recent captures">
        <h2>Recent captures</h2>
        {captures.length ? <ul>{captures.map(item => <li key={item.id}>
          <button type="button" aria-pressed={selection?.id === item.id} onClick={() => void openCapture(item)}>{item.title}</button>
        </li>)}</ul> : <p>{captureStatus === 'ready' ? 'No captures to display.' : captureStatus === 'loading' ? 'Loading captures…' : 'Capture list unavailable.'}</p>}
      </aside>
      <section ref={detail} className="guest-detail" aria-label="Capture details">
        <h2 tabIndex={-1} ref={editorHeading}>Capture details</h2>
        {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
        {editing ? <form onSubmit={event => void save(event)}>
          <h2>New capture</h2>
          <label>Title<input name="title" required maxLength={160} value={draft.title} disabled={editingBlocked || Boolean(draft.operationId)} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
          <label>Note<textarea name="body" maxLength={12000} rows={5} value={draft.body} disabled={editingBlocked || Boolean(draft.operationId)} onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>
          <Button type="submit" disabled={saving || editingBlocked}>{saving ? 'Saving…' : draft.operationId ? 'Retry original save' : 'Save capture'}</Button>
        </form> : selection ? <><h2>{selection.title}</h2><p className="guest-note">{selection.body}</p></>
          : <p>Select a capture to reopen it.</p>}
      </section>
    </div>
  </div>
}
