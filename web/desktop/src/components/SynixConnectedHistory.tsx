import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { currentSynixEvidenceVersion, readConnectedHistory, readConnectedHistoryAnswer, watchSynixEvidenceChanges,
  type ConnectedAnswer, type ConnectedHistoryPage } from '../platform/synixConnected'
import { useSettingsStore } from '../store/settingsStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import SynixVerifiedEvidence from './SynixVerifiedEvidence'
import { Button } from './ui/Button'

export default function SynixConnectedHistory({ vaultId, generation }: { vaultId: string; generation: number }) {
  const [page, setPage] = useState<ConnectedHistoryPage | null>(null)
  const [answer, setAnswer] = useState<ConnectedAnswer | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const operation = useRef<AbortController | null>(null)
  useEffect(() => {
    const stopWatching = watchSynixEvidenceChanges(() => {
      operation.current?.abort()
      operation.current = null
      setAnswer(null)
      setPage(null)
      setWaiting(false)
    })
    return () => { stopWatching(); operation.current?.abort() }
  }, [])

  const run = async <T,>(read: (signal: AbortSignal) => Promise<T>, publish: (value: T) => void) => {
    const version = currentSynixEvidenceVersion()
    if (operation.current || version === null) return
    const guard = browserSessionGuard(), active = new AbortController()
    operation.current = active
    const current = () => {
      guard(); active.signal.throwIfAborted()
      const mode = useSettingsStore.getState().browserMode
      return currentSynixEvidenceVersion() === version
        && mode?.generation === generation && !mode.minimal && useWorkspaceStore.getState().activeVaultId === vaultId
    }
    setWaiting(true); setError('')
    try {
      const value = await read(active.signal)
      if (current()) publish(value)
    } catch {
      try { if (current()) setError('This research history is unavailable under current source access.') }
      catch { /* The page retired with its workspace. */ }
    } finally {
      if (operation.current === active) operation.current = null
      if (!active.signal.aborted) setWaiting(false)
    }
  }

  const readPage = (after: string | null) => {
    setAnswer(null)
    void run(signal => readConnectedHistory(vaultId, after, signal), setPage)
  }
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
  return <section className="synix-scope-question" aria-label="Verified research history" aria-busy={waiting}>
    <h3>Research history</h3>
    <Button size="sm" variant="ghost" disabled={waiting} onClick={() => readPage(null)}>Read research history</Button>
    {error && <p className="synix-errors" role="alert">{error}</p>}
    {page && <>
      {page.items.length ? <ul className="synix-scope-list" aria-label="Available research answers">
        {page.items.map(item => <li key={item.operation_id}>
          <time dateTime={item.created_at}>{format.format(new Date(item.created_at))}</time>
          <Button size="sm" variant="ghost" disabled={waiting} onClick={() => {
            setAnswer(null)
            void run(signal => readConnectedHistoryAnswer(vaultId, item.operation_id, signal), setAnswer)
          }}>Open research answer</Button>
        </li>)}
      </ul> : <p>No verified answers on this history page.</p>}
      {page.next_after && <Button size="sm" variant="ghost" disabled={waiting} onClick={() => readPage(page.next_after)}>
        Older answers
      </Button>}
    </>}
    {answer && <SynixVerifiedEvidence key={answer.operation_id} vaultId={vaultId} value={answer} historyGeneration={generation}
      onUnavailable={() => { setAnswer(null); setPage(null); setError('Current access to this answer could not be verified.') }} />}
  </section>
}
