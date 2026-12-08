import { useLayoutEffect, useRef, useState } from 'react'
import ConfirmDialog from './ConfirmDialog'
import { browserLockPending, browserSessionGuard } from '../platform/browserSession'
import { downloadCloudExport, exportCounters, previewCloudExport, type ExportItem, type ExportPreview, type ExportSelection } from '../platform/cloudExports'
import { workspaceNavigationGuard } from '../store/workspaceMutation'
import { useWorkspaceStore } from '../store/workspaceStore'

export type ExportChoice = ExportItem & { title: string }

interface Props {
  vaultId: string
  vaultName: string
  allowWholeVault: boolean
  choices: ExportChoice[]
  initial?: ExportChoice
  savedDocumentOnly?: boolean
  trigger: HTMLElement
  onClose: () => void
  onSaved: () => void
}

const kindName = { collection: 'Collection', page: 'Page', canvas: 'Canvas' }
const itemKey = (item: ExportItem) => item.kind + ':' + item.id

export default function CloudExportDialog({ vaultId, vaultName, allowWholeVault, choices, initial, savedDocumentOnly = false, trigger, onClose, onSaved }: Props) {
  const [scope, setScope] = useState<'items' | 'vault'>('items')
  const [chosen, setChosen] = useState<ExportChoice[]>(initial ? [initial] : [])
  const [query, setQuery] = useState('')
  const [review, setReview] = useState<{ selection: ExportSelection; preview: ExportPreview } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const returnedFocus = useRef<HTMLElement>(trigger)
  useLayoutEffect(() => () => { active.current?.abort() }, [])

  const selected = new Set(chosen.map(itemKey))
  const choiceList = choices.filter(item => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const visible = choiceList.slice(0, 60)
  const reviewingSelection = review && !savedDocumentOnly

  function toggle(item: ExportChoice) {
    setChosen(items => items.some(value => itemKey(value) === itemKey(item))
      ? items.filter(value => itemKey(value) !== itemKey(item))
      : items.length < 100 ? [...items, item] : items)
    setError('')
  }

  async function confirm() {
    if (active.current) return
    const selection: ExportSelection = review?.selection ?? (scope === 'vault'
      ? { scope: 'vault' }
      : { scope: 'items', items: chosen.map(({ id, kind }) => ({ id, kind })) })
    if (selection.scope === 'items' && selection.items.length === 0) return
    const controller = new AbortController()
    active.current = controller
    const session = browserSessionGuard()
    const navigation = workspaceNavigationGuard()
    const assertCurrent = () => {
      controller.signal.throwIfAborted()
      session()
      if (browserLockPending() || !navigation() || useWorkspaceStore.getState().activeVaultId !== vaultId) {
        throw new Error('The workspace changed. Open a fresh export review.')
      }
    }
    setBusy(true)
    setError('')
    try {
      assertCurrent()
      if (!review) {
        const preview = await previewCloudExport(vaultId, selection, controller.signal)
        assertCurrent()
        setReview({ selection, preview })
        return
      }
      const file = await downloadCloudExport(vaultId, selection, review.preview, controller.signal)
      assertCurrent()
      const url = URL.createObjectURL(file)
      try {
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = review.preview.filename
        anchor.click()
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      onSaved()
    } catch (failure) {
      if (controller.signal.aborted || !navigation()) return
      try { session() } catch { return }
      setReview(null)
      setError(failure instanceof Error ? failure.message : 'Could not complete the export.')
    } finally {
      if (active.current === controller) {
        active.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }

  return <ConfirmDialog workspace contentClassName="cloud-export-dialog" title={review ? 'Review Cloud export' : 'Export Cloud content'}
    body={review ? review.preview.notice : savedDocumentOnly
      ? 'Export the saved Cloud document. Edits kept only on this device are excluded.'
      : 'Choose which active content to include from ' + vaultName + '.'}
    returnFocus={returnedFocus.current} isBusy={busy} error={error || null}
    confirmLabel={review ? 'Download JSON' : 'Preview export'}
    confirmDisabled={!review && scope === 'items' && chosen.length === 0}
    cancelLabel={reviewingSelection ? 'Change selection' : review ? 'Back to editor' : 'Cancel'}
    onCancel={() => { if (reviewingSelection) { setReview(null); setError('') } else onClose() }}
    onConfirm={() => void confirm()}>
    {review ? <div className="cloud-export-review" aria-live="polite">
      <p>{review.selection.scope === 'vault' ? 'Whole Cloud Vault' : chosen.map(item => item.title).join(', ')}</p>
      <dl>{exportCounters.filter(([key]) => review.preview.counts[key] > 0).map(([key, label]) =>
        <div key={key}><dt>{label}</dt><dd>{review.preview.counts[key]}</dd></div>)}
        <div><dt>File size</dt><dd>{new Intl.NumberFormat().format(review.preview.size_bytes)} bytes</dd></div>
      </dl>
      <ul aria-label="Excluded from this file">{review.preview.omissions.map(omission => <li key={omission}>{omission}</li>)}</ul>
    </div> : <>
      {allowWholeVault && <fieldset className="cloud-export-scope">
        <legend>Export scope</legend>
        <label><input type="radio" name="export-scope" checked={scope === 'items'} disabled={busy} onChange={() => setScope('items')} />Selected items</label>
        <label><input type="radio" name="export-scope" checked={scope === 'vault'} disabled={busy} onChange={() => setScope('vault')} />Whole Cloud Vault</label>
      </fieldset>}
      {savedDocumentOnly && <p>{initial?.title}</p>}
      {scope === 'items' && !savedDocumentOnly && <div className="cloud-export-picker">
        <label>Find an item<input type="search" value={query} disabled={busy} onChange={event => setQuery(event.target.value)} /></label>
        <p>{chosen.length} of 100 selected</p>
        <ul aria-label="Export items">{visible.map(item => <li key={itemKey(item)}>
          <label><input type="checkbox" checked={selected.has(itemKey(item))}
            disabled={busy || chosen.length === 100 && !selected.has(itemKey(item))} onChange={() => toggle(item)} />
            <span>{item.title}<small>{kindName[item.kind]}</small></span></label>
        </li>)}</ul>
        {choiceList.length > visible.length && <p>Search to find more items.</p>}
        {!visible.length && <p>No matching items in this workspace view.</p>}
      </div>}
    </>}
  </ConfirmDialog>
}
