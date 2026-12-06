import { Component, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isDesktop } from '../platform/runtime'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { rendererDiagnostic } from '../utils/diagnosticEvents'
import LocalReportExport from './LocalReportExport'
import { Button } from './ui/Button'

interface Props {
  children: ReactNode
  fallback?: ReactNode
  onFallbackReady?: () => void
}
type Incident = { id: string; userId: string | undefined; guard: () => void; content: string }
type State = { incident: Incident | null }

/** Raw exceptions are neither retained in this fallback nor sent as feedback. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { incident: null }
  private unsubscribe?: () => void

  componentDidMount() {
    this.unsubscribe = useAuthStore.subscribe((current, previous) => {
      if (current.user?.id !== previous.user?.id || current.isAuthenticated !== previous.isAuthenticated
        || current.isLocked !== previous.isLocked || current.isSigningOut !== previous.isSigningOut) {
        this.setState(state => state.incident ? { incident: { id: 'retired', userId: undefined,
          content: '', guard: () => { throw new Error('The diagnostic session changed.') } } } : null)
      }
    })
  }
  componentWillUnmount() { this.unsubscribe?.() }
  static getDerivedStateFromError(): State {
    return { incident: { id: crypto.randomUUID(), userId: useAuthStore.getState().user?.id,
      guard: workspaceSessionGuard(), content: JSON.stringify(rendererDiagnostic(import.meta.env.VITE_APP_VERSION,
        isDesktop() ? 'native-desktop' : 'browser'), null, 2) } }
  }
  componentDidCatch() { this.props.onFallbackReady?.() }
  render(): ReactNode {
    if (!this.state.incident) return this.props.children
    if (this.props.fallback !== undefined) return this.props.fallback
    return <CrashRecovery key={this.state.incident.id} incident={this.state.incident}
      onRetry={() => this.setState({ incident: null })} />
  }
}

function CrashRecovery({ incident, onRetry }: { incident: Incident; onRetry: () => void }) {
  const auth = useAuthStore()
  const [preview, setPreview] = useState(false)
  const mounted = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const allowed = () => {
    const current = useAuthStore.getState()
    if (current.user?.id !== incident.userId || current.isLocked || current.isSigningOut) return false
    try { incident.guard(); return true } catch { return false }
  }
  const canReview = auth.user?.id === incident.userId && allowed()
  const [exportGuard] = useState(() => () => {
    incident.guard()
    if (!mounted.current || !allowed()) throw new Error('The diagnostic session changed.')
  })
  useLayoutEffect(() => {
    mounted.current = true; heading.current?.focus()
    return () => { mounted.current = false }
  }, [])

  return <main className="fixed inset-0 z-[var(--z-dialog)] overflow-y-auto bg-[var(--bg-void)] p-5 font-ui text-[var(--text-primary)]">
    <section aria-labelledby="screen-error-title" className="mx-auto my-8 flex w-full max-w-md flex-col gap-5 rounded-[var(--radius-lg)] [border:var(--border-panel)] bg-[var(--bg-surface-1)] p-5">
      <h1 ref={heading} tabIndex={-1} id="screen-error-title" className="text-xl font-semibold">This screen could not be displayed</h1>
      <p className="text-sm leading-6 text-[var(--text-secondary)]">Try this screen again, or reload Synapse. Unsubmitted changes may need recovery; neither action confirms they were saved.</p>
      <p className="text-sm leading-6 text-[var(--text-secondary)]">No diagnostic report is sent automatically. Error text, stack traces, content, account identifiers and the current route are excluded from the local report.</p>
      <div className="flex flex-wrap gap-3">
        <Button className="min-h-[var(--touch-control-size)]" onClick={onRetry}>Try this screen again</Button>
        <Button variant="ghost" className="min-h-[var(--touch-control-size)]" onClick={() => window.location.reload()}>Reload Synapse</Button>
      </div>
      {canReview ? <Button ref={trigger} variant="ghost" className="min-h-[var(--touch-control-size)]" onClick={() => {
        if (allowed()) setPreview(true)
      }}>Review local diagnostic report</Button>
        : <p className="text-sm text-[var(--text-secondary)]">Diagnostic review is unavailable for this session. Nothing is sent to support.</p>}
    </section>
    {preview && canReview && <LocalReportExport title="Review local diagnostic report" content={incident.content}
      filename="Synapse-diagnostic.json" guard={exportGuard} resolveReturnFocus={() => trigger.current} onClose={() => setPreview(false)} />}
  </main>
}
