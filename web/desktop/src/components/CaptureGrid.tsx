import { useMemo, useState } from 'react'
import type { MouseEvent } from 'react'
import { useCaptureStore } from '../store/captureStore'
import type { CaptureItem } from '../types/workspace'
import CaptureDetailModal from './CaptureDetailModal'
import ConfirmDialog from './ConfirmDialog'

type CaptureDisplayKind = 'text' | 'checklist'
type CaptureDeleteRequest = Pick<CaptureItem, 'id' | 'title'>

function isChecklistBody(body: string): boolean {
  const lines = body.split('\n').filter((line) => line.trim() !== '')
  return lines.length > 0 && lines.every((line) => /^- \[(x| )\] .+/.test(line))
}

function getDisplayKind(capture: CaptureItem): CaptureDisplayKind {
  if (capture.kind === 'checklist' || isChecklistBody(capture.body)) return 'checklist'
  return 'text'
}

function parseChecklistPreview(body: string): Array<{ done: boolean; text: string }> {
  const lines = body.split('\n').filter((line) => line.trim() !== '')
  const items: Array<{ done: boolean; text: string }> = []

  for (const line of lines) {
    if (items.length >= 4) break
    const match = line.match(/^- \[(x| )\] (.*)/)
    items.push(match ? { done: match[1] === 'x', text: match[2] ?? '' } : { done: false, text: line })
  }

  return items
}

function getCaptureSummary(capture: CaptureItem): string {
  if (getDisplayKind(capture) === 'checklist') {
    return parseChecklistPreview(capture.body).map((item) => item.text).join(' ')
  }
  return capture.body.replace(/\n/g, ' ')
}

function CaptureCard({
  capture,
  onClick,
  onDeleteRequest,
}: {
  capture: CaptureItem
  onClick: () => void
  onDeleteRequest: (capture: CaptureDeleteRequest) => void
}) {
  const updateCapture = useCaptureStore((state) => state.updateCapture)
  const displayKind = getDisplayKind(capture)

  const toggleChecklistPreview = (event: MouseEvent, index: number) => {
    event.stopPropagation()
    const lines = capture.body.split('\n')
    let currentIndex = 0

    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].trim() === '') continue
      if (currentIndex === index) {
        const match = lines[i].match(/^- \[(x| )\] (.*)/)
        if (match) {
          lines[i] = `- [${match[1] === 'x' ? ' ' : 'x'}] ${match[2]}`
        }
        break
      }
      currentIndex += 1
    }

    void updateCapture({ ...capture, body: lines.join('\n'), kind: 'checklist' })
  }

  const togglePin = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    void updateCapture({ ...capture, is_pinned: !capture.is_pinned })
  }

  const deleteCard = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    onDeleteRequest({ id: capture.id, title: capture.title })
  }

  return (
    <div
      onClick={onClick}
      className="mb-4 cursor-pointer break-inside-avoid overflow-hidden rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4 transition-all hover:border-[var(--border-panel)] hover:shadow-[var(--glow-panel)] hover-lift"
      style={{ background: `var(--capture-color-${capture.color || 'default'})` }}
    >
      {capture.title ? (
        <div className="mb-1 text-sm font-bold text-[var(--text-primary)]">{capture.title}</div>
      ) : null}

      {displayKind === 'text' ? (
        <div className="whitespace-pre-wrap font-[var(--font-mono)] text-xs text-[var(--text-secondary)] line-clamp-6">
          {capture.body}
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {parseChecklistPreview(capture.body).map((item, index) => (
            <div key={`${item.text}-${index}`} className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                checked={item.done}
                onClick={(event) => toggleChecklistPreview(event, index)}
                readOnly
                className="mt-0.5 accent-[var(--accent-blue-bright)]"
                aria-label={`Toggle checklist item: ${item.text}`}
              />
              <span className={item.done ? 'text-[var(--text-muted)] line-through' : 'text-[var(--text-secondary)]'}>
                {item.text}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 flex items-center justify-between text-[var(--text-muted)]">
        <div className="flex gap-2 text-xs">
          {capture.reminder_at ? <span title="Reminder set">Reminder</span> : null}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--text-primary)]"
            onClick={togglePin}
            aria-label={capture.is_pinned ? 'Unpin capture' : 'Pin capture'}
            title={capture.is_pinned ? 'Unpin' : 'Pin'}
          >
            {capture.is_pinned ? 'Pinned' : 'Pin'}
          </button>
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-2)] hover:text-[var(--color-danger)]"
            onClick={deleteCard}
            aria-label="Delete capture"
            title="Delete"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  )
}

