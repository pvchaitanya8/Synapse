import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SynapseMarkIcon } from '../icons'
import { useSapphireMotion } from './useSapphireMotion'
import '../../styles/sapphire.css'
import '../../styles/sapphire-lock.css'

type Props = {
  title: string
  verifying?: boolean
  expanded?: boolean
  children: ReactNode
}

function DateRail({ date }: { date: Date }) {
  return <div className="sapphire-lock-date-rail" aria-hidden="true">
    {Array.from({ length: 7 }, (_, index) => {
      const day = new Date(date.getFullYear(), date.getMonth(), date.getDate() + index - 3)
      return <div key={index} data-today={index === 3}>
        <span>{day.toLocaleDateString(undefined, { weekday: 'short' })}</span>
        <strong>{day.toLocaleDateString(undefined, { day: '2-digit' })}</strong>
      </div>
    })}
  </div>
}

export default function SapphireLock({ title, verifying = false, expanded, children }: Props) {
  const stage = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!verifying) heading.current?.focus()
  }, [verifying])
  const [date] = useState(() => new Date())
  useSapphireMotion(stage, verifying ? 'verifying' : 'locked')

  return <section ref={stage} className="sapphire sapphire-lock" data-verifying={verifying} data-expanded={expanded || undefined}>
    <svg className="sapphire-lock-geometry" aria-hidden="true" viewBox="0 0 1280 806" preserveAspectRatio="none">
      <g className="sapphire-lock-curves-locked">
        <path d="M532-23C676 170 689 556 481 829" />
        <path d="M-48 817C252 289 1018 214 1328 817" />
      </g>
      <g className="sapphire-lock-curves-verifying">
        <path d="M866-23C577 207 564 574 844 829" />
        <path d="M-24-49C249 544 1017 569 1304-49" />
        <path d="M865-23C609 205 587 589 844 829" />
      </g>
    </svg>
    <p className="sapphire-lock-date">{verifying ? <span role="status">Verifying App Lock…</span>
      : <time>{date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</time>}</p>
    <div className="sapphire-lock-dial" aria-hidden="true">
      <div className="sapphire-lock-hands" />
      <span data-tick="12">12</span><span data-tick="3">3</span>
      <span data-tick="6">6</span><span data-tick="9">9</span>
      <div className="sapphire-orbit-core sapphire-medallion"><SynapseMarkIcon size={48} /></div>
    </div>
    {verifying && <DateRail date={date} />}
    <div className="sapphire-panel sapphire-lock-controls" inert={verifying}>
      <h1 tabIndex={-1} ref={heading}>{title}</h1>
      {children}
    </div>
  </section>
}
