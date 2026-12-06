import { createContext, lazy, Suspense, useContext, useLayoutEffect, type ReactNode } from 'react'
import { createBrowserRouter, HashRouter, RouterProvider, useRouteError } from 'react-router-dom'
import { isDesktop } from './platform/runtime'
import { ToastProvider } from './components/ui/Toast'
import { ErrorBoundary } from './components/ErrorBoundary'

const RootApp = lazy(() => isDesktop() ? import('./App') : import('./BrowserApp'))
const GuestWorkspace = lazy(() => import('./screens/GuestWorkspace'))
const StartupReady = createContext<() => void>(() => undefined)
function Ready({ children }: { children: ReactNode }) {
  const onReady = useContext(StartupReady)
  useLayoutEffect(onReady, [onReady])
  return children
}
const root = <ToastProvider><Suspense fallback={null}><Ready><RootApp /></Ready></Suspense></ToastProvider>
function RouteFailure(): never {
  const error = useRouteError()
  throw error instanceof Error ? error : new Error('This screen could not be opened.')
}
function RouteErrorFallback() {
  const onReady = useContext(StartupReady)
  return <ErrorBoundary onFallbackReady={onReady}><RouteFailure /></ErrorBoundary>
}
const browserRouter = isDesktop() ? null : createBrowserRouter([
  { path: '/demo', element: <Suspense fallback={null}><Ready><GuestWorkspace /></Ready></Suspense>, errorElement: <RouteErrorFallback /> },
  { path: '*', element: root, errorElement: <RouteErrorFallback /> },
])

export default function PlatformRoot({ onReady }: { onReady: () => void }) {
  return <StartupReady.Provider value={onReady}>{browserRouter ? <RouterProvider router={browserRouter} /> : <HashRouter>{root}</HashRouter>}</StartupReady.Provider>
}
