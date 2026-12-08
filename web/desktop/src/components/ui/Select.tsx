import { useState } from 'react'
import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown } from './icons'
import { useOverlayIsolation } from './overlayIsolation'

export type SelectOption<T extends string = string> = {
  value: T
  label: string
  disabled?: boolean
}

export default function Select<T extends string>({
  value,
  onValueChange,
  options,
  ariaLabel,
  placeholder = 'Select an option',
  disabled = false,
  busy = false,
  layer = 'default',
  id,
  name,
  required,
  invalid,
  describedBy,
  className = '',
}: {
  value: T | ''
  onValueChange: (value: T) => void
  options: SelectOption<T>[]
  ariaLabel: string
  placeholder?: string
  disabled?: boolean
  busy?: boolean
  layer?: 'default' | 'dialog' | 'sheet' | 'command'
  id?: string
  name?: string
  required?: boolean
  invalid?: boolean
  describedBy?: string
  className?: string
}) {
  const { attach, release } = useOverlayIsolation()
  const [open, setOpen] = useState(false)
  // A pending operation retires the popup, not just its current rendering.
  if (busy && open) setOpen(false)

  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={(nextValue) => { if (!busy) onValueChange(nextValue as T) }}
      disabled={disabled || options.length === 0}
      open={!busy && open}
      onOpenChange={next => { if (!next || !busy) setOpen(next) }}
      name={name}
      required={required}
    >
      <SelectPrimitive.Trigger id={id} className={`synapse-select-trigger ${className}`.trim()} aria-label={ariaLabel}
        aria-invalid={invalid} aria-describedby={describedBy} aria-busy={busy || undefined}
        aria-disabled={busy || disabled || options.length === 0 || undefined}>
        <SelectPrimitive.Value placeholder={options.length === 0 ? 'No options available' : placeholder} />
        <SelectPrimitive.Icon className="synapse-select-icon"><ChevronDown size={15} /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          aria-label={ariaLabel}
          ref={attach}
          onCloseAutoFocus={release}
          className="synapse-select-content"
          data-layer={layer}
          position="popper"
          align="start"
          sideOffset={4}
          collisionPadding={12}
        >
          <SelectPrimitive.Viewport className="synapse-select-viewport">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="synapse-select-item"
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="synapse-select-indicator"><Check size={14} /></SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
