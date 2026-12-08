import { create } from 'zustand'
import { applyTheme, readThemePreferences, type Theme, type Appearance } from '../platform/themePreferences'

export { applyTheme, type Theme, type Appearance } from '../platform/themePreferences'

function persist(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Session-only preferences remain usable. */ }
}

export function initializeTheme(): () => void {
  const update = () => {
    const { theme, appearance } = useThemeStore.getState()
    applyTheme(theme, appearance)
  }
  update()
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  media?.addEventListener('change', update)
  return () => media?.removeEventListener('change', update)
}

type ThemeState = {
  theme: Theme
  appearance: Appearance
  setTheme: (theme: Theme) => void
  setAppearance: (appearance: Appearance) => void
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  ...readThemePreferences(),

  setTheme: (theme: Theme) => {
    persist('synapse-theme', theme)
    applyTheme(theme, get().appearance)
    set({ theme })
  },
  setAppearance: (appearance) => {
    persist('synapse-appearance', appearance)
    applyTheme(get().theme, appearance)
    set({ appearance })
  },
}))

export const useTheme = () => {
  const { theme, setTheme } = useThemeStore()
  return { theme, setTheme }
}
