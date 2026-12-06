import { isResearchDesign } from './runtime'

export type Theme = 'blue' | 'purple' | 'pink' | 'teal'
export type Appearance = 'light' | 'dark' | 'system'

function storedPreference<T extends string>(key: string, allowed: readonly string[], fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    return value && allowed.includes(value) ? value as T : fallback
  } catch { return fallback }
}

export function readThemePreferences(): { theme: Theme; appearance: Appearance } {
  return {
    theme: storedPreference<Theme>('synapse-theme', ['blue', 'purple', 'pink', 'teal'], 'blue'),
    appearance: storedPreference<Appearance>('synapse-appearance', ['light', 'dark', 'system'], 'system'),
  }
}

export function applyTheme(theme: Theme, appearance: Appearance) {
  document.documentElement.dataset.theme = theme
  if (isResearchDesign()) document.documentElement.dataset.design = 'research'
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  document.documentElement.dataset.appearance = appearance === 'system' ? (dark ? 'dark' : 'light') : appearance
}
