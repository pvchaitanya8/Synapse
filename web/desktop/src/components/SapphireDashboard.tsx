import { useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, CalendarDays, CheckSquare, CircleDot, Clock3, Database, Focus, Layers3, Plus, Settings2, Sparkles } from 'lucide-react'
import { useSapphireMotion } from './ui/useSapphireMotion'
import { SynapseMarkIcon } from './icons'
import '../styles/sapphire.css'
import '../styles/sapphire-dashboard.css'

const instruments = [
  { id: 'quests', label: 'Quests completed', icon: CheckSquare },
  { id: 'focus', label: 'Focus time', icon: Focus },
  { id: 'projects', label: 'Active projects', icon: Layers3 },
  { id: 'captures', label: 'Knowledge captured', icon: Database },
  { id: 'deadlines', label: 'Upcoming deadlines', icon: Clock3 },
  { id: 'synix', label: 'Synix actions', icon: Sparkles },
] as const

const destinations = [
  { id: 'pages', label: 'Databank', icon: Database },
  { id: 'calendar', label: 'Chrono View', icon: CalendarDays },
  { id: 'inventory', label: 'Inventory', icon: Layers3 },
] as const

type InstrumentId = typeof instruments[number]['id']
type Reading = { value: number; detail: string } | 'loading'
type Props = {
  name: string
  headingPrefix?: string
  avatar?: string | null
  readings: Partial<Record<InstrumentId, Reading>>
  questRail?: ReactNode
  workspaceDate?: ReactNode
  onCapture: () => void
  onNavigate?: (route: string) => void
  captureDisabled?: boolean
  captureLabel?: string
  persistPreferences?: boolean
}

const preferenceKey = 'synapse.dashboard.visible-instruments.v1'

function readHidden(): InstrumentId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(preferenceKey) ?? '[]')
    return Array.isArray(saved) ? instruments.filter(({ id }) => saved.includes(id)).map(({ id }) => id) : []
  } catch {
    return []
  }
}

