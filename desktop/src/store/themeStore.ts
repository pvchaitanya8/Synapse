import { create } from 'zustand'

export type Theme = 'blue' | 'purple' | 'pink' | 'teal'

type ThemeState = {
  theme: Theme
  setTheme: (theme: Theme) => void
}

export const useThemeStore = create<ThemeState>((set) => ({
  theme: (localStorage.getItem('synapse-theme') as Theme) || 'blue',

  setTheme: (theme: Theme) => {
    localStorage.setItem('synapse-theme', theme)
    document.documentElement.setAttribute('data-theme', theme)
    set({ theme })
  },
}))

export const useTheme = () => {
  const { theme, setTheme } = useThemeStore()
  return { theme, setTheme }
}
