import { isValidElement, type ReactNode } from 'react'
import * as Primitive from '@radix-ui/react-tooltip'

export interface TooltipProps {
  content: ReactNode
  children: ReactNode
  placement?: 'top' | 'bottom' | 'left' | 'right'
}

export function Tooltip({ content, children, placement = 'top' }: TooltipProps) {
  return <Primitive.Provider delayDuration={350}><Primitive.Root>
    <Primitive.Trigger asChild>{isValidElement(children) ? children : <span>{children}</span>}</Primitive.Trigger>
    <Primitive.Portal><Primitive.Content className="synapse-tooltip" side={placement} sideOffset={6} collisionPadding={12}>
      {content}
    </Primitive.Content></Primitive.Portal>
  </Primitive.Root></Primitive.Provider>
}
