import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './index.css'
import App from './App.tsx'
import { ToastProvider } from './components/ui/Toast'
import { ErrorBoundary } from './components/ErrorBoundary'
import { initSentry, reportError } from './utils/telemetry'

initSentry(
  import.meta.env.VITE_SENTRY_DSN ?? '',
  import.meta.env.VITE_SENTRY_ENV ?? 'development',
  import.meta.env.VITE_APP_VERSION ?? '0.0.0',
)

// Catch uncaught promise rejections outside React's component tree
window.addEventListener('unhandledrejection', (event) => {
  const err =
    event.reason instanceof Error
      ? event.reason
      : new Error(String(event.reason ?? 'Unhandled promise rejection'))
  void reportError(err, undefined, crypto.randomUUID())
})

// Catch synchronous errors outside React's component tree
window.addEventListener('error', (event) => {
  if (event.error instanceof Error) {
    void reportError(event.error, undefined, crypto.randomUUID())
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <HashRouter>
        <ToastProvider>
          <App />
        </ToastProvider>
      </HashRouter>
    </ErrorBoundary>
  </StrictMode>,
)
