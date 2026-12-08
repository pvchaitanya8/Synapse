import { type ComponentPropsWithRef } from 'react'
import { type LucideIcon } from './icons'
import { Button } from './Button'
import { Tooltip } from './Tooltip'

export function IconButton({ icon: Icon, label, selected, ...props }: ComponentPropsWithRef<'button'> & { icon: LucideIcon; label: string; selected?: boolean }) {
  return <Tooltip content={label}><Button {...props} type={props.type ?? 'button'} variant="ghost" size="sm" aria-label={label} aria-pressed={selected} className={`synapse-icon-button ${props.className ?? ''}`} style={{ ...props.style, width: 'var(--icon-control-size)', height: 'var(--icon-control-size)', padding: 0 }}><Icon size={18} aria-hidden="true" /></Button></Tooltip>
}
