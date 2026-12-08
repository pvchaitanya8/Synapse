import { StrictMode, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserSession } from './platform/browserSession'
import type { BrowserLogoutIntent } from './platform/browserLogoutIntent'
import BrowserApp from './BrowserApp'
import { useAuthStore } from './store/authStore'

const api = vi.hoisted(() => ({
  load: vi.fn(), reset: vi.fn(), clear: vi.fn(), close: vi.fn(),
  session: null as BrowserSession | null,
  logout: null as ((userId: string) => void) | null,
  intent: null as BrowserLogoutIntent | null,
  intentChanged: null as ((source: 'local' | 'other' | 'visible') => void) | null,
  draftKeyReady: vi.fn(() => true),
  draftStorage: vi.fn<() => Promise<'enroll' | 'unlock'>>(),
}))
vi.mock('./platform/browserSession', () => ({
  loadBrowserSession: api.load, currentBrowserSession: () => api.session,
  browserLockPending: () => false, acceptBrowserLockConfirmation: vi.fn(), requestBrowserLock: vi.fn(),
  browserSessionGuard: () => () => undefined,
  retireBrowserSessionForLock: async () => true,
  clearBrowserSession: vi.fn(), watchBrowserLock: () => () => undefined, watchBrowserLogout: (listener: (userId: string) => void) => {
    api.logout = listener; return () => { api.logout = null }
  },
}))
vi.mock('./platform/browserLogoutIntent', () => ({
  pendingBrowserLogout: () => api.intent, browserLogoutFeedback: () => ({ busy: false, error: null }),
  watchBrowserLogoutIntent: (listener: (source: 'local' | 'other' | 'visible') => void) => {
    api.intentChanged = listener; return () => { api.intentChanged = null }
  },
}))
vi.mock('./platform/resetBrowserData', () => ({ resetBrowserData: api.reset }))
vi.mock('./platform/drafts', () => ({ clearDrafts: api.clear, closeDraftDatabase: api.close,
  browserDraftStorageStatus: api.draftStorage }))
