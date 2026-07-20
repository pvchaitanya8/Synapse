import { useEffect, useMemo, useRef } from 'react'
import { useCaptureStore } from '../store/captureStore'
import { useCalendarStore } from '../store/calendarStore'
import { useQuestStore } from '../store/questStore'
import { useSearchStore, type SearchFilters } from '../store/searchStore'
import { useTagStore } from '../store/tagStore'
import { useWorkspaceStore, type WorkspaceView } from '../store/workspaceStore'
import type { SearchEntityType, SearchResult, SearchSourceModule } from '../api/search'
import { useFocusTrap } from '../hooks/useFocusTrap'
import {
  CalendarIcon,
  CanvasIcon,
  GraphIcon,
  HelpIcon,
  HomeIcon,
  InboxIcon,
  PageIcon,
  QuestsIcon,
  SearchIcon,
  SettingsIcon,
  VaultIcon,
} from './icons'

interface CommandPaletteProps {
  isOpen: boolean
  onClose: () => void
}

type CommandItem = {
  id: string
  label: string
  detail: string
  keywords: string
  section: 'Navigate' | 'Recent' | 'Actions'
  icon: React.ReactNode
  updatedAt?: string
  run: () => void
}

type EntityFilter = {
  value: SearchEntityType
  label: string
}

const MODULES: Array<{ view: WorkspaceView; label: string; detail: string; icon: React.ReactNode; keywords: string }> = [
  { view: 'hub', label: 'Hub', detail: 'Open workspace hub', icon: <HomeIcon size={16} />, keywords: 'dashboard home overview' },
  { view: 'vault-browser', label: 'Data Bank', detail: 'Browse folders, pages, and canvases', icon: <VaultIcon size={16} />, keywords: 'folders pages canvas data explorer' },
  { view: 'knowledge-graph', label: 'Neural Map', detail: 'Open graph view', icon: <GraphIcon size={16} />, keywords: 'graph backlinks relationships map' },
  { view: 'inbox', label: 'Inbox', detail: 'Open quick captures', icon: <InboxIcon size={16} />, keywords: 'captures q cards quick notes' },
  { view: 'quests', label: 'Quests', detail: 'Open tasks and habits', icon: <QuestsIcon size={16} />, keywords: 'tasks todos habits streaks' },
  { view: 'calendar', label: 'Chrono', detail: 'Open calendar', icon: <CalendarIcon size={16} />, keywords: 'calendar schedule events time' },
  { view: 'settings', label: 'Settings', detail: 'Open preferences', icon: <SettingsIcon size={16} />, keywords: 'preferences configuration account' },
  { view: 'help', label: 'Help', detail: 'Open documentation', icon: <HelpIcon size={16} />, keywords: 'docs shortcuts support' },
]

const ENTITY_FILTERS: EntityFilter[] = [
  { value: 'page', label: 'Pages' },
  { value: 'block', label: 'Blocks' },
  { value: 'quest', label: 'Quests' },
  { value: 'q_card', label: 'Q Cards' },
  { value: 'calendar_event', label: 'Calendar' },
]

const STATUS_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'backlog', label: 'Backlog' },
  { value: 'todo', label: 'Not Started' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'done', label: 'Completed' },
]

const SOURCE_LABELS: Record<SearchSourceModule, string> = {
  pages: 'Pages',
  quests: 'Quests',
  q_cards: 'Q Cards',
  calendar: 'Calendar',
}

const SOURCE_ORDER: SearchSourceModule[] = ['pages', 'quests', 'q_cards', 'calendar']

function resultIcon(entityType: SearchEntityType): React.ReactNode {
  if (entityType === 'quest') return <QuestsIcon size={16} />
  if (entityType === 'q_card') return <InboxIcon size={16} />
  if (entityType === 'calendar_event') return <CalendarIcon size={16} />
  return <PageIcon size={16} />
}

