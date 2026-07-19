import { Component, type ErrorInfo, type ReactNode } from 'react'
import { reportError } from '../utils/telemetry'
import { submitFeedback } from '../api/client'

interface Props {
  children: ReactNode
  fallback?: ReactNode
}

interface State {
  hasError: boolean
  error: Error | null
  errorId: string | null
  reportStatus: 'idle' | 'sending' | 'sent' | 'failed'
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null, errorId: null, reportStatus: 'idle' }
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error, errorId: crypto.randomUUID() }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Auto-send telemetry (lightweight, rate-limited)
    void reportError(
      error,
      info.componentStack ?? undefined,
      this.state.errorId ?? undefined,
    )
    // Also auto-attempt feedback report so the Orchestrator is alerted
    this.doSendReport(error, info.componentStack ?? undefined).catch(() => {})
  }

  private async doSendReport(error: Error, componentStack?: string): Promise<void> {
    this.setState({ reportStatus: 'sending' })
    try {
      await submitFeedback({
        severity: 'bug',
        title: `[Crash] ${error.message.slice(0, 150)}`,
        body: [error.stack ?? error.message, componentStack ?? '']
          .join('\n\n')
          .slice(0, 1000),
        screen: window.location.hash || '/',
        platform: 'desktop',
      })
      this.setState({ reportStatus: 'sent' })
    } catch {
      this.setState({ reportStatus: 'failed' })
    }
  }

  handleReload = () => {
    window.location.reload()
  }

  handleSendReport = () => {
    if (this.state.error) {
      this.doSendReport(this.state.error).catch(() => {})
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null, errorId: null, reportStatus: 'idle' })
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    if (this.props.fallback) return this.props.fallback

    const { reportStatus } = this.state

    return (
      <div
        role="alert"
        aria-live="assertive"
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 24,
          background: 'var(--bg-base)',
          padding: '40px 24px',
          zIndex: 9999,
        }}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="var(--color-warning)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{ width: 40, height: 40, flexShrink: 0 }}
          aria-hidden="true"
        >
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
            width: '100%',
            maxWidth: 480,
            background: 'var(--bg-surface-1)',
            border: '1px solid var(--border-panel)',
            borderRadius: 'var(--radius-card)',
            padding: '28px 32px',
            boxShadow: 'var(--glow-panel)',
          }}
        >
          <h2
            style={{
              margin: 0,
              fontSize: 18,
              fontWeight: 700,
              color: 'var(--text-primary)',
              fontFamily: 'var(--font-ui)',
            }}
          >
            Something went wrong
          </h2>

          <p style={{ margin: 0, fontSize: 14, color: 'var(--text-secondary)', fontFamily: 'var(--font-ui)' }}>
            An unexpected error occurred. Your data is safe — this is a display issue only.
          </p>

          {this.state.error?.message && (
            <pre
              style={{
                margin: 0,
                padding: '10px 14px',
                background: 'var(--bg-surface-2)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                fontFamily: 'var(--font-mono)',
                fontSize: 12,
                color: 'var(--text-muted)',
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              {this.state.error.message}
            </pre>
          )}

          {this.state.errorId && (
            <p style={{ margin: 0, fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
              Error ID: <span style={{ userSelect: 'all' }}>{this.state.errorId}</span>
            </p>
          )}

          {reportStatus === 'sent' && (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--accent-green)', fontFamily: 'var(--font-ui)' }}>
              ✓ Crash report sent to the team
            </p>
          )}
          {reportStatus === 'failed' && (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--accent-red)', fontFamily: 'var(--font-ui)' }}>
              Report could not be sent — check your network connection.
            </p>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button
              onClick={this.handleReload}
              style={{
                flex: 1,
                padding: '10px 0',
                borderRadius: 'var(--radius-pill)',
                border: 'none',
                background: 'var(--accent-blue-bright)',
                color: 'var(--text-on-accent)',
                fontFamily: 'var(--font-ui)',
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
                transition: 'opacity 0.15s ease',
              }}
              onMouseEnter={(e) => { e.currentTarget.style.opacity = '0.85' }}
              onMouseLeave={(e) => { e.currentTarget.style.opacity = '1' }}
            >
              Reload
            </button>

            <button
              onClick={this.handleSendReport}
              disabled={reportStatus === 'sending' || reportStatus === 'sent'}
              style={{
                flex: 1,
                padding: '10px 0',
                borderRadius: 'var(--radius-pill)',
                border: '1px solid var(--border-panel)',
                background: 'var(--bg-surface-2)',
                color: 'var(--text-secondary)',
                fontFamily: 'var(--font-ui)',
                fontSize: 14,
                fontWeight: 400,
                cursor: reportStatus === 'sending' || reportStatus === 'sent' ? 'default' : 'pointer',
                opacity: reportStatus === 'sending' || reportStatus === 'sent' ? 0.55 : 1,
                transition: 'opacity 0.15s ease',
              }}
            >
              {reportStatus === 'sending'
                ? 'Sending…'
                : reportStatus === 'sent'
                  ? 'Report sent'
                  : 'Send Report'}
            </button>
          </div>

          <button
            onClick={this.handleReset}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              fontFamily: 'var(--font-ui)',
              fontSize: 12,
              cursor: 'pointer',
              padding: '4px 0',
              textDecoration: 'underline',
              alignSelf: 'center',
            }}
          >
            Try without reloading
          </button>
        </div>
      </div>
    )
  }
}
