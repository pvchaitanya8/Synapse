import { type ReactNode, type Ref } from 'react'

/** A persistent, non-modal inspector: its header never belongs to the content scroller. */
export function InspectorFrame({ heading, children, bodyRef, bodyClassName = '', className = '' }: {
  heading: ReactNode
  children: ReactNode
  bodyRef?: Ref<HTMLDivElement>
  bodyClassName?: string
  className?: string
}) {
  return <div className={`synapse-inspector-frame ${className}`}>
    <header className="synapse-inspector-header">{heading}</header>
    <div ref={bodyRef} className={`synapse-inspector-body ${bodyClassName}`}>{children}</div>
  </div>
}
