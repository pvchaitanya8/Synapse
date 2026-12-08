import { useId, useLayoutEffect, useRef, useState } from 'react'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { useAuthStore } from '../store/authStore'
import ConfirmDialog from './ConfirmDialog'
import LocalReportExport from './LocalReportExport'
import Select from './ui/Select'
import Textarea from './ui/Textarea'
import { IconButton } from './ui/IconButton'
import { MessageSquare } from './ui/icons'

type Severity = 'minor' | 'annoying' | 'broken'
type Kind = 'bug' | 'suggestion' | 'praise' | 'other'
const kinds: { value: Kind; label: string }[] = [
  { value: 'bug', label: 'Bug' }, { value: 'suggestion', label: 'Suggestion' },
  { value: 'praise', label: 'Praise' }, { value: 'other', label: 'Other' },
]
const severities: { value: Severity; label: string }[] = [
  { value: 'minor', label: 'Minor' }, { value: 'annoying', label: 'Annoying' }, { value: 'broken', label: 'Broken' },
]

export default function FeedbackWidget({ placement = 'floating' }: { placement?: 'floating' | 'toolbar' }) {
  const userId = useAuthStore(state => state.user?.id)
  const isLocked = useAuthStore(state => state.isLocked)
  const authenticated = useAuthStore(state => state.isAuthenticated)
  const signingOut = useAuthStore(state => state.isSigningOut)
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<Kind>('bug')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [severity, setSeverity] = useState<Severity>('minor')
  const [error, setError] = useState<string | null>(null)
  const [invalidTitle, setInvalidTitle] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [preview, setPreview] = useState<{ content: string; guard: () => void } | null>(null)
  const mounted = useRef(false), composing = useRef(false)
  const launcher = useRef<HTMLButtonElement>(null), titleField = useRef<HTMLInputElement>(null)
  const id = useId()
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useLayoutEffect(() => useAuthStore.subscribe((current, previous) => {
    if (current.user?.id !== previous.user?.id || current.isAuthenticated !== previous.isAuthenticated
      || current.isLocked !== previous.isLocked || current.isSigningOut !== previous.isSigningOut) {
      setOpen(false); setConfirmDiscard(false); setPreview(null); setTitle(''); setBody('')
      setKind('bug'); setSeverity('minor'); setError(null); setInvalidTitle(false); composing.current = false
    }
  }), [])
  const close = () => {
    setOpen(false); setConfirmDiscard(false); setPreview(null); setKind('bug'); setTitle(''); setBody('')
    setSeverity('minor'); setInvalidTitle(false); setError(null)
  }
  const requestClose = () => {
    if (title || body || kind !== 'bug' || severity !== 'minor') setConfirmDiscard(true)
    else close()
  }
  const review = () => {
    if (composing.current || !userId || isLocked || !authenticated || signingOut) return
    if (!title.trim()) { setInvalidTitle(true); setError('Enter a title for your feedback.'); titleField.current?.focus(); return }
    const session = workspaceSessionGuard()
    const guard = () => {
      session()
      const auth = useAuthStore.getState()
      if (!mounted.current || auth.user?.id !== userId || !auth.isAuthenticated || auth.isLocked || auth.isSigningOut) {
        throw new Error('The feedback session changed.')
      }
    }
    try {
      guard()
      setPreview({ guard, content: JSON.stringify({ schema_version: 1, category: kind,
        ...(kind === 'bug' ? { severity } : {}), title: title.trim(), description: body }, null, 2) })
    } catch { setError('Feedback is unavailable for this session.') }
  }
  if (!userId || isLocked || !authenticated || signingOut) return null
  return <>
    <IconButton ref={launcher} icon={MessageSquare} label="Write feedback" className={placement === 'toolbar' ? 'feedback-toolbar-launcher' : 'feedback-launcher'} onClick={() => setOpen(true)} />
    {open && <ConfirmDialog workspace title="Write feedback"
      body="Feedback stays on this device. Remote submission is unavailable until its processor and retention notice is qualified. You can review and save a local copy of your words; no routes, account details or attachments are added."
      confirmLabel="Review local copy" cancelLabel="Cancel" error={error}
      initialFocusRef={titleField} resolveReturnFocus={() => launcher.current} onCancel={requestClose} onConfirm={review}>
      <div className="feedback-fields" onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}>
        <label htmlFor={id + '-type'}>Type</label>
        <Select id={id + '-type'} ariaLabel="Feedback type" layer="dialog" value={kind} options={kinds} onValueChange={setKind} />
        <label htmlFor={id + '-title'}>Title</label>
        <input ref={titleField} id={id + '-title'} name="title" value={title} maxLength={200} required
          aria-invalid={invalidTitle || undefined} aria-describedby={invalidTitle ? id + '-title-error' : undefined}
          onChange={event => { setTitle(event.target.value); setInvalidTitle(false); setError(null) }} />
        <div id={id + '-title-error'} className="feedback-field-status">{invalidTitle ? 'Enter a title for your feedback.' : ''}</div>
        <label htmlFor={id + '-body'}>Description (optional)</label>
        <Textarea id={id + '-body'} name="body" rows={4} value={body} onChange={event => setBody(event.target.value)} />
        {kind === 'bug' && <><label htmlFor={id + '-severity'}>Severity</label>
          <Select id={id + '-severity'} ariaLabel="Feedback severity" layer="dialog" value={severity} options={severities} onValueChange={setSeverity} /></>}
      </div>
    </ConfirmDialog>}
    {preview && <LocalReportExport workspace title="Review local feedback" content={preview.content}
      filename="Synapse-feedback.json" guard={preview.guard} resolveReturnFocus={() => titleField.current} onClose={() => setPreview(null)} />}
    {confirmDiscard && <ConfirmDialog workspace title="Discard this feedback?"
      body="This closes the unsent draft. A local file you already downloaded is not removed."
      confirmLabel="Discard feedback" cancelLabel="Keep editing" isDanger resolveReturnFocus={() => titleField.current}
      onConfirm={close} onCancel={() => setConfirmDiscard(false)} />}
  </>
}
