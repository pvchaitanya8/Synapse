import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import ConfirmDialog from './ConfirmDialog'
import type { RecoveryDraft } from '../platform/drafts'
import { newPageVersionIdentity, PageVersionFormCheckpoint, readPageVersionForm } from '../platform/pageVersionFormRecovery'
import { useUnsubmittedFormCheckpoint } from '../platform/useUnsubmittedFormCheckpoint'
import type { BrowserDraftLease } from '../platform/browserSession'
import { Button } from './ui/Button'
import { workspaceSessionGuard } from '../store/workspaceMutation'

type FreezeDialogProps = { pageId: string; onClose: () => void; returnFocus?: HTMLElement | null; previous?: RecoveryDraft | null }

export default function FreezeDialog({ pageId, onClose, returnFocus, previous = null }: FreezeDialogProps) {
  const createPageVersion = useTagStore(state => state.createPageVersion)
  const [title, setTitle] = useState(() => previous ? readPageVersionForm(previous).title : '')
  const [identity] = useState(() => previous ? readPageVersionForm(previous).identity : newPageVersionIdentity())
  const vaultId = useWorkspaceStore(state => state.pages.find(page => page.id === pageId)?.vault_id ?? null)
  const [isComposing, setIsComposing] = useState(false)
  const [frozen, setFrozen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const inputId = useId()
  const errorId = useId()
  const field = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const mounted = useRef(true)
  const [guard] = useState(() => workspaceSessionGuard())
  const composing = useRef(false)
  const attempt = useRef<{ title: string; snapshot: string; token: object; draft: RecoveryDraft | null } | null>(null)
  const createCheckpoint = useCallback((lease: BrowserDraftLease, vault: string, editorId: string) =>
    new PageVersionFormCheckpoint(lease, vault, editorId, previous), [previous])
  const checkpoint = useUnsubmittedFormCheckpoint({ vaultId, entityId: identity.id, previous,
    values: { title, pageId, identity }, composing: isComposing, frozen, dirty: Boolean(title || previous),
    label: 'Page version title', prefix: 'page-version-form', create: createCheckpoint, onLeave: onClose })
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (title || attempt.current) event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [title])

  const close = () => {
    if (lock.current) return
    if (title || attempt.current) setDiscarding(true)
    else onClose()
  }
  const save = async () => {
    if (lock.current || composing.current) return
    const name = title.trim() || 'Snapshot'
    if (Array.from(name).length > 200) {
      setInvalid(true); setError('Use 200 characters or fewer for the version title.'); field.current?.focus(); return
    }
    if (!attempt.current) {
      const workspace = useWorkspaceStore.getState()
      if (!workspace.pages.some(page => page.id === pageId && !page.is_deleted)) {
        setError('This page is unavailable. Restore it through Trash before saving a version.'); return
      }
      attempt.current = { title: name, token: {}, draft: null, snapshot: JSON.stringify(
        workspace.blocks.filter(block => block.page_id === pageId && !block.is_deleted),
      ) }
    }
    const owned = attempt.current
    lock.current = true; setBusy(true); setError(null)
    try {
      guard()
      if (!frozen) {
        await checkpoint.beforeSubmit()
        guard()
        if (!mounted.current) return
        owned.draft = checkpoint.retainedDraft()
        setFrozen(true)
      }
      await createPageVersion(pageId, owned.title, owned.snapshot, 'user', owned.token, { identity, draft: owned.draft })
      guard()
      if (mounted.current) { if (owned.draft) checkpoint.transferred(owned.draft); onClose() }
    } catch (failure) {
      if (mounted.current) setError(`${failure instanceof Error ? failure.message : 'The save was not acknowledged.'} Retry the original snapshot unchanged, or review recovery drafts.`)
    } finally {
      lock.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return <>
    <ConfirmDialog workspace title="Save page version" body="The saved version contains this page's current blocks."
      confirmLabel={attempt.current ? 'Retry save version' : 'Save version'} isBusy={busy} error={error}
      returnFocus={returnFocus} initialFocusRef={previous ? field : undefined} onConfirm={() => void save()} onCancel={close}>
      <label htmlFor={inputId} className="flex flex-col gap-2 text-sm text-[var(--text-secondary)]">
        Version title
        <input ref={field} data-version-title id={inputId} value={title} placeholder="Snapshot" disabled={busy || Boolean(attempt.current)}
          aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
          className="rounded-[var(--radius-sm)] [border:var(--border-input)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)]"
          onChange={event => { setTitle(event.target.value); setInvalid(false); setError(null) }}
          onCompositionStart={() => { composing.current = true; setIsComposing(true) }} onCompositionEnd={() => { composing.current = false; setIsComposing(false) }}
          onKeyDown={event => { if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault() }} />
      </label>
      {invalid && <span id={errorId} className="sr-only">Use 200 characters or fewer for the version title.</span>}
      {checkpoint.state.status === 'error' ? <div role="alert" className="research-error">{checkpoint.state.error}
        <Button variant="ghost" disabled={busy} onClick={() => { void checkpoint.keep().catch(failure => setError(String(failure))) }}>Retry keeping title</Button></div>
        : !frozen && checkpoint.state.status === 'kept' && <p role="status">Title kept on this browser. No version has been saved.</p>}
    </ConfirmDialog>
    {discarding && <ConfirmDialog workspace title="Close version draft?"
      body={attempt.current ? 'The save may already have completed. Closing does not undo it. Review recovery drafts or version history before creating another snapshot.'
        : 'The unsaved version title will be discarded. Your page content is not changed.'}
      confirmLabel="Close version draft" cancelLabel="Keep editing" isBusy={busy} error={error} onConfirm={() => {
        if (lock.current) return
        if (attempt.current) { onClose(); return }
        lock.current = true; setBusy(true); setError(null)
        void checkpoint.discard().catch(failure => { if (mounted.current) setError(String(failure)) })
          .finally(() => { lock.current = false; if (mounted.current) setBusy(false) })
      }} onCancel={() => setDiscarding(false)}
      resolveReturnFocus={() => field.current?.disabled ? field.current.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null : field.current} />}
  </>
}