function CaptureListRow({
  capture,
  onClick,
  onDeleteRequest,
}: {
  capture: CaptureItem
  onClick: () => void
  onDeleteRequest: (capture: CaptureDeleteRequest) => void
}) {
  const updateCapture = useCaptureStore((state) => state.updateCapture)
  const displayKind = getDisplayKind(capture)

  const togglePin = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    void updateCapture({ ...capture, is_pinned: !capture.is_pinned })
  }

  const deleteRow = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    onDeleteRequest({ id: capture.id, title: capture.title })
  }

  return (
    <div
      onClick={onClick}
      className="flex min-h-[80px] cursor-pointer items-center gap-4 px-6 py-3 transition-colors hover:bg-[var(--bg-surface-2)]"
    >
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-surface-2)] text-sm text-[var(--text-muted)]">
        {displayKind === 'checklist' ? 'C' : 'T'}
      </div>
      <div className="flex-1 overflow-hidden">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
            {capture.title || 'Untitled'}
          </span>
          {capture.is_pinned ? <span className="text-xs text-[var(--accent-blue-bright)]">Pinned</span> : null}
        </div>
        <div className="truncate font-[var(--font-mono)] text-xs text-[var(--text-secondary)]">
          {getCaptureSummary(capture)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {capture.reminder_at ? (
          <span className="rounded-[var(--radius-pill)] border border-[var(--border-subtle)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
            Reminder
          </span>
        ) : null}
        <button
          onClick={togglePin}
          className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--text-primary)]"
          aria-label={capture.is_pinned ? 'Unpin capture' : 'Pin capture'}
          title={capture.is_pinned ? 'Unpin' : 'Pin'}
        >
          {capture.is_pinned ? 'Unpin' : 'Pin'}
        </button>
        <button
          onClick={deleteRow}
          className="rounded-[var(--radius-sm)] px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-surface-3)] hover:text-[var(--color-danger)]"
          title="Delete"
        >
          Delete
        </button>
      </div>
    </div>
  )
}

