import { create } from 'zustand'
import { mmkvCache } from '../cache/mmkvCache'

type ThemeMode = 'light' | 'dark'

type ThemeState = {
  mode: ThemeMode
  toggleTheme: () => void
}

export const useThemeStore = create<ThemeState>((set) => ({
  mode: mmkvCache.get<ThemeMode>('theme:mode') ?? 'dark',

  toggleTheme: () =>
    set((s) => {
      const next: ThemeMode = s.mode === 'dark' ? 'light' : 'dark'
      mmkvCache.set('theme:mode', next)
      return { mode: next }
    }),
}))
