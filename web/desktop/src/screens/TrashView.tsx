import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import ConfirmDialog from '../components/ConfirmDialog'
import CalendarSeriesRestoreReview from '../components/CalendarSeriesRestoreReview'
import { removeDraft, type RecoveryDraft } from '../platform/drafts'
import { browserSessionGuard } from '../platform/browserSession'
import { CalendarDays, FileText, Folder as FolderIcon, Inbox, RotateCcw, SquarePen, Star, Trash2, X } from '../components/ui/icons'
import { invoke } from '../platform/invoke'
import { useCalendarStore } from '../store/calendarStore'
import { generateHlc, useWorkspaceStore } from '../store/workspaceStore'
import { refreshNativeCaptureVault, useCaptureStore } from '../store/captureStore'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import type { CalendarEvent, Canvas, CaptureItem, Folder, Page } from '../types/workspace'
import { isDesktop } from '../platform/runtime'
import { NativeCaptureRestoreAttempt } from '../platform/nativeCaptureRestoreAttempt'
import NativeCaptureRecoveryDialog from '../components/NativeCaptureRecoveryDialog'
import { Button } from '../components/ui/Button'
import { formatSyncTime, syncInstant } from '../utils/syncTimestamp'

type DeletedItem =
  | (Folder & { type: 'folder'; title: string })
  | (Page & { type: 'page' })
  | (Canvas & { type: 'canvas' })
  | (CalendarEvent & { type: 'calendar-event' })
  | (CaptureItem & { type: 'capture' })

type PendingPermanentDelete = {
  id: string
  type: Exclude<DeletedItem['type'], 'calendar-event' | 'capture'>
  title: string
}