export default function CaptureGrid() {
  const captures = useCaptureStore((state) => state.captures)
  const viewMode = useCaptureStore((state) => state.viewMode)
  const setViewMode = useCaptureStore((state) => state.setViewMode)
  const searchQuery = useCaptureStore((state) => state.searchQuery)
  const setSearchQuery = useCaptureStore((state) => state.setSearchQuery)
  const setOverlayOpen = useCaptureStore((state) => state.setOverlayOpen)
  const deleteCapture = useCaptureStore((state) => state.archiveCapture)

  const [detailCapture, setDetailCapture] = useState<CaptureItem | null>(null)
  const [deleteRequest, setDeleteRequest] = useState<CaptureDeleteRequest | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const allCaptures = useMemo(() => captures.filter((capture) => !capture.is_deleted && !capture.archived_at), [captures])
  const filtered = useMemo(() => {
    const query = searchQuery.toLowerCase().trim()
    if (!query) return allCaptures
    return allCaptures.filter((capture) =>
      capture.title.toLowerCase().includes(query) ||
      capture.body.toLowerCase().includes(query)
    )
  }, [allCaptures, searchQuery])

  const pinned = filtered.filter((capture) => capture.is_pinned)
  const others = filtered.filter((capture) => !capture.is_pinned)
  const deleteRequestTitle = deleteRequest?.title.trim() || 'Untitled capture'

  const confirmCaptureDelete = async () => {
    if (!deleteRequest) return
    setIsDeleting(true)
    try {
      await deleteCapture(deleteRequest.id)
      if (detailCapture?.id === deleteRequest.id) {
        setDetailCapture(null)
      }
      setDeleteRequest(null)
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bg-base)]">
      <style>{`
        .masonry-grid {
          column-count: 3;
          column-gap: 16px;
          padding: 8px 24px;
        }
        @media (min-width: 1280px) { .masonry-grid { column-count: 4; } }
        @media (max-width: 800px) { .masonry-grid { column-count: 2; } }
      `}</style>

      <div className="flex items-center gap-3 border-b border-[var(--border-panel)] px-6 py-4">
        <div className="relative flex-1 max-w-md">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]">Search</span>
          <input
            className="w-full rounded-[var(--radius-pill)] border border-[var(--border-input)] bg-[var(--bg-surface-2)] py-2 pl-16 pr-4 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-blue-bright)]"
            placeholder="Search captures..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </div>

        <div className="flex overflow-hidden rounded-[var(--radius-sm)] border border-[var(--border-panel)]">
          <button
            className={`px-3 py-1.5 text-sm transition-colors ${viewMode === 'grid' ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]' : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-3)]'}`}
            onClick={() => setViewMode('grid')}
            title="Grid view"
          >
            Grid
          </button>
          <button
            className={`px-3 py-1.5 text-sm transition-colors ${viewMode === 'list' ? 'bg-[var(--accent-blue-bright)] text-[var(--text-primary)]' : 'bg-[var(--bg-surface-2)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-3)]'}`}
            onClick={() => setViewMode('list')}
            title="List view"
          >
            List
          </button>
        </div>

        <button
          onClick={(event) => setOverlayOpen(true, event.currentTarget)}
          className="flex items-center gap-2 rounded-[var(--radius-pill)] bg-[var(--accent-blue-bright)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--glow-blue)] hover:bg-[var(--accent-blue-mid)]"
        >
          + Capture
        </button>
      </div>

      <div className="flex-1 overflow-y-auto pt-4 pb-12">
        {viewMode === 'grid' ? (
          <>
            {pinned.length > 0 ? (
              <>
                <div className="px-6 pt-4 pb-2 text-xs font-mono tracking-widest text-[var(--text-muted)]">PINNED</div>
                <div className="masonry-grid">
                  {pinned.map((capture) => (
                    <CaptureCard
                      key={capture.id}
                      capture={capture}
                      onClick={() => setDetailCapture(capture)}
                      onDeleteRequest={setDeleteRequest}
                    />
                  ))}
                </div>
                <div className="px-6 pt-6 pb-2 text-xs font-mono tracking-widest text-[var(--text-muted)]">OTHERS</div>
              </>
            ) : null}
            <div className="masonry-grid">
              {others.map((capture) => (
                <CaptureCard
                  key={capture.id}
                  capture={capture}
                  onClick={() => setDetailCapture(capture)}
                  onDeleteRequest={setDeleteRequest}
                />
              ))}
            </div>
            {filtered.length === 0 ? (
              <div className="mt-20 text-center text-sm text-[var(--text-muted)]">No captures found.</div>
            ) : null}
          </>
        ) : (
          <div className="flex flex-col divide-y divide-[var(--border-subtle)]">
            {[...pinned, ...others].map((capture) => (
              <CaptureListRow
                key={capture.id}
                capture={capture}
                onClick={() => setDetailCapture(capture)}
                onDeleteRequest={setDeleteRequest}
              />
            ))}
            {filtered.length === 0 ? (
              <div className="mt-20 text-center text-sm text-[var(--text-muted)]">No captures found.</div>
            ) : null}
          </div>
        )}
      </div>

      {detailCapture ? (
        <CaptureDetailModal capture={detailCapture} onClose={() => setDetailCapture(null)} />
      ) : null}

      {deleteRequest && (
        <ConfirmDialog
          title={`Delete "${deleteRequestTitle}"?`}
          body="This Q Card will be moved out of your active capture grid."
          confirmLabel="Delete"
          isDanger
          isBusy={isDeleting}
          onCancel={() => setDeleteRequest(null)}
          onConfirm={() => void confirmCaptureDelete()}
        />
      )}
    </div>
  )
}
