import type { WorkspaceView } from '../store/workspaceStore'

/**
 * Single source of truth for Synapse keyboard shortcuts.
 * Consumed by KeyboardShortcutCheatsheet and global event handlers.
 */
export interface ShortcutDefinition {
  /** Human-readable key combo, e.g. "Ctrl+Shift+K" */
  keys: string
  /** Short description of what the shortcut does */
  description: string
  /** Category for grouping in the cheatsheet */
  category: ShortcutCategory
}

export type ShortcutCategory = 'Navigation' | 'Editing' | 'AI' | 'Capture' | 'System'

export const SHORTCUT_CATEGORIES: readonly ShortcutCategory[] = [
  'Navigation',
  'Editing',
  'AI',
  'Capture',
  'System',
] as const

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  // Navigation
  { keys: 'Ctrl+K', description: 'Open command palette', category: 'Navigation' },
  { keys: 'Ctrl+/', description: 'Open keyboard shortcut cheatsheet', category: 'Navigation' },
  { keys: 'Alt+1', description: 'Go to Dashboard', category: 'Navigation' },
  { keys: 'Alt+2', description: 'Go to Data Explorer', category: 'Navigation' },
  { keys: 'Alt+3', description: 'Go to Neural Map', category: 'Navigation' },
  { keys: 'Alt+4', description: 'Go to Inbox', category: 'Navigation' },
  { keys: 'Alt+5', description: 'Go to Quests', category: 'Navigation' },
  { keys: 'Alt+6', description: 'Go to Calendar', category: 'Navigation' },
  { keys: 'Alt+7', description: 'Go to Settings', category: 'Navigation' },
  { keys: 'Alt+8', description: 'Go to Help', category: 'Navigation' },
  { keys: 'Ctrl+1', description: 'Go to Hub', category: 'Navigation' },
  { keys: 'Ctrl+2', description: 'Go to Data Bank', category: 'Navigation' },
  { keys: 'Ctrl+3', description: 'Go to Quests', category: 'Navigation' },
  { keys: 'Ctrl+4', description: 'Go to Calendar', category: 'Navigation' },
  { keys: 'Ctrl+5', description: 'Go to Inbox', category: 'Navigation' },
  { keys: 'Ctrl+6', description: 'Go to Neural Map', category: 'Navigation' },
  { keys: 'Escape', description: 'Close active modal / overlay / panel', category: 'Navigation' },

  // Editing
  { keys: 'Ctrl+B', description: 'Bold text', category: 'Editing' },
  { keys: 'Ctrl+I', description: 'Italic text', category: 'Editing' },
  { keys: 'Ctrl+U', description: 'Underline text', category: 'Editing' },
  { keys: 'Ctrl+Z', description: 'Undo', category: 'Editing' },
  { keys: 'Ctrl+Shift+Z', description: 'Redo', category: 'Editing' },
  { keys: 'Ctrl+S', description: 'Save current page / canvas', category: 'Editing' },
  { keys: '/', description: 'Open slash command menu (in editor)', category: 'Editing' },

  // AI
  { keys: 'Ctrl+J', description: 'Open / close Synix AI chat', category: 'AI' },
  { keys: 'Ctrl+Shift+J', description: 'Start voice mode in Synix', category: 'AI' },

  // Capture
  { keys: 'Ctrl+Shift+K', description: 'Open Quick Capture overlay', category: 'Capture' },
  { keys: 'Ctrl+Enter', description: 'Save capture (inside overlay)', category: 'Capture' },

  // System
  { keys: 'Ctrl+L', description: 'Lock application', category: 'System' },
  { keys: 'Ctrl+,', description: 'Open Settings', category: 'System' },
  { keys: 'Ctrl+Q', description: 'Quit application', category: 'System' },
] as const

export const ALT_VIEW_SHORTCUTS: Readonly<Record<string, WorkspaceView>> = {
  '1': 'hub',
  '2': 'vault-browser',
  '3': 'knowledge-graph',
  '4': 'inbox',
  '5': 'quests',
  '6': 'calendar',
  '7': 'settings',
  '8': 'help',
} as const

export const CTRL_VIEW_SHORTCUTS: Readonly<Record<string, WorkspaceView>> = {
  '1': 'hub',
  '2': 'vault-browser',
  '3': 'quests',
  '4': 'calendar',
  '5': 'inbox',
  '6': 'knowledge-graph',
} as const

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tagName = target.tagName.toLowerCase()
  return target.isContentEditable || tagName === 'input' || tagName === 'textarea' || tagName === 'select'
}

export function getWorkspaceViewShortcut(event: KeyboardEvent): WorkspaceView | null {
  if (isTypingTarget(event.target) || event.shiftKey) return null

  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    return ALT_VIEW_SHORTCUTS[event.key] ?? null
  }

  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    return CTRL_VIEW_SHORTCUTS[event.key] ?? null
  }

  return null
}

export function isShortcut(event: KeyboardEvent, keys: string): boolean {
  const parts = keys.toLowerCase().split('+')
  const expectedKey = parts[parts.length - 1]
  if (!expectedKey) return false

  const wantsCtrl = parts.includes('ctrl')
  const wantsMeta = parts.includes('meta') || parts.includes('cmd')
  const wantsAlt = parts.includes('alt')
  const wantsShift = parts.includes('shift')
  const keyMatches = event.key.toLowerCase() === expectedKey.toLowerCase()

  const primaryModifierMatches = wantsCtrl
    ? event.ctrlKey || event.metaKey
    : wantsMeta
      ? event.metaKey
      : !event.ctrlKey && !event.metaKey

  return keyMatches && primaryModifierMatches && event.altKey === wantsAlt && event.shiftKey === wantsShift
}

/**
 * Group shortcuts by category.
 */
export function getShortcutsByCategory(): Map<ShortcutCategory, ShortcutDefinition[]> {
  const map = new Map<ShortcutCategory, ShortcutDefinition[]>()
  for (const cat of SHORTCUT_CATEGORIES) {
    map.set(cat, [])
  }
  for (const shortcut of SHORTCUTS) {
    const list = map.get(shortcut.category)
    if (list) {
      list.push(shortcut)
    }
  }
  return map
}
