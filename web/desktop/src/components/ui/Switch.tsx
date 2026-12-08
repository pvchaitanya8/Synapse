import './Switch.css'

export default function Switch({ checked, onCheckedChange, label, describedBy, disabled = false }: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  label: string
  describedBy?: string
  disabled?: boolean
}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked}
    aria-describedby={describedBy} disabled={disabled} className="synapse-switch"
    onClick={() => { if (!disabled) onCheckedChange(!checked) }}>
    <span aria-hidden="true" className="synapse-switch-track"><span className="synapse-switch-thumb" /></span>
  </button>
}
