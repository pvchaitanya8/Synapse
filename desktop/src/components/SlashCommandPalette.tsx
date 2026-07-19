import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export interface SlashCommand {
  id: string
  label: string
  description: string
  category: string
  icon: ReactNode
  keywords: string[]
}

interface SlashCommandPaletteProps {
  commands: SlashCommand[]
  query: string
  position: { top: number; left: number }
  onSelect: (command: SlashCommand) => void
  onClose: () => void
}

const PALETTE_WIDTH = 288
const PALETTE_MAX_HEIGHT = 320
const VIEWPORT_MARGIN = 12

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

function commandSearchText(command: SlashCommand): string[] {
  return [command.label, command.id, command.description, command.category, ...command.keywords].map(normalize)
}

function scoreCommand(command: SlashCommand, query: string): number {
  const normalizedQuery = normalize(query)
  if (!normalizedQuery) return 1

  const label = normalize(command.label)
  if (label === normalizedQuery) return 100
  if (label.startsWith(normalizedQuery)) return 90

  const id = normalize(command.id)
  if (id === normalizedQuery) return 85
  if (id.startsWith(normalizedQuery)) return 80

  const keywordPrefix = command.keywords.some((keyword) => normalize(keyword).startsWith(normalizedQuery))
  if (keywordPrefix) return 70

  const searchable = commandSearchText(command)
  if (searchable.some((item) => item.includes(normalizedQuery))) return 50

  let queryIndex = 0
  for (const character of label) {
    if (character === normalizedQuery[queryIndex]) queryIndex += 1
    if (queryIndex === normalizedQuery.length) return 30
  }

  return 0
}

function optionId(commandId: string): string {
  return `slash-command-${commandId}`
}

export default function SlashCommandPalette({
  commands,
  query,
  position,
  onSelect,
  onClose,
}: SlashCommandPaletteProps) {
  const [activeCommandId, setActiveCommandId] = useState<string | null>(null)
  const optionRefs = useRef(new Map<string, HTMLButtonElement>())

  const filteredCommands = useMemo(() => {
    return commands
      .map((command, index) => ({ command, index, score: scoreCommand(command, query) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((item) => item.command)
  }, [commands, query])

  const clampedPosition = useMemo(() => {
    const viewportHeight = typeof window === 'undefined' ? PALETTE_MAX_HEIGHT : window.innerHeight
    const viewportWidth = typeof window === 'undefined' ? PALETTE_WIDTH : window.innerWidth
    const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - PALETTE_MAX_HEIGHT - VIEWPORT_MARGIN)
    const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - PALETTE_WIDTH - VIEWPORT_MARGIN)

    return {
      top: Math.min(Math.max(position.top, VIEWPORT_MARGIN), maxTop),
      left: Math.min(Math.max(position.left, VIEWPORT_MARGIN), maxLeft),
    }
  }, [position.left, position.top])

  const activeIndex = useMemo(() => {
    const selectedIndex = filteredCommands.findIndex((command) => command.id === activeCommandId)
    return selectedIndex >= 0 ? selectedIndex : 0
  }, [activeCommandId, filteredCommands])

  useEffect(() => {
    const activeCommand = filteredCommands[activeIndex]
    if (!activeCommand) return
    optionRefs.current.get(activeCommand.id)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, filteredCommands])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        event.preventDefault()
        const command = filteredCommands[activeIndex]
        if (command) onSelect(command)
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (filteredCommands.length === 0) return
        setActiveCommandId(filteredCommands[(activeIndex + 1) % filteredCommands.length].id)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (filteredCommands.length === 0) return
        setActiveCommandId(filteredCommands[(activeIndex - 1 + filteredCommands.length) % filteredCommands.length].id)
      } else if (event.key === 'Home') {
        event.preventDefault()
        setActiveCommandId(filteredCommands[0]?.id ?? null)
      } else if (event.key === 'End') {
        event.preventDefault()
        setActiveCommandId(filteredCommands[filteredCommands.length - 1]?.id ?? null)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        const command = filteredCommands[activeIndex]
        if (command) onSelect(command)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }

    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [activeIndex, filteredCommands, onClose, onSelect])

  const activeCommand = filteredCommands[activeIndex]

  return (
    <div
      style={{ top: clampedPosition.top, left: clampedPosition.left, maxHeight: PALETTE_MAX_HEIGHT, width: PALETTE_WIDTH }}
      className="fixed z-50 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--border-panel)] bg-[var(--bg-surface-2)] py-1 shadow-xl"
      role="listbox"
      aria-label="Slash commands"
      aria-activedescendant={activeCommand ? optionId(activeCommand.id) : undefined}
    >
      {filteredCommands.length === 0 ? (
        <div className="px-3 py-3 text-sm text-[var(--text-muted)]">
          No commands found
        </div>
      ) : (
        filteredCommands.map((command, index) => {
          const previousCommand = filteredCommands[index - 1]
          const showCategory = !previousCommand || previousCommand.category !== command.category

          return (
            <div key={command.id}>
              {showCategory && (
                <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                  {command.category}
                </div>
              )}
              <button
                ref={(node) => {
                  if (node) {
                    optionRefs.current.set(command.id, node)
                  } else {
                    optionRefs.current.delete(command.id)
                  }
                }}
                id={optionId(command.id)}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveCommandId(command.id)}
                onClick={() => onSelect(command)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors ${
                  index === activeIndex
                    ? 'bg-[var(--accent-surface)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-3)]'
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface-1)] text-[var(--accent-blue-bright)]">
                  {command.icon}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-medium text-[var(--text-primary)]">{command.label}</span>
                  <span className="block truncate text-[10px] text-[var(--text-muted)]">{command.description}</span>
                </span>
              </button>
            </div>
          )
        })
      )}
    </div>
  )
}
