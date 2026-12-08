import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import PlatformRoot from './PlatformRoot'
import { ErrorBoundary } from './components/ErrorBoundary'
import { initSentry } from './utils/telemetry'
import { preventAutomaticErrorReporting } from './utils/diagnosticEvents'
import { initializeTheme } from './store/themeStore'
import { initializeQuestDay } from './store/questStore'
import { initializeNativeBackgroundAi } from './platform/nativeBackgroundAi'
import { isDesktop } from './platform/runtime'
import { requireProtectedBrowserDrafts } from './platform/drafts'

export function mountApplication(ready: () => void): () => void {
  if (!isDesktop()) {
    document.documentElement.dataset.workspaceSurface = 'web'
    requireProtectedBrowserDrafts()
  }
  const disposeTheme = initializeTheme()
  const disposeQuestDay = initializeQuestDay()
  const disposeBackgroundAi = initializeNativeBackgroundAi()
  initSentry(
    import.meta.env.VITE_SENTRY_DSN ?? '',
    import.meta.env.VITE_SENTRY_ENV ?? 'development',
    import.meta.env.VITE_APP_VERSION ?? '0.0.0',
  )
  window.addEventListener('unhandledrejection', preventAutomaticErrorReporting)
  window.addEventListener('error', preventAutomaticErrorReporting)
  // React's default callbacks print raw exception messages/stacks. The fallback
  // owns the user-visible state; automatic raw diagnostics stay disabled.
  const root = createRoot(document.getElementById('root')!, {
    onCaughtError: () => undefined,
    onUncaughtError: () => undefined,
    onRecoverableError: () => undefined,
  })
  root.render(<StrictMode><ErrorBoundary onFallbackReady={ready}><PlatformRoot onReady={ready} /></ErrorBoundary></StrictMode>)
  return () => {
    root.unmount()
    disposeTheme()
    disposeQuestDay()
    disposeBackgroundAi()
    window.removeEventListener('unhandledrejection', preventAutomaticErrorReporting)
    window.removeEventListener('error', preventAutomaticErrorReporting)
  }
}
