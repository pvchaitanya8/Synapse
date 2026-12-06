import { useEffect, useRef, useState } from 'react'
import { browserSessionGuard } from '../platform/browserSession'
import { compareGraphHistory, readGraphCheckpoints,
  type ConnectedGraph, type GraphCheckpoint, type GraphHistory, type GraphHistoryPresence } from '../platform/connectedGraph'
import { clearGraphCheckpoint, keepGraphCheckpoint, reconcileGraphCheckpoint } from '../platform/graphCheckpointRecovery'
import { useWorkspaceStore } from '../store/workspaceStore'
import { Button } from './ui/Button'
import Select from './ui/Select'

const presenceLabels: Record<GraphHistoryPresence, string> = {
  both: 'Recorded in both checkpoints', earlier: 'Recorded in the earlier checkpoint', later: 'Recorded in the later checkpoint',
}

export default function GraphHistoryPanel({ vaultId, projection }: { vaultId: string; projection: ConnectedGraph }) {
  const [checkpoints, setCheckpoints] = useState<GraphCheckpoint[] | null>(null)
  const [earlier, setEarlier] = useState('')
  const [later, setLater] = useState('')
  const [comparison, setComparison] = useState<{ projection: ConnectedGraph; value: GraphHistory } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const currentGraph = useRef(projection)
  currentGraph.current = projection

  useEffect(() => {
    const mask = () => {
      request.current?.abort()
      request.current = null
      setBusy(false); setComparison(null)
    }
    const visibility = () => { if (document.visibilityState !== 'visible') mask() }
    document.addEventListener('visibilitychange', visibility)
    const timer = window.setInterval(() => setComparison(null), 60_000)
    return () => {
      request.current?.abort()
      document.removeEventListener('visibilitychange', visibility)
      window.clearInterval(timer)
    }
  }, [])

  const run = async (action: (signal: AbortSignal, current: () => boolean) => Promise<void>, failure: string) => {
    if (request.current || document.visibilityState !== 'visible') return
    const active = new AbortController(), guard = browserSessionGuard()
    request.current = active
    const current = () => {
      guard()
      return !active.signal.aborted && document.visibilityState === 'visible'
        && useWorkspaceStore.getState().activeVaultId === vaultId
    }
    setBusy(true); setError('')
    try { await action(active.signal, current) }
    catch {
      try {
        if (current()) setError(failure)
      } catch { /* The browser retired. */ }
    } finally {
      if (request.current === active) { request.current = null; setBusy(false) }
    }
  }

  const read = () => void run(async (signal, current) => {
    const values = await readGraphCheckpoints(vaultId, signal)
    if (!current()) return
    setCheckpoints(values)
  }, 'Could not check the saved Graph checkpoints.')

  const capture = () => void run(async (signal, current) => {
    const original = await keepGraphCheckpoint(vaultId)
    if (!current()) return
    await reconcileGraphCheckpoint(original, signal, false)
    if (!current()) return
    await clearGraphCheckpoint(original).catch(() => false)
    const values = await readGraphCheckpoints(vaultId, signal)
    if (current()) setCheckpoints(values)
  }, 'Could not verify the checkpoint. Check the original in Recovery.')

  const compare = () => {
    setComparison(null)
    void run(async (signal, current) => {
      const observed = projection
      const comparison = await compareGraphHistory(vaultId, earlier, later, signal)
      if (!current() || currentGraph.current !== observed || comparison.earlier.id !== earlier || comparison.later.id !== later) return
      // A comparison may have been waiting in flight while an endpoint retired.
      const value = await compareGraphHistory(vaultId, earlier, later, signal)
      if (current() && currentGraph.current === observed && value.earlier.id === earlier && value.later.id === later) {
        setComparison({ projection: observed, value })
      }
    }, 'The selected checkpoints could not be compared.')
  }

  const current = comparison?.projection === projection ? comparison.value : null
  const dateLabel = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', fractionalSecondDigits: 3 })
  const options = (checkpoints ?? []).map(item => ({ value: item.id, label: dateLabel.format(new Date(item.captured_at)) }))
  const ids = (checkpoints ?? []).map(checkpoint => checkpoint.id)
  const names = new Map(current?.nodes.map(node => [node.kind + ':' + node.id, node.title]))
  return <section aria-label="Graph checkpoint comparison" className="graph-history-panel" aria-busy={busy}>
    <h2>Graph history</h2>
    <p>Compare saved checkpoints using the names and links you can open today. Choose from the latest 24 checkpoints. Each records a bounded view of visible relationships at the time.</p>
    <div className="graph-history-actions">
      <Button size="sm" variant="ghost" disabled={busy} onClick={read}>Read saved checkpoints</Button>
      <Button size="sm" disabled={busy} onClick={capture}>Save current checkpoint</Button>
    </div>
    {error && <p role="alert" className="research-error">{error}</p>}
    {checkpoints && checkpoints.length < 2 && <p>Save two checkpoints to compare their visible relationships.</p>}
    {checkpoints && checkpoints.length >= 2 && <div className="graph-history-actions">
      <Select ariaLabel="Earlier checkpoint" value={earlier} options={options} disabled={busy} placeholder="Earlier checkpoint"
        onValueChange={value => { setEarlier(value); setComparison(null) }} />
      <Select ariaLabel="Later checkpoint" value={later} options={options} disabled={busy} placeholder="Later checkpoint"
        onValueChange={value => { setLater(value); setComparison(null) }} />
      <Button size="sm" disabled={busy || !ids.includes(earlier) || !ids.includes(later) || ids.indexOf(earlier) <= ids.indexOf(later)}
        onClick={compare}>Compare checkpoints</Button>
    </div>}
    {current && <div aria-label="Authorized comparison" role="region">
      {current.partial && <p role="status">Some relationships are outside the retained comparison.</p>}
      {current.nodes.length ? <ul aria-label="Compared entities">
        {current.nodes.map(node => <li key={node.kind + ':' + node.id}>{node.title} · {presenceLabels[node.presence]}</li>)}
      </ul> : <p>No current entities have retained evidence in these checkpoints.</p>}
      {current.links.length ? <ul aria-label="Compared relationships">
        {current.links.map(link => <li key={link.origin + ':' + link.id}>
          {names.get(link.source.kind + ':' + link.source.id)} → {names.get(link.target.kind + ':' + link.target.id)}
          {' · '}{presenceLabels[link.presence]}
        </li>)}
      </ul> : <p>No current relationships have retained evidence in these checkpoints.</p>}
    </div>}
  </section>
}
