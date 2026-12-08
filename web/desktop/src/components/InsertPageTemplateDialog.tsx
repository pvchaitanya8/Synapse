import { useCallback, useEffect, useRef, useState } from 'react'
import { BrowserRequestError, browserLockPending, browserSessionGuard } from '../platform/browserSession'
import { removeDraft } from '../platform/drafts'
import { keepPageTemplateInsertion, readPageTemplatePreview, reconcilePageTemplateInsertion,
  type PageTemplatePreview } from '../platform/pageTemplateInsertion'
import { useWorkspaceStore } from '../store/workspaceStore'
import { workspaceNavigationGuard } from '../store/workspaceMutation'
import ConfirmDialog from './ConfirmDialog'
import { Button } from './ui/Button'
import Select from './ui/Select'

export default function InsertPageTemplateDialog({ vault, page, trigger, onInserted, onClose }: {
  vault: string
  page: string
  trigger: HTMLElement
  onInserted: () => Promise<void>
  onClose: () => void
}) {
  const [preview, setPreview] = useState<PageTemplatePreview | null>(null)
  const [templateId, setTemplateId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const request = useRef<AbortController | null>(null)
  const choice = preview?.choices.find(template => template.id === templateId)

  const run = useCallback(async (action: (signal: AbortSignal, current: () => boolean) => Promise<void>, failure: string) => {
    if (request.current || document.hidden || browserLockPending()) return
    const active = new AbortController(), guard = browserSessionGuard(), navigation = workspaceNavigationGuard()
    request.current = active
    const current = () => {
      const workspace = useWorkspaceStore.getState()
      if (active.signal.aborted || request.current !== active || document.hidden || browserLockPending()
        || !navigation() || workspace.activeVaultId !== vault || workspace.activePageId !== page) return false
      try { guard(); return true } catch { return false }
    }
    setBusy(true)
    setError('')
    try { await action(active.signal, current) }
    catch { if (current()) setError(failure) }
    finally {
      if (request.current === active && !active.signal.aborted) {
        request.current = null
        setBusy(false)
      }
    }
  }, [vault, page])

  const refresh = useCallback(() => void run(async (signal, current) => {
    setPreview(null)
    const next = await readPageTemplatePreview(vault, page, signal)
    if (current()) setPreview(next)
  }, 'The Page could not be checked. Refresh the preview to try again.'), [page, run, vault])

  useEffect(() => {
    const retire = () => {
      if (!document.hidden) { refresh(); return }
      request.current?.abort()
      request.current = null
      setPreview(null)
      setTemplateId('')
      setBusy(false)
      setError('')
    }
    document.addEventListener('visibilitychange', retire)
    refresh()
    return () => {
      request.current?.abort()
      request.current = null
      document.removeEventListener('visibilitychange', retire)
    }
  }, [refresh])

  const insert = () => {
    if (notice) { onClose(); return }
    if (!preview || !choice) return
    void run(async (signal, current) => {
      let draft
      try { draft = await keepPageTemplateInsertion(vault, page, preview, choice) }
      catch (failure) {
        if (current()) setError(failure instanceof Error ? failure.message : 'The original insertion could not be kept.')
        return
      }
      if (!current()) return
      try { await reconcilePageTemplateInsertion(draft, signal, false) }
      catch (failure) {
        if (!current()) return
        if (failure instanceof BrowserRequestError && failure.status === 409
          && failure.message === 'The Page or template changed. Review a fresh insertion preview.') {
          const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
          if (current()) {
            setPreview(null)
            setError(cleared ? failure.message : failure.message + ' The original request remains in Recovery.')
          }
        } else setError('The insertion outcome is unknown. Check the original template insertion in Recovery.')
        return
      }
      if (!current()) return
      const cleared = await removeDraft(draft.key, draft.generation).catch(() => false)
      if (!current()) return
      const refreshed = await onInserted().then(() => true, () => false)
      if (current()) setNotice([
        'Template inserted.',
        refreshed ? '' : 'Refresh the Page to see the saved blocks.',
        cleared ? '' : 'The original identity remains in Recovery.',
      ].filter(Boolean).join(' '))
    }, 'The insertion outcome could not be checked. Open Recovery to check the original request.')
  }

  return <ConfirmDialog workspace contentClassName="page-template-insert-dialog" resolveReturnFocus={() => trigger}
    title="Insert Page template" body="Append an editable copy of the selected blocks to this Page."
    confirmLabel={notice ? 'Done' : 'Insert blocks'} cancelLabel="Close" isBusy={busy}
    confirmDisabled={!notice && !choice} error={error || null} onConfirm={insert} onCancel={onClose}>
    {notice ? <p role="status">{notice}</p> : <>
      {busy && !preview && <p role="status">Checking the current Page…</p>}
      {preview && <>
        <div className="page-template-insert-target"><span>Destination</span><strong>{preview.title}</strong></div>
        <Select ariaLabel="Template" placeholder="Choose a template" layer="dialog" disabled={busy}
          value={templateId} onValueChange={setTemplateId}
          options={preview.choices.map(template => ({ value: template.id, label: template.name }))} />
        {choice && <div className="page-template-insert-preview">
          <p>{choice.description}</p>
          <ol aria-label="Blocks to append" tabIndex={0}>
            {choice.blocks.map((block, index) => <li key={index} data-kind={block.kind}>
              {block.kind === 'bulletList' ? <ul>{block.lines.map((line, lineIndex) => <li key={lineIndex}>{line}</li>)}</ul>
                : block.lines.join(' ')}
            </li>)}
          </ol>
        </div>}
      </>}
      <Button variant="ghost" disabled={busy} onClick={refresh}>Refresh preview</Button>
    </>}
  </ConfirmDialog>
}
