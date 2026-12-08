import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { resolveCanvasDestination, useCanvasReferences } from '../canvas/useCanvasReferences'
import { useWorkspaceStore } from '../store/workspaceStore'

export default function CanvasBacklinksPanel({ vaultId, pageId }: { vaultId: string; pageId: string }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [openFailed, setOpenFailed] = useState(false)
  const request = useRef<AbortController | null>(null)
  const workspaceCanvases = useWorkspaceStore(state => state.canvases)
  const localCanvasRevisions = useMemo(() => new Map(workspaceCanvases
    .filter(canvas => canvas.vault_id === vaultId && !canvas.is_deleted)
    .map(canvas => [canvas.id, canvas.hlc_timestamp])), [vaultId, workspaceCanvases])
  const revision = useMemo(() => JSON.stringify([...localCanvasRevisions.entries()].sort()), [localCanvasRevisions])
  const path = `/api/v1/vaults/${encodeURIComponent(vaultId)}/pages/${encodeURIComponent(pageId)}/canvas-backlinks`
  const { data, loading, refresh } = useCanvasReferences(open ? path : null, revision)
  useEffect(() => () => request.current?.abort(), [path])

  const toggle = () => {
    request.current?.abort()
    setOpenFailed(false)
    refresh()
    setOpen(!open)
  }
  const openCanvas = (canvasId: string, nodeId: string) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setOpenFailed(false)
    void resolveCanvasDestination(vaultId, canvasId, nodeId, pageId, 'canvas', controller.signal)
      .then(destination => { if (!controller.signal.aborted) navigate(destination) })
      .catch(() => {
        if (controller.signal.aborted) return
        refresh()
        setOpenFailed(true)
      })
  }
  // Several nodes on one Canvas can point to the same Page.
  const canvases = [...new Map(data?.items.filter(item => localCanvasRevisions.has(item.canvas_id))
    .map(item => [item.canvas_id, item])).values()]
  return (
    <section className="mt-6 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)]">
      <button type="button" aria-expanded={open} onClick={toggle}
        className="w-full px-4 py-3 text-left text-sm font-semibold text-[var(--text-secondary)]">
        Canvas backlinks
      </button>
      {open && <div className="space-y-2 border-t border-[var(--border-subtle)] p-3 text-sm">
        {loading && <p role="status">Checking Canvas backlinks…</p>}
        {data === null && <p>Canvas backlinks are unavailable. <button type="button" className="underline" onClick={refresh}>Try again</button></p>}
        {openFailed && <p role="alert">The linked Canvas could not be opened.</p>}
        {data?.items.length === 0 && <p>No current Canvas references to this Page.</p>}
        {data && data.items.length > 0 && !canvases.length && <p>Refresh the workspace to load linked Canvases.</p>}
        {canvases.length > 0 && <ul className="space-y-1">
          {canvases.map(canvas => <li key={canvas.canvas_id}>
            <button type="button" className="rounded-[var(--radius-sm)] px-2 py-1 text-left underline"
              onClick={() => openCanvas(canvas.canvas_id, canvas.node_id)}>{canvas.canvas_title}</button>
          </li>)}
        </ul>}
        {data?.partial && <p>Showing Canvases from the first 200 references.</p>}
      </div>}
    </section>
  )
}
