import { Button } from './Button'
import { Check } from './icons'
import { Tooltip } from './Tooltip'

export type ColorSwatch = { value: string; label: string; color: string }

export function ColorSwatches({ value, onValueChange, options, label, disabled = false }: {
  value: string; onValueChange: (value: string) => void; options: ColorSwatch[]; label: string; disabled?: boolean
}) {
  return <fieldset className="synapse-color-swatches" disabled={disabled}>
    <legend>{label}</legend>
    <div className="synapse-color-swatches-options">
      {options.map(option => <Tooltip key={option.value} content={option.label}>
        <Button variant="ghost" className="synapse-color-swatch" aria-label={`${label}: ${option.label}`}
          style={{ height: 'var(--touch-control-size)', padding: '0 6px' }}
          aria-pressed={value === option.value} disabled={disabled} onClick={() => onValueChange(option.value)}>
          <span className="synapse-color-swatch-sample" style={{ background: option.color }} />
          <Check size={16} aria-hidden="true" style={{ visibility: value === option.value ? 'visible' : 'hidden' }} />
        </Button>
      </Tooltip>)}
    </div>
    {!options.some(option => option.value === value) && <span className="synapse-color-swatches-legacy">Current color retained</span>}
  </fieldset>
}