function formatResultDetail(result: SearchResult): string {
  const parts: string[] = []
  if (result.parent?.title) parts.push(result.parent.title)
  if (result.metadata.status) parts.push(result.metadata.status.replace('_', ' '))
  if (result.metadata.priority && result.metadata.priority !== 'none') parts.push(result.metadata.priority)
  if (result.metadata.start_time) parts.push(new Date(result.metadata.start_time).toLocaleDateString())
  if (result.metadata.due_date) parts.push(new Date(result.metadata.due_date).toLocaleDateString())
  if (result.metadata.tags?.length) parts.push(result.metadata.tags.map((tag) => `#${tag}`).join(' '))
  return parts.join(' / ')
}

function hasSearchIntent(query: string, filters: SearchFilters): boolean {
  return (
    query.trim().length > 0 ||
    filters.entityTypes.length > 0 ||
    filters.tagId !== null ||
    filters.status !== null ||
    filters.start !== null ||
    filters.end !== null
  )
}

export default function CommandPalette({ isOpen, onClose }: CommandPaletteProps) {
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)
  const setActivePage = useWorkspaceStore((state) => state.setActivePage)
  const setActiveCanvas = useWorkspaceStore((state) => state.setActiveCanvas)
  const pages = useWorkspaceStore((state) => state.pages)
  const canvases = useWorkspaceStore((state) => state.canvases)
  const activeVaultId = useWorkspaceStore((state) => state.activeVaultId)
  const setOverlayOpen = useCaptureStore((state) => state.setOverlayOpen)
  const setCaptureSearchQuery = useCaptureStore((state) => state.setSearchQuery)
  const setActiveQuestId = useQuestStore((state) => state.setActiveQuestId)
  const setActiveEventId = useCalendarStore((state) => state.setActiveEventId)
  const tags = useTagStore((state) => state.tags)

  const query = useSearchStore((state) => state.query)
  const filters = useSearchStore((state) => state.filters)
  const results = useSearchStore((state) => state.results)
  const total = useSearchStore((state) => state.total)
  const isLoading = useSearchStore((state) => state.isLoading)
  const error = useSearchStore((state) => state.error)
  const setQuery = useSearchStore((state) => state.setQuery)
  const toggleEntityType = useSearchStore((state) => state.toggleEntityType)
  const setTagId = useSearchStore((state) => state.setTagId)
  const setStatus = useSearchStore((state) => state.setStatus)
  const clearFilters = useSearchStore((state) => state.clearFilters)
  const clearResults = useSearchStore((state) => state.clearResults)
  const runSearch = useSearchStore((state) => state.runSearch)

  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useFocusTrap(dialogRef, {
    active: isOpen,
    onEscape: onClose,
    initialFocusRef: inputRef,
  })

  useEffect(() => {
    if (!isOpen) return
    if (!activeVaultId || !hasSearchIntent(query, filters)) {
      clearResults()
      return
    }

    const timeoutId = window.setTimeout(() => {
      void runSearch(activeVaultId)
    }, 250)

    return () => window.clearTimeout(timeoutId)
  }, [activeVaultId, clearResults, filters, isOpen, query, runSearch])

  const commands = useMemo<CommandItem[]>(() => {
    const navigateCommands = MODULES.map<CommandItem>((module) => ({
      id: `module-${module.view}`,
      label: module.label,
      detail: module.detail,
      keywords: `${module.label} ${module.detail} ${module.keywords}`,
      section: 'Navigate',
      icon: module.icon,
      run: () => {
        setActiveView(module.view)
        onClose()
      },
    }))

    const recentPages = pages
      .filter((page) => !page.is_deleted && (!activeVaultId || page.vault_id === activeVaultId))
      .map<CommandItem>((page) => ({
        id: `page-${page.id}`,
        label: page.title || 'Untitled page',
        detail: 'Recent page',
        keywords: `${page.title} page document`,
        section: 'Recent',
        icon: <PageIcon size={16} />,
        updatedAt: page.updated_at,
        run: () => {
          setActivePage(page.id)
          onClose()
        },
      }))

    const recentCanvases = canvases
      .filter((canvas) => !canvas.is_deleted && (!activeVaultId || canvas.vault_id === activeVaultId))
      .map<CommandItem>((canvas) => ({
        id: `canvas-${canvas.id}`,
        label: canvas.title || 'Untitled canvas',
        detail: 'Recent canvas',
        keywords: `${canvas.title} canvas board`,
        section: 'Recent',
        icon: <CanvasIcon size={16} />,
        updatedAt: canvas.updated_at,
        run: () => {
          setActiveCanvas(canvas.id)
          onClose()
        },
      }))

    const recentCommands = [...recentPages, ...recentCanvases]
      .sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime())
      .slice(0, 6)

    const actionCommands: CommandItem[] = [
      {
        id: 'action-quick-capture',
        label: 'Quick Capture',
        detail: 'Capture a note or checklist',
        keywords: 'quick capture q card note inbox',
        section: 'Actions',
        icon: <InboxIcon size={16} />,
        run: () => {
          onClose()
          setOverlayOpen(true)
        },
      },
    ]

    return [...actionCommands, ...navigateCommands, ...recentCommands]
  }, [activeVaultId, canvases, onClose, pages, setActiveCanvas, setActivePage, setActiveView, setOverlayOpen])

  const normalizedQuery = query.trim().toLowerCase()
  const filteredCommands = useMemo(() => {
    if (!normalizedQuery) return commands
    return commands.filter((command) => command.keywords.toLowerCase().includes(normalizedQuery))
  }, [commands, normalizedQuery])

  const groupedResults = useMemo(() => {
    return SOURCE_ORDER.map((sourceModule) => ({
      sourceModule,
      items: results.filter((result) => result.source_module === sourceModule),
    })).filter((group) => group.items.length > 0)
  }, [results])

  const searchActive = hasSearchIntent(query, filters)
  const commandSections: Array<CommandItem['section']> = ['Actions', 'Navigate', 'Recent']

  const openResult = (result: SearchResult) => {
    if (result.entity_type === 'page') {
      setActivePage(result.entity_id)
      onClose()
      return
    }
    if (result.entity_type === 'block' && result.parent?.entity_type === 'page') {
      setActivePage(result.parent.entity_id)
      onClose()
      return
    }
    if (result.entity_type === 'quest') {
      setActiveView('quests')
      setActiveQuestId(result.entity_id)
      onClose()
      return
    }
    if (result.entity_type === 'calendar_event') {
      setActiveView('calendar')
      setActiveEventId(result.entity_id)
      onClose()
      return
    }
    setActiveView('inbox')
    setCaptureSearchQuery(result.title)
    onClose()
  }

  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-[color-mix(in_oklab,var(--bg-void)_70%,transparent)] px-4 pt-[8vh]"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="command-palette-title"
        tabIndex={-1}
        className="w-full max-w-3xl overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-panel)] bg-[var(--bg-surface-1)] shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
          <SearchIcon size={18} className="shrink-0 text-[var(--text-muted)]" />
          <label id="command-palette-title" className="sr-only" htmlFor="command-palette-input">
            Command palette
          </label>
          <input
            ref={inputRef}
            id="command-palette-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search everything or run a command"
            className="min-w-0 flex-1 bg-transparent py-2 text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          {isLoading && <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">Searching</span>}
          <kbd className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1 font-mono text-[10px] text-[var(--text-muted)]">
            Esc
          </kbd>
        </div>

        <div className="border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {ENTITY_FILTERS.map((filter) => {
              const isActive = filters.entityTypes.includes(filter.value)
              return (
                <button
                  key={filter.value}
                  type="button"
                  onClick={() => toggleEntityType(filter.value)}
                  className={`rounded-[var(--radius-pill)] border px-3 py-1 text-xs transition-colors ${
                    isActive
                      ? 'border-[var(--accent-blue-bright)] bg-[var(--bg-surface-3)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {filter.label}
                </button>
              )
            })}
            <select
              value={filters.status ?? ''}
              onChange={(event) => setStatus(event.target.value || null)}
              className="h-7 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-xs text-[var(--text-primary)] outline-none"
              aria-label="Quest status filter"
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              value={filters.tagId ?? ''}
              onChange={(event) => setTagId(event.target.value || null)}
              className="h-7 rounded-[var(--radius-pill)] border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-xs text-[var(--text-primary)] outline-none"
              aria-label="Tag filter"
            >
              <option value="">Any tag</option>
              {tags
                .filter((tag) => !activeVaultId || tag.vault_id === activeVaultId)
                .map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
            </select>
            {(filters.entityTypes.length > 0 || filters.tagId || filters.status || filters.start || filters.end) && (
              <button
                type="button"
                onClick={clearFilters}
                className="rounded-[var(--radius-pill)] border border-[var(--border-subtle)] px-3 py-1 text-xs text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="max-h-[64vh] overflow-y-auto p-2">
          {searchActive ? (
            <div>
              {!activeVaultId && (
                <div className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">Select a vault to search</div>
              )}
              {activeVaultId && error && (
                <div className="mx-2 rounded-[var(--radius-md)] border border-[var(--color-danger)] bg-[var(--bg-surface-2)] px-4 py-3 text-sm text-[var(--text-primary)]">
                  {error}
                </div>
              )}
              {activeVaultId && !error && !isLoading && results.length === 0 && (
                <div className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">No results found</div>
              )}
              {groupedResults.map((group) => (
                <div key={group.sourceModule} className="py-2">
                  <div className="flex items-center justify-between px-3 pb-1">
                    <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                      {SOURCE_LABELS[group.sourceModule]}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">{group.items.length}</span>
                  </div>
                  <div className="flex flex-col gap-1">
                    {group.items.map((result) => (
                      <button
                        key={`${result.entity_type}-${result.entity_id}`}
                        type="button"
                        onClick={() => openResult(result)}
                        className="flex w-full items-start gap-3 rounded-[var(--radius-md)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-surface-2)] focus:bg-[var(--bg-surface-2)] focus:outline-none"
                      >
                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-[var(--accent-blue-bright)]" aria-hidden="true">
                          {resultIcon(result.entity_type)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-medium text-[var(--text-primary)]">{result.title || 'Untitled'}</span>
                            <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">{result.score}</span>
                          </span>
                          {formatResultDetail(result) && (
                            <span className="block truncate text-xs text-[var(--text-muted)]">{formatResultDetail(result)}</span>
                          )}
                          <span className="block truncate text-xs text-[var(--text-muted)]">{result.snippet || result.match_fields.join(', ')}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {total > results.length && (
                <div className="px-3 py-2 text-xs text-[var(--text-muted)]">{total - results.length} more results available</div>
              )}
            </div>
          ) : filteredCommands.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">No commands found</div>
          ) : (
            commandSections.map((section) => {
              const sectionCommands = filteredCommands.filter((command) => command.section === section)
              if (sectionCommands.length === 0) return null

              return (
                <div key={section} className="py-2">
                  <div className="px-3 pb-1 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)]">
                    {section}
                  </div>
                  <div className="flex flex-col gap-1">
                    {sectionCommands.map((command) => (
                      <button
                        key={command.id}
                        type="button"
                        onClick={command.run}
                        aria-label={`${command.label}: ${command.detail}`}
                        className="flex w-full items-center gap-3 rounded-[var(--radius-md)] px-3 py-2 text-left transition-colors hover:bg-[var(--bg-surface-2)] focus:bg-[var(--bg-surface-2)] focus:outline-none"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--bg-surface-2)] text-[var(--accent-blue-bright)]" aria-hidden="true">
                          {command.icon}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-[var(--text-primary)]">{command.label}</span>
                          <span className="block truncate text-xs text-[var(--text-muted)]">{command.detail}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
