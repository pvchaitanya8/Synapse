import * as Dialog from '@radix-ui/react-dialog'
import { useEffect, useRef, useState } from 'react'
import { browserLockPending, browserSessionGuard } from '../platform/browserSession'
import { readConnectedGraphPath, type ConnectedGraph, type ConnectedGraphNode,
  type ConnectedGraphPath, type GraphNodeIdentity } from '../platform/connectedGraph'
import { useWorkspaceStore } from '../store/workspaceStore'
import { workspaceNavigationGuard } from '../store/workspaceMutation'
import { GRAPH_EDGE_OPTIONS, GRAPH_ENTITY_OPTIONS, edgeLabel, entityLabel, type GraphFilterState } from './KnowledgeGraphFiltersData'
import { Button } from './ui/Button'
import Select from './ui/Select'

const nodeKey = (node: GraphNodeIdentity) => `${node.kind}:${node.id}`

export default function GraphPathPanel({ vaultId, projection, filters, onOpen }: {
  vaultId: string
  projection: ConnectedGraph
  filters: GraphFilterState
  onOpen: (node: ConnectedGraphNode, onFailure: (message: string) => void) => void
}) {
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const [response, setResponse] = useState<{ graph: ConnectedGraph; path: ConnectedGraphPath } | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const request = useRef<AbortController | null>(null)
  const currentGraph = useRef(projection)
  currentGraph.current = projection
  const result = response?.graph === projection ? response.path : null
  const kinds = GRAPH_ENTITY_OPTIONS.map(item => item.value).filter(kind => filters.entityTypes[kind])
  const relations = GRAPH_EDGE_OPTIONS.map(item => item.value).filter(kind => filters.edgeTypes[kind])
  const nodes = new Map(projection.nodes.filter(node => filters.entityTypes[node.kind]).map(node => [nodeKey(node), node]))
  const options = [...nodes].map(([value, node]) => ({ value, label: `${node.title} · ${entityLabel(node.kind)}` }))
    .sort((left, right) => left.label.localeCompare(right.label))

  useEffect(() => {
    const retire = () => {
      if (document.visibilityState === 'visible') return
      request.current?.abort()
      request.current = null
      setPending(false)
      setResponse(null)
      setError('')
    }
    document.addEventListener('visibilitychange', retire)
    return () => {
      request.current?.abort()
      document.removeEventListener('visibilitychange', retire)
    }
  }, [])

  useEffect(() => {
    request.current?.abort()
    request.current = null
    setPending(false)
    setResponse(null)
    setError('')
  }, [projection])

  const find = async () => {
    const start = nodes.get(source), end = nodes.get(target)
    if (!start || !end || source === target || request.current || document.visibilityState !== 'visible') return
    const active = new AbortController(), guard = browserSessionGuard(), navigation = workspaceNavigationGuard()
    request.current = active
    const stillCurrent = () => {
      if (active.signal.aborted || request.current !== active || currentGraph.current !== projection || document.visibilityState !== 'visible' ||
        browserLockPending() || !navigation() ||
        useWorkspaceStore.getState().activeVaultId !== vaultId) return false
      try { guard(); return true } catch { return false }
    }
    setPending(true)
    setResponse(null)
    setError('')
    try {
      const fresh = await readConnectedGraphPath(vaultId, start, end, kinds, relations, active.signal)
      if (stillCurrent()) setResponse({ graph: projection, path: fresh })
    } catch {
      if (stillCurrent()) setError('Could not check the current relationships. Try again.')
    } finally {
      if (request.current === active && !active.signal.aborted) {
        request.current = null
        setPending(false)
      }
    }
  }
  const select = (setter: (value: string) => void) => (value: string) => {
    setter(value)
    setResponse(null)
    setError('')
  }

  return <div className="graph-path-panel">
    {projection.partial && <p>Search is limited to the loaded portion of this graph.</p>}
    <div className="graph-path-controls">
      <Select ariaLabel="Path start" placeholder="Choose a start" value={source}
        onValueChange={select(setSource)} options={options} disabled={pending} layer="dialog" />
      <Select ariaLabel="Path destination" placeholder="Choose a destination" value={target}
        onValueChange={select(setTarget)} options={options} disabled={pending} layer="dialog" />
      <Button size="sm" disabled={pending || !source || !target || source === target || relations.length === 0}
        onClick={() => void find()}>Find path</Button>
    </div>
    {options.length < 2 && <p>Two visible items are required. Adjust the graph filters to check more items.</p>}
    {relations.length === 0 && <p>Enable a relationship type in Graph filters to find a path.</p>}
    {pending && <p role="status">Checking current relationships…</p>}
    {error && <p role="alert" className="research-error">{error}</p>}
    {result && result.nodes.length === 0 && <p role="status">No path available.</p>}
    {result && result.nodes.length > 0 && <div>
      <p role="status">Relationship path found.</p>
      <ol aria-label="Path steps" className="graph-path-steps">
        {result.nodes.map((node, index) => {
          const link = result.links[index - 1]
          return <li key={nodeKey(node)}>
            {link && <span>{link.origin === 'canvas_reference' ? 'Canvas reference' : edgeLabel(link.kind)}
              {' · '}{nodeKey(link.target) === nodeKey(node) ? 'along the link' : 'against the link'}</span>}
            <Button size="sm" variant="ghost" onClick={() => { setError(''); onOpen(node, setError) }}>
              <span>{node.title}</span><span>{entityLabel(node.kind)}</span>
            </Button>
          </li>
        })}
      </ol>
    </div>}
    <Dialog.Close asChild><Button variant="ghost" className="graph-path-close">Close</Button></Dialog.Close>
  </div>
}
