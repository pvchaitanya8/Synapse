import { useMemo, useState, type ReactNode } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { useWorkspaceStore, type WorkspaceView } from '../store/workspaceStore'
import { GETTING_STARTED_STEPS } from '../data/gettingStarted'
import { FAQ_CATEGORIES, FAQ_ENTRIES, type FaqEntry } from '../data/faq'
import { SHORTCUT_CATEGORIES, getShortcutsByCategory } from '../utils/shortcuts'
import { ArrowRight, BookOpen, CalendarDays, CheckSquare, ChevronDown, CircleHelp, Compass, Inbox, Keyboard, Search, ShieldCheck, Sparkles, SquarePen, X, type LucideIcon } from '../components/ui/icons'

type Props = { browserMode?: boolean; onNavigate?: (route: string) => void }
type HelpTab = 'getting-started' | 'faq' | 'shortcuts'

const stepIcons: Record<string, LucideIcon> = { vaults: BookOpen, pages: BookOpen, canvas: SquarePen, quests: CheckSquare, calendar: CalendarDays, capture: Inbox, synix: Sparkles, privacy: ShieldCheck }
const browserSteps = [
  { id: 'vaults', title: 'Choose your workspace', description: 'Select a cloud vault from the navigation. Create another vault with New vault when you need a separate workspace.' },
  { id: 'pages', title: 'Write and connect', description: 'Keep structured notes in Pages. Add blocks, link related pages, and use version history to review earlier work.', route: 'pages', action: 'Open pages' },
  { id: 'canvas', title: 'Think visually', description: 'Combine ink, shapes, text, and entity diagrams on a canvas.', route: 'canvas', action: 'Open canvases' },
  { id: 'quests', title: 'Plan your work', description: 'Capture tasks, organize flat collections, and choose what belongs in My Day. Habits stay alongside your quests.', route: 'quests', action: 'Open quests' },
  { id: 'calendar', title: 'Make time', description: 'Plan events and time blocks in Calendar. Use the day view and Sectograph to review your schedule.', route: 'calendar', action: 'Open calendar' },
  { id: 'capture', title: 'Collect ideas', description: 'Save quick notes and checklists in Capture, then turn them into pages or quests when you are ready.', route: 'inbox', action: 'Open capture' },
  { id: 'synix', title: 'Review AI suggestions', description: 'Ask Synix about eligible cloud content. Check citations and approve or dismiss each proposed change.', route: 'synix', action: 'Open Synix' },
  { id: 'privacy', title: 'Keep control', description: 'Cloud vaults are available here. Encrypted local vaults, PIN locking, and local models are desktop capabilities.', route: 'settings', action: 'Open settings' },
]

const browserAnswers: Record<string, string> = {
  'cloud-vs-local-vault': 'Cloud vaults are available in this browser and sync across signed-in devices. Encrypted local vaults stay in the desktop app and are excluded from cloud sync and cloud AI.',
  'offline-desktop': 'The browser needs a connection for server actions. Supported editing workflows preserve recovery drafts when a save fails. After reconnecting, review a draft against the saved version before applying it. The desktop app also supports local vaults and an offline outbox.',
  'sync-order': 'Browser edits check the saved revision. If another edit has changed it, Synapse keeps your draft for review instead of overwriting the newer content. Desktop and mobile use hybrid logical clocks to order sync changes.',
  'ai-model-not-responding': 'Check the AI section in Settings for provider availability. If the cloud provider is unavailable, retry when the service is reachable. Local models are a desktop capability.',
  'ai-setup': 'Open Settings and select AI to check the server-managed provider and model. API keys are managed on the server and are never shown in this browser.',
  'ai-writes': 'No. Synix proposals stay as drafts until you approve them. You can accept or dismiss each proposal independently.',
  'export-data': 'Recovery drafts can be exported from the recovery dialog. Page versions and canvases have their own export actions. A complete account export is not currently available in the browser.',
  'delete-account': 'Account deletion permanently removes your account data through the server cleanup workflow. Open Settings, then Security, and read the confirmation before proceeding.',
}