vi.mock('./platform/browserDraftKeyring', () => ({ browserDraftKeyReady: api.draftKeyReady }))
vi.mock('./platform/runtime', () => ({ isDesktop: () => false }))
vi.mock('./platform/invoke', () => ({ invoke: vi.fn() }))
vi.mock('./components/NavigationGuard', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('./components/BrowserOnboarding', () => ({ default: () => <p>Onboarding required</p> }))
vi.mock('./screens/ResearchWorkspace', () => ({ default: () => <><p>Private workspace</p><button type="button">Send feedback</button></> }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const identity: BrowserSession = { user: { id: 'account-a', name: 'QA', email: 'qa@example.test' }, csrf_token: 'qa-csrf', onboarding_completed: true, protection: 'ready' }
beforeEach(() => {
  api.load.mockReset(); api.reset.mockClear(); api.clear.mockReset().mockResolvedValue(undefined)
  api.close.mockReset().mockResolvedValue(undefined); api.session = null; api.logout = null
  api.intent = null; api.intentChanged = null
  api.draftKeyReady.mockReturnValue(true)
  api.draftStorage.mockResolvedValue('unlock')
  useAuthStore.setState({ user: null, isAuthenticated: false, isLocked: true, isAuthLoading: true })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('browser entry session publication', () => {
  it('keeps an unlocked server session out of the workspace until the tab opens its protected drafts', async () => {
    api.session = identity
    api.load.mockResolvedValue(identity)
    api.draftKeyReady.mockReturnValue(false)
    render(<BrowserApp />)
    expect(await screen.findByRole('heading', { name: 'Unlock browser drafts' })).toBeVisible()
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
  })

  it('conceals a mounted workspace when draft revalidation observes a new protection epoch', async () => {
    api.session = identity; api.load.mockResolvedValue(identity)
    render(<BrowserApp />)
    expect(await screen.findByText('Private workspace')).toBeVisible()
    const locked = { ...identity, protection: 'locked' } satisfies BrowserSession
    api.session = locked; api.load.mockResolvedValue(locked)
    await act(async () => { window.dispatchEvent(new Event('synapse-browser-authority-changed')) })
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Unlock Synapse' })).toBeVisible()
  })

  it('keeps the generated key challenge across a normal tab switch', async () => {
    api.session = identity; api.load.mockResolvedValue(identity)
    api.draftKeyReady.mockReturnValue(false)
    api.draftStorage.mockResolvedValue('enroll')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    render(<BrowserApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Generate draft key' }))
    const shown = screen.getByLabelText('Generated draft key')
    expect(shown).toBeVisible()
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(shown).not.toBeVisible()
    hidden.mockReturnValue(false)
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(screen.getByLabelText('Generated draft key')).toBe(shown)
    expect(shown).toBeVisible()
  })

  it('does not start a session lookup behind a reloaded logout barrier and settles after its storage acknowledgment', async () => {
    api.intent = { generation: 'pending-signout', userId: identity.user.id, durable: true }
    useAuthStore.setState({ user: identity.user, isAuthenticated: true, isLocked: false })
    api.load.mockRejectedValue(new Error('Finish signing out before opening a workspace.'))
    render(<BrowserApp />)
    expect(screen.getByRole('heading', { name: /^Finish signing out$/ })).toBeVisible()
    await act(async () => undefined)
    api.intent = null
    act(() => api.intentChanged?.('other'))
    expect(await screen.findByRole('link', { name: /Continue with Google/ })).toBeVisible()
    expect(screen.queryByText('Opening your workspace...')).not.toBeInTheDocument()
    expect(api.load).not.toHaveBeenCalled()
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send feedback' })).not.toBeInTheDocument()
    expect(useAuthStore.getState()).toMatchObject({ user: null, isAuthenticated: false, isLocked: true, isAuthLoading: false })
  })

  it('never publishes a lookup retired by pending logout even after its barrier clears', async () => {
    const pending = deferred<BrowserSession | null>(); api.load.mockReturnValue(pending.promise)
    render(<BrowserApp />)
    api.intent = { generation: 'pending-signout', userId: identity.user.id, durable: true }
    act(() => api.intentChanged?.('other'))
    expect(screen.getByRole('heading', { name: /^Finish signing out$/ })).toBeVisible()
    api.intent = null
    act(() => api.intentChanged?.('other'))
    api.session = identity
    await act(async () => pending.resolve(identity))
    expect(screen.getByRole('link', { name: /Continue with Google/ })).toBeVisible()
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
    expect(useAuthStore.getState()).toMatchObject({ user: null, isAuthenticated: false, isLocked: true })
  })

  it('opens an acknowledged current session normally', async () => {
    api.session = identity; api.load.mockResolvedValue(identity)
    render(<BrowserApp />)
    expect(await screen.findByText('Private workspace')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Send feedback' })).toBeVisible()
    expect(useAuthStore.getState()).toMatchObject({ user: identity.user, isAuthenticated: true, isLocked: false })
  })

  it('does not publish a session lookup after the entry screen unmounts', async () => {
    const pending = deferred<BrowserSession | null>(); api.load.mockReturnValue(pending.promise)
    const mounted = render(<BrowserApp />); mounted.unmount()
    api.session = identity
    await act(async () => pending.resolve(identity))
    expect(useAuthStore.getState()).toMatchObject({ user: null, isAuthenticated: false, isLocked: true })
    expect(api.reset).not.toHaveBeenCalled()
  })

  it('never reopens private content from a completed lookup retired by expiry', async () => {
    const pending = deferred<BrowserSession | null>(); api.load.mockReturnValue(pending.promise)
    render(<BrowserApp />)
    act(() => window.dispatchEvent(new Event('synapse-session-expired')))
    await act(async () => pending.resolve(identity))
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Continue with Google/ })).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('Your session expired.')
    expect(useAuthStore.getState()).toMatchObject({ user: null, isAuthLoading: false, isLocked: true })
    expect(api.clear).not.toHaveBeenCalled()
  })

  it('does not replace expiry feedback with a retired lookup failure', async () => {
    const pending = deferred<BrowserSession | null>(); api.load.mockReturnValue(pending.promise)
    render(<BrowserApp />)
    act(() => window.dispatchEvent(new Event('synapse-session-expired')))
    await act(async () => pending.reject(new Error('Old connection failure')))
    expect(screen.getByRole('alert')).toHaveTextContent('Your session expired.')
    expect(screen.queryByText('Old connection failure')).not.toBeInTheDocument()
  })

  it('keeps cross-tab sign-out closed despite a previously completed session result', async () => {
    const pending = deferred<BrowserSession | null>(); api.load.mockReturnValue(pending.promise)
    render(<BrowserApp />)
    await act(async () => api.logout?.(identity.user.id))
    await act(async () => pending.resolve(identity))
    expect(screen.getByRole('alert')).toHaveTextContent('You signed out in another tab.')
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
    expect(useAuthStore.getState().user).toBeNull()
    expect(api.clear).toHaveBeenCalledExactlyOnceWith(identity.user.id)
  })

  it('rejects a result that is no longer the current browser session', async () => {
    api.session = { ...identity, user: { ...identity.user, id: 'account-b' } }
    api.load.mockResolvedValue(identity)
    render(<BrowserApp />)
    expect(await screen.findByRole('link', { name: /Continue with Google/ })).toBeVisible()
    expect(useAuthStore.getState().user).toBeNull()
    expect(api.reset).not.toHaveBeenCalled()
  })

  it('keeps the latest StrictMode setup instead of publishing the retired one', async () => {
    const first = deferred<BrowserSession | null>(), second = deferred<BrowserSession | null>()
    api.load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<StrictMode><BrowserApp /></StrictMode>)
    const next = { ...identity, user: { ...identity.user, id: 'account-b' } }
    api.session = next
    await act(async () => second.resolve(next))
    await act(async () => first.resolve(identity))
    expect(await screen.findByText('Private workspace')).toBeVisible()
    expect(useAuthStore.getState().user?.id).toBe('account-b')
  })

  it('never renders the private workspace while the auth store is locked', async () => {
    api.session = identity; api.load.mockResolvedValue(identity)
    render(<BrowserApp />)
    expect(await screen.findByText('Private workspace')).toBeVisible()
    act(() => useAuthStore.setState({ isLocked: true }))
    expect(screen.queryByText('Private workspace')).not.toBeInTheDocument()
  })

  it('also hides onboarding when the authenticated store locks', async () => {
    const onboarding = { ...identity, onboarding_completed: false }
    api.session = onboarding; api.load.mockResolvedValue(onboarding)
    render(<BrowserApp />)
    expect(await screen.findByText('Onboarding required')).toBeVisible()
    act(() => useAuthStore.setState({ isLocked: true }))
    expect(screen.queryByText('Onboarding required')).not.toBeInTheDocument()
  })

  it.each(['resolve', 'reject'] as const)('a retired cross-tab draft cleanup cannot %s into a newer session', async outcome => {
    const pending = deferred<void>()
    api.session = identity; api.load.mockResolvedValue(identity); api.clear.mockReturnValue(pending.promise)
    render(<BrowserApp />)
    expect(await screen.findByText('Private workspace')).toBeVisible()
    api.session = null
    await act(async () => api.logout?.(identity.user.id))
    const next = { ...identity, user: { ...identity.user, id: 'account-b' } }
    api.session = next; api.load.mockResolvedValue(next)
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }))
    expect(await screen.findByText('Private workspace')).toBeVisible()
    act(() => useAuthStore.setState({ isLocked: true }))
    await act(async () => { if (outcome === 'resolve') pending.resolve(); else pending.reject(new Error('Old cleanup failure')) })
    expect(api.close).not.toHaveBeenCalled()
    expect(screen.queryByText(/Browser draft cleanup failed/)).not.toBeInTheDocument()
    expect(useAuthStore.getState().user?.id).toBe('account-b')
  })
})