export default function SapphireDashboard({ name, headingPrefix, avatar, readings, questRail, workspaceDate, onCapture, onNavigate, captureDisabled, captureLabel = 'Quick capture', persistPreferences = false }: Props) {
  const stage = useRef<HTMLDivElement>(null)
  useSapphireMotion(stage, 'dashboard')
  const [hidden, setHidden] = useState(() => persistPreferences ? readHidden() : [])
  const changeVisibility = (id: InstrumentId, visible: boolean) => {
    const next = visible ? hidden.filter(item => item !== id) : [...hidden, id]
    setHidden(next)
    if (!persistPreferences) return
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(next))
    } catch {
      // The current view can still be customized when storage is unavailable.
    }
  }

  const orbitActions = [
    { label: captureLabel, icon: Plus, action: onCapture, disabled: captureDisabled },
    { label: 'Open Quests', icon: CheckSquare, action: onNavigate && (() => onNavigate('quests')) },
    { label: 'Open knowledge graph', icon: CircleDot, action: onNavigate && (() => onNavigate('knowledge-graph')) },
    { label: 'Open Settings', icon: Settings2, action: onNavigate && (() => onNavigate('settings')) },
  ]

  return <div className="sapphire sapphire-dashboard">
    {workspaceDate && <div className="sapphire-dashboard-date">{workspaceDate}</div>}
    <div ref={stage} className="sapphire-dashboard-stage">
      <svg className="sapphire-dashboard-geometry" viewBox="0 0 1280 806" preserveAspectRatio="none" aria-hidden="true">
        <path className="sapphire-dashboard-sweep" d="M681 0C437 209 428 593 678 806" />
        <path className="sapphire-dashboard-trace" d="M691 0C476 182 466 466 521 569M533 600Q584 728 687 806" />
        <path className="sapphire-dashboard-trace" d="M752 262L797 156Q802 148 811 148H1233M800 267L817 241Q821 234 828 234H929M688 275L674 250Q669 241 661 241H584M693 531L664 584Q660 590 653 590H584M801 533L831 592Q835 599 843 599H963M760 547L842 709Q848 724 856 724H877M1147 724H1197" />
        <path className="sapphire-dashboard-trace" d="M405 92V279M1223 200V474M428 359H677M428 398H677M428 436H677" />
        <path className="sapphire-dashboard-trace sapphire-dashboard-edge" d="M0 466C143 446 242 547 266 663S248 784 240 806M0 509C115 497 202 590 221 691S208 768 204 806M0 569C69 538 128 589 130 665S128 738 124 806M0 713C63 688 101 746 92 806" />
        <g className="sapphire-dashboard-nodes">
          <circle cx="405" cy="100" r="5" /><circle cx="1223" cy="211" r="5" /><circle cx="1233" cy="148" r="4" />
          <circle cx="584" cy="241" r="4" /><circle cx="929" cy="234" r="4" /><circle cx="584" cy="590" r="4" /><circle cx="963" cy="599" r="4" />
        </g>
      </svg>
      <section className="sapphire-dashboard-quest" aria-label="Quest rail">
        <div className="sapphire-rail-heading"><CheckSquare size={16} aria-hidden="true" /><h2>Quests</h2></div>
        {questRail ?? <p className="sapphire-muted">Unavailable in this workspace</p>}
      </section>
      <section className="sapphire-dashboard-hub" aria-label="Workspace">
        <div className="sapphire-orbit">
          <div className="sapphire-orbit-ring" aria-hidden="true" />
          <div className="sapphire-orbit-core sapphire-medallion" data-avatar={avatar ?? undefined} aria-hidden="true">
            <SynapseMarkIcon size={55} />
          </div>
          <ul className="sapphire-orbit-actions" aria-label="Orbital controls">
            {orbitActions.map(({ label, icon: Icon, action, disabled }, index) => <li key={label} data-position={index}>
              {action ? <button type="button" className="sapphire-round" aria-label={label} title={label} onClick={action} disabled={disabled}><Icon size={20} aria-hidden="true" />{index === 0 && <span>{label}</span>}</button>
                : <span className="sapphire-round sapphire-orbit-inactive" aria-hidden="true"><Icon size={16} /></span>}
            </li>)}
          </ul>
        </div>
        <h1>{headingPrefix && <span className="sr-only">{headingPrefix}</span>}{name}</h1>
      </section>
      <nav className="sapphire-dashboard-destinations" aria-label="Module destinations">
        <div className="sapphire-rail-heading"><Layers3 size={16} aria-hidden="true" /><h2>Entities</h2></div>
        <ul>{destinations.map(({ id, label, icon: Icon }) => {
          const route = id !== 'inventory' && onNavigate
          return <li key={id}>{route
            ? <button type="button" onClick={() => route(id)}><Icon size={17} aria-hidden="true" /><span>{label}{id === 'pages' && <small>Pages</small>}</span><ArrowUpRight size={14} aria-hidden="true" /></button>
            : <div><Icon size={17} aria-hidden="true" /><span>{label}<small>Unavailable</small></span></div>}
          </li>
        })}</ul>
        {onNavigate
          ? <button type="button" className="sapphire-synix" onClick={() => onNavigate('synix')}><Sparkles size={18} aria-hidden="true" /> Synix</button>
          : <span className="sapphire-synix sapphire-muted"><Sparkles size={18} aria-hidden="true" /> Synix unavailable</span>}
      </nav>
      <section className="sapphire-readings" aria-label="Productivity instruments">
        <div className="sapphire-readings-heading">
          <h2>Productivity instruments</h2>
          <details className="sapphire-readings-picker">
            <summary><Settings2 size={15} aria-hidden="true" /> Customize instruments</summary>
            <div className="sapphire-panel">
              {instruments.map(({ id, label }) => <label key={id}><input type="checkbox" checked={!hidden.includes(id)} onChange={event => changeVisibility(id, event.target.checked)} />{label}</label>)}
            </div>
          </details>
        </div>
        <ul>{instruments.filter(({ id }) => !hidden.includes(id)).map(({ id, label, icon: Icon }) => {
          const reading = readings[id]
          return <li key={id} data-reading={id} className="sapphire-panel">
            <div><Icon size={16} aria-hidden="true" /><h3>{label}</h3></div>
            {typeof reading === 'object' ? <><strong>{reading.value.toLocaleString()}</strong><small>{reading.detail}</small></>
              : <p className="sapphire-muted">{reading === 'loading' ? 'Loading…' : 'Unavailable'}</p>}
          </li>
        })}</ul>
        {hidden.length === instruments.length && <p className="sapphire-muted">All instruments are hidden.</p>}
      </section>
    </div>
  </div>
}
