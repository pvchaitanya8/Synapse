import { type ReactNode, type ReactElement } from 'react'
import * as Context from '@radix-ui/react-context-menu'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { useOverlayIsolation } from './overlayIsolation'

export interface ContextMenuItem {
  label: string
  onClick: () => void
  danger?: boolean
  disabled?: boolean
}
export interface ContextMenuProps { items: ContextMenuItem[]; trigger: ReactNode }

export function ContextMenu({ items, trigger }: ContextMenuProps) {
  const { attach, release } = useOverlayIsolation()
  return <Context.Root><Context.Trigger className="synapse-menu-trigger">{trigger}</Context.Trigger>
    <Context.Portal><Context.Content ref={attach} onCloseAutoFocus={release} className="synapse-menu" collisionPadding={12} aria-label="Context menu">
      {items.map((item, index) => <Context.Item key={index} className="synapse-menu-item" data-danger={item.danger || undefined} disabled={item.disabled} onSelect={item.onClick}>{item.label}</Context.Item>)}
    </Context.Content></Context.Portal>
  </Context.Root>
}

export function ActionMenu({ items, trigger, open, onOpenChange, label, side = 'bottom' }: {
  items: ContextMenuItem[]
  trigger: ReactElement
  open?: boolean
  onOpenChange?: (open: boolean) => void
  label: string
  side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  const { attach, release } = useOverlayIsolation()
  return <Dropdown.Root open={open} onOpenChange={onOpenChange}>
    <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
    <Dropdown.Portal><Dropdown.Content ref={attach} onCloseAutoFocus={release} className="synapse-menu" side={side} sideOffset={6} collisionPadding={12} aria-label={label}>
      {items.map((item, index) => <Dropdown.Item key={index} className="synapse-menu-item" data-danger={item.danger || undefined} disabled={item.disabled} onSelect={item.onClick}>{item.label}</Dropdown.Item>)}
    </Dropdown.Content></Dropdown.Portal>
  </Dropdown.Root>
}
