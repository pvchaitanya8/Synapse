import { useLayoutEffect, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import ReadOnlyText from './ui/ReadOnlyText'

/** Explicit readable JSON export. No clipboard, upload, persistent queue or automatic retry. */
export default function LocalReportExport({ title, content, filename, guard, onClose, resolveReturnFocus, workspace = false }: {
  title: string; content: string; filename: string; guard: () => void; onClose: () => void
  resolveReturnFocus: () => HTMLElement | null; workspace?: boolean
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [requested, setRequested] = useState(false)
  useLayoutEffect(() => {
    let owned: string | null = null
    try {
      guard()
      owned = URL.createObjectURL(new Blob([content], { type: 'application/json;charset=utf-8' }))
      setUrl(owned)
    } catch { setError('File export is unavailable. You can inspect and manually copy the preview.') }
    return () => { if (owned) URL.revokeObjectURL(owned) }
  }, [content, guard])
  const save = () => {
    let link: HTMLAnchorElement | null = null
    try {
      guard()
      if (!url || !/^[A-Za-z0-9_-]+\.json$/.test(filename)) throw new Error('Local export unavailable')
      link = document.createElement('a')
      link.href = url; link.download = filename; link.rel = 'noreferrer'; link.hidden = true
      document.body.append(link); link.click()
      setRequested(true); setError(null)
    } catch { setError('File export is unavailable for this session. No report was uploaded.') }
    finally { link?.remove() }
  }
  return <ConfirmDialog workspace={workspace} title={title}
    body="This is the complete local file. Nothing is sent to support. The JSON is readable text; choose a private save location. Remote feedback is unavailable until its processor and retention notice is qualified."
    confirmLabel="Save local file" cancelLabel="Close preview" resolveReturnFocus={resolveReturnFocus}
    error={error} onCancel={onClose} onConfirm={save}>
    <div role="group" aria-label="Complete local report">
      <ReadOnlyText text={content} label="Complete local report (scrollable)"
        className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-sm)] [border:var(--border-panel)] p-3 font-mono text-sm" />
    </div>
    {requested && <p role="status">Download requested. Check your downloads; Synapse cannot verify where your browser saved the file. No report was sent to support.</p>}
  </ConfirmDialog>
}
