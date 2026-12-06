import { useId, useRef } from 'react'
import { useSettingsStore } from '../store/settingsStore'
import { Button } from './ui/Button'

export default function ModeToggle() {
  const id = useId()
  const full = useRef<HTMLButtonElement>(null)
  const minimal = useRef<HTMLButtonElement>(null)
  const isMinimalMode = useSettingsStore(state => state.isMinimalMode)
  const requested = useSettingsStore(state => state.requestedMinimalMode)
  const busy = useSettingsStore(state => state.isLoading)
  const error = useSettingsStore(state => state.error)
  const storageWarning = useSettingsStore(state => state.modeStorageWarning)
  const setMode = useSettingsStore(state => state.setMinimalMode)
  const selected = requested ?? isMinimalMode

  return (
    <div className="app-mode-control">
      <div className="app-mode-options" role="group" aria-label="App Mode" aria-busy={busy}
        aria-describedby={id}>
        <Button ref={full} variant="ghost" aria-pressed={!selected} onClick={() => { void setMode(false) }}>
          Full Mode
        </Button>
        <Button ref={minimal} variant="ghost" aria-pressed={selected} onClick={() => { void setMode(true) }}>
          Minimal Mode
        </Button>
      </div>
      <p id={id} role="status" aria-label="App Mode status" className="app-mode-status">
        {busy ? 'Confirming mode...' : error ? 'AI stays paused until the mode is confirmed.'
          : isMinimalMode ? 'AI is paused.' : 'AI features can run in eligible cloud workspaces.'}
      </p>
      {error && <div className="app-mode-error" role="alert">
        <span>{error}</span>
        <Button variant="ghost" onClick={() => {
          // Retry disappears while confirming; leave focus on the chosen mode.
          ;(selected ? minimal : full).current?.focus()
          void setMode(selected)
        }}>Retry mode change</Button>
      </div>}
      {storageWarning && <div className="app-mode-error" role="alert">
        <span>{storageWarning}</span>
        {!busy && !error && <Button variant="ghost" onClick={() => {
          ;(selected ? minimal : full).current?.focus()
          void setMode(selected)
        }}>Retry saving mode</Button>}
      </div>}
    </div>
  )
}