export default function TrashView() {
  const userId = useAuthStore(state => state.user?.id)
  const isAuthenticated = useAuthStore(state => state.isAuthenticated)
  const isLocked = useAuthStore(state => state.isLocked)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const folders = useWorkspaceStore((state) => state.folders)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const loadTrashItems = useWorkspaceStore((state) => state.loadTrashItems)
  const restoreFolder = useWorkspaceStore((state) => state.restoreFolder)
  const restorePage = useWorkspaceStore((state) => state.restorePage)
  const restoreCanvas = useWorkspaceStore((state) => state.restoreCanvas)
  const permanentlyDeleteFolder = useWorkspaceStore((state) => state.permanentlyDeleteFolder)
  const permanentlyDeletePage = useWorkspaceStore((state) => state.permanentlyDeletePage)
  const permanentlyDeleteCanvas = useWorkspaceStore((state) => state.permanentlyDeleteCanvas)
  const restoreCalendarEvent = useCalendarStore((state) => state.restoreEvent)

  const [deletedCalendarEvents, setDeletedCalendarEvents] = useState<CalendarEvent[]>([])
  const [deletedCaptures, setDeletedCaptures] = useState<CaptureItem[]>([])
  const [captureRestore, setCaptureRestore] = useState<CaptureItem | null>(null)
  const [pendingPermanentDelete, setPendingPermanentDelete] = useState<PendingPermanentDelete | null>(null)
  const [busyItemKey, setBusyItemKey] = useState<string | null>(null)
  const [restoringItem, setRestoringItem] = useState<DeletedItem | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [series, setSeries] = useState<CalendarEvent | null>(null)
  const [seriesBusy, setSeriesBusy] = useState(false)
  const [discardRestore, setDiscardRestore] = useState<RecoveryDraft | null>(null)
  const [seriesError, setSeriesError] = useState<string | null>(null)
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null)
  const reviewTrigger = useRef<HTMLButtonElement | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const mutation = useRef<{ generation: number; pending: object | null }>({ generation: 0, pending: null })
  const captureTrigger = useRef<HTMLElement | null>(null)
  const captureFocusGuard = useRef<(() => boolean) | null>(null)
  const desktop = isDesktop()
  const activeVault = useWorkspaceStore(state => state.vaults.find(vault => vault.id === state.activeVaultId))
  const nativeCloud = Boolean(desktop && isAuthenticated && !isLocked && activeVault?.vault_type === 'cloud' && !activeVault.is_deleted && activeVault.user_id === userId)
  const nativeAttempt = useRef<NativeCaptureRestoreAttempt | null>(null)
  const [nativeRecovery, setNativeRecovery] = useState(false)
  const [nativeAcknowledged, setNativeAcknowledged] = useState(false)
  const recoveryTrigger = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const owner = mutation.current
    owner.generation++; owner.pending = null
    setBusyItemKey(null); setRestoringItem(null); setCaptureRestore(null); setPendingPermanentDelete(null)
    setActionError(null); setRestoreNotice(null); setSeries(null); setDiscardRestore(null)
    setDeletedCaptures([]); setDeletedCalendarEvents([])
    captureFocusGuard.current = null; captureTrigger.current = null
    nativeAttempt.current = null; setNativeRecovery(false); setNativeAcknowledged(false)
    return () => { owner.generation++; owner.pending = null }
  }, [activeVaultId, userId, isAuthenticated, isLocked])

  const beginMutation = () => {
    const owner = mutation.current
    if (owner.pending || !activeVaultId || !userId || !isAuthenticated || isLocked) return null
    const token = {}, generation = owner.generation, vaultId = activeVaultId
    const guard = workspaceSessionGuard()
    owner.pending = token
    return { current: () => {
      try { guard() } catch { return false }
      return owner.generation === generation && owner.pending === token
        && useWorkspaceStore.getState().activeVaultId === vaultId
    } }
  }

  useEffect(() => {
    if (!activeVaultId || !isAuthenticated || isLocked) { setIsLoading(false); return }
    let current = true
    setIsLoading(true)
    setLoadFailed(false)
    setActionError(null)
    setDeletedCalendarEvents([])
    void Promise.all([
      loadTrashItems(activeVaultId),
      invoke<CalendarEvent[]>('get_deleted_calendar_events', { vaultId: activeVaultId }),
      desktop && !nativeCloud ? Promise.resolve([] as CaptureItem[]) : invoke<CaptureItem[]>('get_deleted_capture_items', { vaultId: activeVaultId }),
    ])
      .then(([, events, captures]) => { if (current) {
        if (captures.some(row => row.user_id !== userId || row.vault_id !== activeVaultId || !row.is_deleted)) throw new Error('The deleted Capture list could not be verified in this vault.')
        setDeletedCalendarEvents(events); setDeletedCaptures(captures)
      } })
      .catch(error => { if (current) { setLoadFailed(true); setActionError(error instanceof Error ? error.message : 'Trash could not be loaded.') } })
      .finally(() => { if (current) setIsLoading(false) })
    return () => { current = false }
  }, [activeVaultId, userId, isAuthenticated, isLocked, desktop, nativeCloud, loadAttempt, loadTrashItems])

  const deletedItems = useMemo<DeletedItem[]>(
    () => {
      const items: DeletedItem[] = [
        ...folders
          .filter((folder) => folder.vault_id === activeVaultId && folder.is_deleted)
          .map((folder) => ({ ...folder, title: folder.name, type: 'folder' as const })),
        ...pages
          .filter((page) => page.vault_id === activeVaultId && page.is_deleted)
          .map((page) => ({ ...page, type: 'page' as const })),
        ...canvases
          .filter((canvas) => canvas.vault_id === activeVaultId && canvas.is_deleted)
          .map((canvas) => ({ ...canvas, type: 'canvas' as const })),
        ...deletedCalendarEvents
          .filter((event) => event.vault_id === activeVaultId && event.is_deleted)
          .map((event) => ({ ...event, type: 'calendar-event' as const })),
        ...deletedCaptures.filter(item => item.vault_id === activeVaultId && item.user_id === userId && item.is_deleted)
          .map(item => ({ ...item, type: 'capture' as const })),
      ]
      // Workspace stores may optimistically remove the last tombstone. Keep its
      // reviewed identity and busy control until persistence settles.
      if (restoringItem?.vault_id === activeVaultId
        && !items.some(item => item.type === restoringItem.type && item.id === restoringItem.id)) items.push(restoringItem)
      return items.sort((a, b) => {
        const epoch = (value: string) => { try { return syncInstant(value).epochMilliseconds } catch { return 0 } }
        return epoch(b.updated_at) - epoch(a.updated_at)
      })
    },
    [activeVaultId, canvases, deletedCalendarEvents, deletedCaptures, folders, pages, userId, restoringItem],
  )

  const getItemIcon = (item: DeletedItem) => {
    if (item.type === 'folder') return <FolderIcon size={18} />
    if (item.type === 'page') return <FileText size={18} />
    if (item.type === 'calendar-event') return <CalendarDays size={18} />
    if (item.type === 'capture') return <Inbox size={18} />
    return <SquarePen size={18} />
  }

  const restoreItem = async (item: DeletedItem, trigger?: HTMLButtonElement) => {
    const operation = beginMutation()
    if (!operation) return
    const itemKey = `${item.type}:${item.id}`
    setRestoringItem(item)
    setBusyItemKey(itemKey)
    setActionError(null)
    let restored = false
    try {
      if (item.type === 'folder') await restoreFolder(item.id)
      else if (item.type === 'page') await restorePage(item.id)
      else if (item.type === 'canvas') await restoreCanvas(item.id)
      else if (item.type === 'capture') {
        // Preserve the tombstone reviewed in the dialog, not a refreshed list row.
        if (!captureRestore || captureRestore.id !== item.id) throw new Error('Review this Capture in Trash before restoring it.')
        if (nativeCloud) {
          if (!nativeAttempt.current) throw new Error('Reopen the reviewed Capture restore before continuing.')
          const result = await nativeAttempt.current.submit()
          if (!operation.current()) return
          setNativeAcknowledged(true)
          try {
            await refreshNativeCaptureVault(activeVaultId!)
            if (!operation.current()) return
            const fresh = await invoke<CaptureItem[]>('get_deleted_capture_items', { vaultId: activeVaultId })
            if (!operation.current()) return
            if (fresh.some(row => row.user_id !== userId || row.vault_id !== activeVaultId || !row.is_deleted)) throw new Error('The refreshed Trash belongs to another scope.')
            setDeletedCaptures(fresh)
            setCaptureRestore(null)
            setRestoreNotice(fresh.some(row => row.id === item.id) ? 'The original restore was acknowledged, but this Capture is currently in Trash. No later changes were overwritten.'
              : !useCaptureStore.getState().captures.some(row => row.id === item.id && row.user_id === userId && row.vault_id === activeVaultId) ? 'The original restore was acknowledged, but the current Capture is unavailable. Nothing was recreated.'
                : result.entry.state === 'queued' ? 'Restored on this device. Waiting for cloud acceptance.' : 'Restore queue acknowledged. Current Capture refreshed.')
          } catch (failure) {
            throw new Error(`The restore was acknowledged on this device, but the view could not refresh. Retry refresh without replaying it. ${failure instanceof Error ? failure.message : ''}`)
          }
          return
        }
        await invoke<CaptureItem>('restore_capture_item', { baseline: captureRestore })
        if (!operation.current()) return
        setDeletedCaptures(rows => rows.filter(row => row.id !== item.id))
        setCaptureRestore(null)
        setRestoreNotice(`Restored "${item.title || 'Untitled capture'}". Previous reminders remain off.`)
      } else {
        const original = deletedCalendarEvents.find(event => event.id === item.id)
        if (!original) throw new Error('This event is no longer in Trash. Refresh the list.')
        await restoreCalendarEvent(original)
        if (!operation.current()) return
        setDeletedCalendarEvents(events => events.filter(event => event !== original))
      }
      restored = true
    } catch (error) {
      if (operation.current()) setActionError(error instanceof Error ? error.message : `Failed to restore "${item.title}".`)
    } finally {
      if (operation.current()) {
        mutation.current.pending = null; setBusyItemKey(null); setRestoringItem(null)
        if (restored && trigger && document.activeElement === trigger) heading.current?.focus()
      }
    }
  }

  const deletePermanently = async () => {
    if (!pendingPermanentDelete) return
    const operation = beginMutation()
    if (!operation) return

    const itemKey = `${pendingPermanentDelete.type}:${pendingPermanentDelete.id}`
    setBusyItemKey(itemKey)
    setActionError(null)
    try {
      if (pendingPermanentDelete.type === 'folder') await permanentlyDeleteFolder(pendingPermanentDelete.id)
      else if (pendingPermanentDelete.type === 'page') await permanentlyDeletePage(pendingPermanentDelete.id)
      else await permanentlyDeleteCanvas(pendingPermanentDelete.id)
      if (operation.current()) setPendingPermanentDelete(null)
    } catch (error) {
      if (operation.current()) setActionError(error instanceof Error ? error.message : `Failed to permanently delete "${pendingPermanentDelete.title}".`)
    } finally {
      if (operation.current()) { mutation.current.pending = null; setBusyItemKey(null) }
    }
  }

  return (
    <div className="research-trash">
      <header className="research-heading">
        <div><h1 ref={heading} tabIndex={-1}>Trash</h1><p className="research-subtitle">Restore items you still need{desktop ? ', or remove them permanently' : ''}.</p></div>
        <div className="recovery-actions"><span className="research-trash-count">{deletedItems.length} item{deletedItems.length === 1 ? '' : 's'}</span>
          {nativeCloud && <Button ref={recoveryTrigger} variant="ghost" disabled={busyItemKey !== null} onClick={() => setNativeRecovery(true)}><RotateCcw size={16} />Retained Capture restores</Button>}</div>
      </header>

      <div className="research-trash-body">
        {restoreNotice && <p role="status">{restoreNotice}</p>}
        {actionError && !captureRestore && (
          <div className="research-error" role="alert">
            <span>{actionError}</span><button type="button" onClick={() => setActionError(null)}>Dismiss</button>
          </div>
        )}

        {isLoading ? <div className="research-center" role="status">Loading trash...</div> : loadFailed ? (
          <div className="research-empty" role="alert">
            <Trash2 size={32} aria-hidden="true" /><h2>Trash could not be loaded</h2>
            <button type="button" className="research-primary" onClick={() => setLoadAttempt(value => value + 1)}>Retry</button>
          </div>
        ) : deletedItems.length === 0 ? (
          <div className="research-empty">
            <Trash2 size={32} aria-hidden="true" /><h2>Trash is empty</h2><p>Deleted pages, folders, canvases, calendar events{desktop && !nativeCloud ? '' : ', and captures'} will appear here.</p>
          </div>
        ) : (
          <div className="research-trash-list">
            {deletedItems.map((item) => {
              const itemKey = `${item.type}:${item.id}`
              const isBusy = busyItemKey === itemKey

              return (
                <div
                  key={itemKey}
                  className="research-trash-item"
                >
                  <div className="research-trash-identity">
                    <span className="research-trash-icon" aria-hidden="true">
                      {getItemIcon(item)}
                    </span>
                    <div>
                      <strong>{item.title}</strong>
                      <span>{item.type === 'calendar-event' ? 'Calendar event' : item.type} · Deleted <time dateTime={item.updated_at}>{formatSyncTime(item.updated_at)}</time></span>
                      {item.type === 'calendar-event' && !item.recurrence_rule && <span className="research-trash-note">Previous reminders need to be set again after restore.</span>}
                      {item.type === 'capture' && <span className="research-trash-note">Restore keeps previous reminders off.</span>}
                    </div>
                    {item.type === 'page' && item.is_pinned && <Star size={14} className="research-trash-star" aria-label="Pinned" />}
                  </div>

                  <div className="research-trash-actions">
                    {item.type === 'calendar-event' && item.recurrence_rule ? desktop ? <span className="research-trash-status">Recurring series needs review before restore.</span> : <button type="button" className="research-primary" onClick={event => { reviewTrigger.current = event.currentTarget; setSeries(item); setSeriesError(null); setRestoreNotice(null) }}><RotateCcw size={15} />Review restore</button> : <button
                      type="button"
                      disabled={busyItemKey !== null && !isBusy}
                      aria-disabled={busyItemKey !== null}
                      aria-label={`Restore ${item.title || 'Untitled capture'}`}
                      aria-busy={isBusy}
                      onClick={event => {
                        if (busyItemKey !== null) return
                        if (item.type !== 'capture') { void restoreItem(item, event.currentTarget); return }
                        captureTrigger.current = event.currentTarget
                        const guard = workspaceSessionGuard(), vaultId = activeVaultId, generation = mutation.current.generation
                        captureFocusGuard.current = () => { try { guard(); return mutation.current.generation === generation && useWorkspaceStore.getState().activeVaultId === vaultId } catch { return false } }
                        const baseline = deletedCaptures.find(row => row.id === item.id && row.hlc_timestamp === item.hlc_timestamp)
                        if (!baseline) { setActionError('Trash changed. Refresh it before restoring this Capture.'); return }
                        try { nativeAttempt.current = nativeCloud ? new NativeCaptureRestoreAttempt(baseline, { timestamp: () => new Date().toISOString(), nextRevision: generateHlc }) : null }
                        catch (failure) { setActionError(failure instanceof Error ? failure.message : 'This Capture cannot be restored safely.'); return }
                        setCaptureRestore(structuredClone(baseline)); setActionError(null); setNativeAcknowledged(false)
                      }}
                      className="research-primary"
                    >
                      <RotateCcw size={15} />{isBusy ? 'Restoring...' : 'Restore'}
                    </button>}
                    {desktop && item.type !== 'calendar-event' && item.type !== 'capture' && <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setPendingPermanentDelete({ id: item.id, type: item.type, title: item.title })}
                      className="research-danger-button"
                    >
                      Delete permanently
                    </button>}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {captureRestore && <ConfirmDialog workspace title={`Restore "${captureRestore.title || 'Untitled capture'}"?`}
        body={nativeAcknowledged ? 'The original restore was acknowledged on this device. Refresh the current Capture and Trash without replaying that request.' : 'Restore the saved note to Capture. Previous reminders remain off; any Page or Quest created from this note stays unchanged.'}
        confirmLabel={nativeAcknowledged ? 'Refresh restored capture' : 'Restore capture'} isBusy={busyItemKey === `capture:${captureRestore.id}`} error={actionError}
        returnFocus={captureTrigger.current} resolveReturnFocus={() => !captureFocusGuard.current?.() ? null
          : captureTrigger.current?.isConnected ? captureTrigger.current : heading.current}
        onCancel={() => { setCaptureRestore(null); setActionError(null) }}
        onConfirm={() => void restoreItem({ ...captureRestore, type: 'capture' })} />}

      {nativeRecovery && nativeCloud && activeVault && <NativeCaptureRecoveryDialog key={`${userId}:${activeVault.id}`} vaultId={activeVault.id} vaultName={activeVault.name} initialMode="restores"
        onClose={() => setNativeRecovery(false)} restoreFocus={() => { if (useWorkspaceStore.getState().activeVaultId === activeVault.id && useAuthStore.getState().user?.id === userId && !useAuthStore.getState().isLocked) (recoveryTrigger.current ?? heading.current)?.focus() }}
        onResolved={() => { setNativeRecovery(false); setLoadAttempt(value => value + 1) }} />}

      {series && <Dialog.Root open onOpenChange={open => { if (!open && !seriesBusy) setSeries(null) }}><Dialog.Portal>
        <Dialog.Overlay className="research-overlay" />
        <Dialog.Content className="research-dialog calendar-series-dialog" onEscapeKeyDown={event => { if (seriesBusy) event.preventDefault() }} onInteractOutside={event => { if (seriesBusy) event.preventDefault() }} onCloseAutoFocus={event => { event.preventDefault(); (reviewTrigger.current?.isConnected ? reviewTrigger.current : heading.current)?.focus() }}>
          <div className="recovery-heading"><div><Dialog.Title>Review series restore</Dialog.Title><Dialog.Description>Restore this series with only the customized occurrences you approve.</Dialog.Description></div><Dialog.Close asChild><button type="button" disabled={seriesBusy} aria-label="Close series review"><X size={18} /></button></Dialog.Close></div>
          {seriesError && <div className="research-error" role="alert">{seriesError}</div>}
          <CalendarSeriesRestoreReview key={series.id} eventId={series.id} vaultId={series.vault_id} onBusyChange={setSeriesBusy} onDiscard={setDiscardRestore} onSaved={async () => { setSeries(null); setSeriesBusy(false); setRestoreNotice('Series restore acknowledged. Previous reminders remain off.'); setLoadAttempt(value => value + 1) }} />
          {discardRestore && <ConfirmDialog title="Discard restore draft?" body={`Remove the local restore record for "${discardRestore.title}"? This does not cancel or undo a request already sent to the server. Export it first to preserve its retry information.`} confirmLabel="Discard draft" isBusy={seriesBusy} onCancel={() => setDiscardRestore(null)} onConfirm={() => {
            const guard = browserSessionGuard()
            setSeriesBusy(true)
            void removeDraft(discardRestore.key, discardRestore.generation).then(removed => { guard(); if (!removed) throw new Error('A newer restore draft exists. Reopen it before discarding.'); setDiscardRestore(null); setSeries(null); setRestoreNotice('Local restore draft discarded. Refresh Trash to check the saved series.'); setLoadAttempt(value => value + 1) }).catch(failure => { try { guard(); setDiscardRestore(null); setSeriesError(failure instanceof Error ? failure.message : 'The draft could not be discarded.') } catch { /* The session owns its private state. */ } }).finally(() => setSeriesBusy(false))
          }} />}
        </Dialog.Content>
      </Dialog.Portal></Dialog.Root>}

      {pendingPermanentDelete && (
        <ConfirmDialog
          title="Delete permanently?"
          body={`This will permanently delete "${pendingPermanentDelete.title}". This action cannot be undone.`}
          confirmLabel="Delete permanently"
          isDanger
          isBusy={busyItemKey === `${pendingPermanentDelete.type}:${pendingPermanentDelete.id}`}
          onCancel={() => setPendingPermanentDelete(null)}
          onConfirm={() => void deletePermanently()}
        />
      )}
    </div>
  )
}
