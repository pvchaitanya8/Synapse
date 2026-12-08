import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useBlocker } from 'react-router-dom'
import { NavigationWork } from '../platform/navigationWork'
import { searchVisitKey } from '../platform/searchHistoryEntry'
import { NavigationWorkContext } from '../platform/navigationContext'
import ConfirmDialog from './ConfirmDialog'

export default function NavigationGuard({ children }: { children: ReactNode }) {
  const [work] = useState(() => new NavigationWork())
  const entries = useSyncExternalStore(work.subscribe, work.snapshot, work.snapshot)
  const refreshDecision = useSyncExternalStore(work.subscribe, work.refreshSnapshot, work.refreshSnapshot)
  const blocker = useBlocker(({ currentLocation, nextLocation, historyAction }) => {
    if (!entries.length) return false
    const changesLinkedBlock = currentLocation.key !== nextLocation.key
      && /^\/workspace\/[^/]+\/calendar\/?$/.test(currentLocation.pathname)
      && (new URLSearchParams(currentLocation.search).has('block') || new URLSearchParams(nextLocation.search).has('block'))
    const revisitsSearchEntry = historyAction === 'POP' && currentLocation.key !== nextLocation.key
      && (searchVisitKey(currentLocation.state) !== null || searchVisitKey(nextLocation.state) !== null)
    if (currentLocation.pathname === nextLocation.pathname && !changesLinkedBlock && !revisitsSearchEntry) return false
    work.block()
    return true
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  const currentBlocker = useRef(blocker)
  currentBlocker.current = blocker
  useEffect(() => { alive.current = true; return () => { alive.current = false; work.cancelRefresh() } }, [work])
  useEffect(() => { setError(null) }, [refreshDecision?.id])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (work.snapshot().length) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [work])
  const stay = () => {
    if (busy) return
    setError(null)
    if (blocker.state === 'blocked') blocker.reset()
    work.cancelRefresh(); work.resume()
  }
  const keep = async () => {
    if (busy || (!refreshDecision && blocker.state !== 'blocked')) return
    const refreshId = refreshDecision?.id
    setBusy(true); setError(null)
    try {
      await work.keep()
      if (alive.current) {
        if (refreshId) {
          if (work.refreshSnapshot()?.id !== refreshId) return
          // Back/Forward attempted during the refresh decision must not become a second approval.
          const latestBlocker = currentBlocker.current
          if (latestBlocker.state === 'blocked') latestBlocker.reset()
          work.resume(); work.finishRefresh(refreshId, true)
        } else {
          const latestBlocker = currentBlocker.current
          if (latestBlocker.state !== 'blocked') return
          work.resume(); latestBlocker.proceed()
        }
      }
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : 'Could not keep your changes. Stay on this page and try again.')
    } finally { if (alive.current) setBusy(false) }
  }
  return <NavigationWorkContext.Provider value={work}>
    {children}
    {(refreshDecision || blocker.state === 'blocked') && <ConfirmDialog workspace returnFocus={work.focusBeforePause} title="Keep your changes?"
      body={refreshDecision?.kind === 'refresh' ? 'Keep a browser draft before loading the saved version.'
        : refreshDecision?.kind === 'lock' ? 'Keep the pending changes on this browser before locking. You can review the draft when you unlock.'
          : 'Keep a browser draft before leaving. You can review and save it when you return.'}
      confirmLabel={refreshDecision?.kind === 'refresh' ? 'Keep draft and refresh'
        : refreshDecision?.kind === 'lock' ? 'Keep draft and lock' : 'Keep draft and leave'} cancelLabel="Stay on page" isBusy={busy} error={error}
      onCancel={stay} onConfirm={() => void keep()} />}
  </NavigationWorkContext.Provider>
}
