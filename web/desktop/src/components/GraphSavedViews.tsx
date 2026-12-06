import * as Dialog from '@radix-ui/react-dialog'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BrowserRequestError, browserLockPending, browserSessionGuard } from '../platform/browserSession'
import { archiveGraphView, checkGraphView, readGraphViews, type SavedGraphView,
  type SavedGraphViewSettings } from '../platform/connectedGraph'
import { removeDraft } from '../platform/drafts'
import { keepGraphView, reconcileGraphView } from '../platform/graphViewRecovery'
import { workspaceNavigationGuard } from '../store/workspaceMutation'
import { useWorkspaceStore } from '../store/workspaceStore'
import { Button } from './ui/Button'

type Current = () => boolean

export default function GraphSavedViews({ vaultId, settings, onApply }: {
  vaultId: string
  settings: SavedGraphViewSettings
  onApply: (view: SavedGraphView) => void
}) {
  const [views, setViews] = useState<SavedGraphView[] | null>(null)
  const [name, setName] = useState('')
  const [archive, setArchive] = useState<SavedGraphView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const request = useRef<AbortController | null>(null)

  const run = useCallback(async (action: (signal: AbortSignal, current: Current) => Promise<void>, failure: string) => {
    if (request.current || browserLockPending() || document.hidden) return
    const active = new AbortController(), guard = browserSessionGuard(), navigation = workspaceNavigationGuard()
    request.current = active
    const current = () => {
      if (active.signal.aborted || request.current !== active || document.hidden || browserLockPending()
        || !navigation() || useWorkspaceStore.getState().activeVaultId !== vaultId) return false
      try { guard(); return true } catch { return false }
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action(active.signal, current)
    } catch {
      if (current()) setError(failure)
    } finally {
      if (request.current === active && !active.signal.aborted) {
        request.current = null
        setBusy(false)
      }
    }
  }, [vaultId])

  const refresh = useCallback(() => void run(async (signal, current) => {
    const result = await readGraphViews(vaultId, signal)
    if (current()) setViews(result)
  }, 'Saved views could not be loaded. Refresh to try again.'), [run, vaultId])

  useEffect(() => {
    const retire = () => {
      if (!document.hidden) { refresh(); return }
      request.current?.abort()
      request.current = null
      setViews(null)
      setArchive(null)
      setName('')
      setError('')
      setNotice('')
      setBusy(false)
    }
    document.addEventListener('visibilitychange', retire)
    refresh()
    return () => {
      request.current?.abort()
      request.current = null
      document.removeEventListener('visibilitychange', retire)
    }
  }, [refresh])

  const open = (view: SavedGraphView) => void run(async (signal, current) => {
    const latest = await checkGraphView(vaultId, view.id, signal)
    if (!current()) return
    if (latest.id !== view.id || latest.archived) {
      setError('This Graph view is unavailable. Refresh saved views.')
      return
    }
    onApply(latest)
  }, 'This Graph view could not be opened. Refresh saved views.')

  const save = () => void run(async (signal, current) => {
    let draft
    try {
      draft = await keepGraphView(vaultId, { name: name.trim(), settings })
    } catch (failure) {
      if (current()) setError(failure instanceof Error ? failure.message : 'The protected save could not be prepared.')
      return
    }
    if (!current()) return
    try {
      const saved = await reconcileGraphView(draft, signal, false)
      if (!current()) return
      const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
      if (!current()) return
      setName('')
      setNotice(cleared ? 'Graph view saved.' : 'Graph view saved. The original identity remains in Recovery.')
      if (!saved.archived) setViews(rows => [...(rows ?? []).filter(row => row.id !== saved.id), saved]
        .sort((left, right) => left.name.localeCompare(right.name)))
    } catch (failure) {
      if (!current()) return
      if (failure instanceof BrowserRequestError && failure.status === 409
        && ['Choose a different name for this Graph view.', 'Remove a saved Graph view before saving another.'].includes(failure.message)) {
        const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
        if (current()) setError(cleared ? failure.message : failure.message + ' The original request remains in Recovery.')
      } else {
        setError('The save outcome is unknown. Check the original Graph view save in Recovery.')
      }
    }
  }, 'The save outcome is unknown. Check the original Graph view save in Recovery.')

  const remove = (view: SavedGraphView) => void run(async (signal, current) => {
    const removed = await archiveGraphView(vaultId, view.id, signal)
    if (!current()) return
    if (removed.id !== view.id || !removed.archived) throw new Error('The removal could not be checked.')
    setViews(rows => rows?.filter(row => row.id !== view.id) ?? null)
    setArchive(null)
    setNotice('Graph view removed.')
  }, 'The removal outcome is unknown. Refresh saved views or retry the same removal.')

  return <div className="graph-saved-views" aria-busy={busy}>
    {error && <p role="alert" className="research-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {busy && !views && <p role="status">Loading saved views…</p>}
    {views?.length === 0 && <p>No saved Graph views yet.</p>}
    {views && views.length > 0 && <ul aria-label="Saved Graph views">
      {views.map(view => <li key={view.id}>
        <div><strong>{view.name}</strong><span>{view.settings.mode === 'list' ? 'List' : 'Map'}</span></div>
        <Button variant="ghost" disabled={busy} aria-label={`Open ${view.name}`} onClick={() => open(view)}>Open</Button>
        <Button variant="ghost" disabled={busy} aria-label={`Remove ${view.name}`} onClick={() => setArchive(view)}>Remove</Button>
      </li>)}
    </ul>}
    {archive && <section className="graph-saved-view-removal" aria-label="Remove saved view">
      <p>Remove “{archive.name}” from saved views?</p>
      <div className="graph-saved-view-actions">
        <Button disabled={busy} variant="danger" onClick={() => remove(archive)}>Remove saved view</Button>
        <Button disabled={busy} variant="ghost" onClick={() => setArchive(null)}>Keep view</Button>
      </div>
    </section>}
    <form className="graph-saved-view-form" onSubmit={event => {
      event.preventDefault()
      if (name.trim() && !busy) save()
    }}>
      <label htmlFor="graph-saved-view-name">View name</label>
      <div className="graph-saved-view-actions">
        <input id="graph-saved-view-name" value={name} maxLength={80} autoComplete="off" disabled={busy}
          onChange={event => setName(event.currentTarget.value)} />
        <Button type="submit" disabled={busy || !name.trim()}>Save current view</Button>
      </div>
    </form>
    <div className="graph-saved-view-actions">
      <Button variant="ghost" disabled={busy} onClick={refresh}>Refresh saved views</Button>
      <Dialog.Close asChild><Button variant="ghost">Close</Button></Dialog.Close>
    </div>
  </div>
}