function RichText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const expression = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g
  let cursor = 0
  for (const match of text.matchAll(expression)) {
    const index = match.index
    if (index > cursor) parts.push(text.slice(cursor, index))
    const value = match[0]
    parts.push(value.startsWith('**') ? <strong key={index}>{value.slice(2, -2)}</strong> : value.startsWith('*') ? <em key={index}>{value.slice(1, -1)}</em> : <code key={index}>{value.slice(1, -1)}</code>)
    cursor = index + value.length
  }
  parts.push(text.slice(cursor))
  return <>{parts}</>
}

export default function HelpScreen({ browserMode = false, onNavigate }: Props) {
  const setActiveView = useWorkspaceStore(state => state.setActiveView)
  const [tab, setTab] = useState<HelpTab>('getting-started')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All')
  const shortcuts = useMemo(() => getShortcutsByCategory(), [])
  const steps = browserMode ? browserSteps : GETTING_STARTED_STEPS.map(step => ({ ...step, route: step.action?.view, action: step.action?.label }))
  const entries: FaqEntry[] = FAQ_ENTRIES.filter(entry => !browserMode || entry.id !== 'keyboard-shortcuts').map(entry => ({ ...entry, answer: browserMode ? browserAnswers[entry.id] ?? entry.answer : entry.answer }))
  const matches = entries.filter(entry => (category === 'All' || entry.category === category) && `${entry.question} ${entry.answer}`.toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()))
  const navigate = (route: string) => { if (onNavigate) onNavigate(route); else setActiveView(route as WorkspaceView) }

  return <section className="help-screen" aria-labelledby="help-title">
    <header className="help-heading"><CircleHelp size={23} aria-hidden="true" /><div><h1 id="help-title">Help</h1><p>Guides and answers for your workspace.</p></div></header>
    <Tabs.Root value={tab} onValueChange={value => setTab(value as HelpTab)} className="help-tabs">
      <Tabs.List aria-label="Help topics" className="help-tab-list">
        <Tabs.Trigger value="getting-started"><Compass size={16} />Getting started</Tabs.Trigger>
        <Tabs.Trigger value="faq"><BookOpen size={16} />Questions and answers</Tabs.Trigger>
        {!browserMode && <Tabs.Trigger value="shortcuts"><Keyboard size={16} />Keyboard shortcuts</Tabs.Trigger>}
      </Tabs.List>
      <Tabs.Content value="getting-started" className="help-panel">
        <ol className="help-steps">{steps.map(step => { const Icon = stepIcons[step.id] ?? BookOpen; return <li key={step.id}><Icon size={20} aria-hidden="true" /><div><h2>{step.title}</h2><p><RichText text={step.description} /></p>{step.route && <button type="button" onClick={() => navigate(step.route!)}>{step.action}<ArrowRight size={15} /></button>}</div></li> })}</ol>
      </Tabs.Content>
      <Tabs.Content value="faq" className="help-panel">
        <div className="help-search"><Search size={17} aria-hidden="true" /><input aria-label="Search help" placeholder="Search questions..." value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear help search" onClick={event => { setQuery(''); event.currentTarget.parentElement?.querySelector('input')?.focus() }}><X size={16} /></button>}</div>
        <div className="help-categories" aria-label="Question categories">{['All', ...FAQ_CATEGORIES].map(value => <button key={value} type="button" aria-pressed={value === category} onClick={() => setCategory(value)}>{value}</button>)}</div>
        <p className="help-result-count" role="status">{matches.length} {matches.length === 1 ? 'answer' : 'answers'}</p>
        <div className="help-answers">{matches.map(entry => <details key={entry.id}><summary>{entry.question}<ChevronDown size={16} aria-hidden="true" /></summary><p><RichText text={entry.answer} /></p></details>)}</div>
        {!matches.length && <div className="help-empty"><h2>No matching questions</h2><p>Try a different phrase or category.</p><button type="button" onClick={() => { setQuery(''); setCategory('All') }}>Reset search</button></div>}
      </Tabs.Content>
      {!browserMode && <Tabs.Content value="shortcuts" className="help-panel"><div className="help-shortcuts">{SHORTCUT_CATEGORIES.map(value => <section key={value}><h2>{value}</h2><dl>{shortcuts.get(value)?.map(shortcut => <div key={shortcut.keys}><dt>{shortcut.description}</dt><dd><kbd>{shortcut.keys}</kbd></dd></div>)}</dl></section>)}</div></Tabs.Content>}
    </Tabs.Root>
  </section>
}
