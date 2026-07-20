import { useAuthStore } from '../store/authStore'
import { buildApiUrl } from '../api/client'

type SentryBrowser = typeof import('@sentry/browser')

interface ErrorReport {
  message: string
  stack?: string
  component_stack?: string
  error_id?: string
  platform: string
  user_id?: string
  timestamp: string
}

const MIN_REPORT_INTERVAL_MS = 5_000

let lastReportMs = 0
let sentryEnabled = false
let sentryPromise: Promise<SentryBrowser | null> | null = null

function loadSentry(): Promise<SentryBrowser | null> {
  sentryPromise ??= import('@sentry/browser').catch(() => null)
  return sentryPromise
}

export function initSentry(dsn: string, environment: string, release: string): void {
  if (!dsn) {
    sentryEnabled = false
    return
  }
  sentryEnabled = true
  void loadSentry().then((Sentry) => {
    Sentry?.init({
      dsn,
      environment,
      release,
      sendDefaultPii: false,
      beforeSend(event) {
        if (event.message) {
          event.message = event.message.replace(
            /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
            '[email]',
          )
        }
        return event
      },
    })
  })
}

export async function reportError(
  error: Error,
  componentStack?: string,
  errorId?: string,
): Promise<void> {
  const now = Date.now()
  if (now - lastReportMs < MIN_REPORT_INTERVAL_MS) return
  lastReportMs = now

  try {
    const auth = useAuthStore.getState()
    const report: ErrorReport = {
      message: error.message.slice(0, 500),
      stack: error.stack?.slice(0, 5000),
      component_stack: componentStack?.slice(0, 5000),
      error_id: errorId,
      platform: 'desktop',
      user_id: auth.user?.id ?? undefined,
      timestamp: new Date().toISOString(),
    }
    await fetch(buildApiUrl('/telemetry/error'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    })
  } catch {
    // Never let telemetry crash the app
  }

  if (sentryEnabled) {
    const Sentry = await loadSentry()
    if (!Sentry?.isInitialized()) return
    Sentry.withScope(scope => {
      if (errorId) scope.setTag('error_id', errorId)
      if (componentStack) scope.setExtra('componentStack', componentStack)
      Sentry.captureException(error)
    })
  }
}
