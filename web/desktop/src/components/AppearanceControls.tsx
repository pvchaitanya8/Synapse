import { useThemeStore, type Appearance, type Theme } from '../store/themeStore'
import { isResearchDesign } from '../platform/runtime'

const accents: { id: Theme; label: string }[] = [
  { id: 'blue', label: 'Blue' }, { id: 'purple', label: 'Purple' },
  { id: 'pink', label: 'Pink' }, { id: 'teal', label: 'Teal' },
]
const appearances: { id: Appearance; label: string }[] = [
  { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'system', label: 'System' },
]

export default function AppearanceControls() {
  const { theme, appearance, setTheme, setAppearance } = useThemeStore()
  return <div className="workspace-appearance-controls">
    {isResearchDesign() && <fieldset>
      <legend>Color mode</legend>
      <div className="appearance-options">
        {appearances.map(({ id, label }) => <button key={id} type="button"
          aria-pressed={appearance === id} onClick={() => setAppearance(id)}>{label}</button>)}
      </div>
    </fieldset>}
    <fieldset>
      <legend>Accent color</legend>
      <div className="workspace-accent-options">
        {accents.map(({ id, label }) => <button key={id} type="button"
          aria-pressed={theme === id} onClick={() => setTheme(id)}>
          <span aria-hidden="true" className="accent-swatch" data-accent={id} />
          <span>{label}</span>
          <span aria-hidden="true" className="workspace-accent-selection">{theme === id ? 'Selected' : ''}</span>
        </button>)}
      </div>
    </fieldset>
  </div>
}
