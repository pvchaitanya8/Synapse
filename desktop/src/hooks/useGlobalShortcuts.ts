import { useEffect } from 'react'
import { getWorkspaceViewShortcut, isShortcut, isTypingTarget } from '../utils/shortcuts'
import { useWorkspaceStore } from '../store/workspaceStore'

interface UseGlobalShortcutsOptions {
  enabled: boolean
  onOpenCommandPalette: () => void
  onToggleCheatsheet: () => void
}

export function useGlobalShortcuts({ enabled, onOpenCommandPalette, onToggleCheatsheet }: UseGlobalShortcutsOptions) {
  const setActiveView = useWorkspaceStore((state) => state.setActiveView)

  useEffect(() => {
    if (!enabled) return

    const handler = (event: KeyboardEvent) => {
      if (isShortcut(event, 'Ctrl+/')) {
        event.preventDefault()
        onToggleCheatsheet()
        return
      }

      if (isShortcut(event, 'Ctrl+K')) {
        event.preventDefault()
        onOpenCommandPalette()
        return
      }

      if (isTypingTarget(event.target)) return

      const view = getWorkspaceViewShortcut(event)
      if (!view) return

      event.preventDefault()
      setActiveView(view)
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [enabled, onOpenCommandPalette, onToggleCheatsheet, setActiveView])
}
