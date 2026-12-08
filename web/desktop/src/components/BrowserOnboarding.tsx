import { useState } from 'react'
import { browserRequest } from '../platform/browserSession'
import { ArrowRight, BookOpen, CheckSquare, Network, ShieldCheck, Sparkles } from './ui/icons'
import { SynapseMarkIcon } from './icons'

type Props = {
  name?: string
  onComplete: () => void
}

export default function BrowserOnboarding({ name, onComplete }: Props) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstName = name?.trim().split(/\s+/)[0] || 'there'

  const complete = async () => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      await browserRequest('/onboarding/complete', { method: 'POST' })
      onComplete()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Your workspace could not be prepared. Please retry.')
    } finally {
      setSaving(false)
    }
  }

  return <main className="browser-onboarding">
    <header className="browser-onboarding-wordmark"><SynapseMarkIcon size={24} /><span>Synapse</span></header>
    <section aria-labelledby="browser-onboarding-title">
      <p className="research-eyebrow">Your cloud workspace</p>
      <h1 id="browser-onboarding-title">Welcome, {firstName}.</h1>
      <p className="browser-onboarding-intro">Bring your notes, plans, and visual thinking into one calm workspace.</p>
      <div className="browser-onboarding-capabilities">
        <article><BookOpen size={19} /><div><strong>Write and connect</strong><p>Build structured pages, canvases, and a navigable knowledge graph.</p></div></article>
        <article><CheckSquare size={19} /><div><strong>Plan real work</strong><p>Organize quests, habits, reminders, and time on one schedule.</p></div></article>
        <article><Sparkles size={19} /><div><strong>Review every AI action</strong><p>Synix can search and propose changes, but nothing durable is written without approval.</p></div></article>
      </div>
      <aside><ShieldCheck size={18} /><div><strong>Clear privacy boundary</strong><p>This browser opens cloud vaults. Your browser App Lock is active. Encrypted Local Vaults and local models are available through the desktop app.</p></div></aside>
      {error && <div className="research-error" role="alert">{error}</div>}
      <button type="button" className="research-primary browser-onboarding-action" disabled={saving} onClick={() => void complete()}>{saving ? 'Preparing workspace...' : 'Enter workspace'}{!saving && <ArrowRight size={17} />}</button>
      <footer><Network size={15} /> Cloud changes sync across signed-in devices.</footer>
    </section>
  </main>
}
