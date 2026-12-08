import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptBrowserLockConfirmation, BrowserRequestError, browserDownload, browserDraftAuthority, browserDraftLease, browserFetch,
  browserLockPending, browserRequest, clearBrowserSession, currentBrowserSession, loadBrowserSession, requestBrowserLock, retireBrowserSessionForLock,
  watchBrowserLogout, watchBrowserSessionExpiry } from './browserSession'
import { apiRequest } from '../api/client'
import { API_TIMEOUT_MS, SESSION_TIMEOUT_MS } from './requestDeadline'
import { createBrowserChangeFence } from './browserChangeFence'

const identity = { user: { id: 'qa-user', name: 'QA', email: 'qa@example.test' }, csrf_token: 'test-csrf' }
beforeEach(() => clearBrowserSession())
afterEach(() => { vi.unstubAllGlobals(); clearBrowserSession(); vi.useRealTimers() })

describe('browser session boundary', () => {
  it('publishes a settled version to local observers only after the last overlapping write', () => {
    const key = 'test-browser-change-fence'
    const fence = createBrowserChangeFence(key)
    const initial = fence.version()
    const observed: (string | null)[] = []
    const stopWatching = fence.watch(() => observed.push(fence.version()))
    try {
      const settleFirst = fence.beginWrite(1000)
      const settleSecond = fence.beginWrite(1000)
      settleFirst()
      expect(observed).toEqual([null, null, null])
      settleSecond()
      const settled = fence.version()
      expect(settled).not.toBeNull()
      expect(settled).not.toBe(initial)
      expect(observed).toEqual([null, null, null, settled])
    } finally {
      stopWatching()
      localStorage.removeItem(key)
    }
  })

  it('cancels a pending download body when its workspace locks', async () => {
    const cancelled = vi.fn()
    const stream = new ReadableStream<Uint8Array>({ cancel: cancelled })
    const getReader = vi.spyOn(stream, 'getReader')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'application/json', 'Content-Length': '2' } })))
    await loadBrowserSession()
    const download = browserDownload('/api/v1/vaults/fixture/exports/download', 2, { method: 'POST' })
    const rejected = expect(download).rejects.toThrow('workspace session changed')
    await vi.waitFor(() => expect(getReader).toHaveBeenCalledOnce())
    await retireBrowserSessionForLock()
    await rejected
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('rejects a response whose stream exceeds the reviewed byte count', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(new Response('[1]', { headers: { 'Content-Type': 'application/json', 'Content-Length': '2' } })))
    await loadBrowserSession()
    await expect(browserDownload('/api/v1/vaults/fixture/exports/download', 2, { method: 'POST' }))
      .rejects.toThrow('exceeded the reviewed size')
  })

  it('applies the request deadline to the download body as well as its headers', async () => {
    vi.useFakeTimers()
    const body = new ReadableStream<Uint8Array>()
    const getReader = vi.spyOn(body, 'getReader')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Type': 'application/json', 'Content-Length': '2' } })))
    await loadBrowserSession()
    const download = browserDownload('/api/v1/vaults/fixture/exports/download', 2, { method: 'POST', timeoutMs: 10 })
    const rejected = expect(download).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(0)
    expect(getReader).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(11)
    await rejected
  })

  it('retains the App Lock barrier until a session read confirms the locked epoch', async () => {
    const ready = { ...identity, protection: 'ready', protection_epoch: 1 }
    const locked = { ...identity, protection: 'locked', protection_epoch: 2 }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(Response.json(locked)))
    try {
      await loadBrowserSession()
      await requestBrowserLock()
      expect(browserLockPending()).toBe(true)
      await loadBrowserSession()
      expect(browserLockPending()).toBe(true)
      await loadBrowserSession()
      expect(browserLockPending()).toBe(false)
    } finally { acceptBrowserLockConfirmation() }
  })

  it('requires a current ordinary App Lock epoch and retires an older epoch after revalidation', async () => {
    const ready = { ...identity, protection: 'ready', protection_epoch: 3, expires_at: new Date(Date.now() + 60_000).toISOString() }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(Response.json({ ...ready, protection_epoch: 5 })))
    await loadBrowserSession()
    const authority = browserDraftAuthority(identity.user.id)
    await expect(authority.verify()).resolves.toBeUndefined()
    expect(() => browserDraftAuthority('some-other-user').assertCurrent()).toThrow('current browser session')
    await expect(authority.verify()).rejects.toThrow('session changed')
    expect(() => authority.assertCurrent()).toThrow('session changed')
  })

  it('conceals immediately on lock while the previous local checkpoint settles before revalidation', async () => {
    const fetcher = vi.fn().mockImplementation(async () => Response.json(identity))
    vi.stubGlobal('fetch', fetcher)
    await loadBrowserSession()
    let release!: () => void
    const saved = new Promise<void>(resolve => { release = resolve })
    const stop = watchBrowserSessionExpiry(() => saved)
    try {
      const lease = browserDraftLease()
      const lock = retireBrowserSessionForLock()
      expect(currentBrowserSession()).toBeNull()
      expect(lease?.isExpired()).toBe(true)
      const check = loadBrowserSession()
      expect(fetcher).toHaveBeenCalledTimes(1)
      release()
      await expect(lock).resolves.toBe(true)
      await check
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(lease?.isCurrent()).toBe(false)
    } finally { stop() }
  })

  it('lets a captured local checkpoint finish when a session read is the first indication of App Lock', async () => {
    const ready = { ...identity, protection: 'ready', protection_epoch: 1 }
    const locked = { ...identity, protection: 'locked', protection_epoch: 2 }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(ready)).mockResolvedValueOnce(Response.json(locked)))
    await loadBrowserSession()
    const lease = browserDraftLease()
    let release!: () => void
    const saved = new Promise<void>(resolve => { release = resolve })
    const stop = watchBrowserSessionExpiry(() => saved)
    const changed = vi.fn()
    window.addEventListener('synapse-browser-authority-changed', changed)
    try {
      const check = loadBrowserSession()
      await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce())
      expect(currentBrowserSession()).toBeNull()
      expect(lease?.isExpired()).toBe(true)
      release()
      await expect(check).resolves.toEqual(locked)
      expect(lease?.isCurrent()).toBe(false)
    } finally {
      stop()
      window.removeEventListener('synapse-browser-authority-changed', changed)
    }
  })

  it('reports a known local checkpoint failure after expiry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(new Response(null, { status: 401 })))
    await loadBrowserSession()
    const stop = watchBrowserSessionExpiry(async () => { throw new Error('Synthetic storage failure') })
    const warning = vi.fn()
    window.addEventListener('synapse-browser-checkpoint-failed', warning)
    try {
      await browserFetch('/api/v1/vaults')
      await vi.waitFor(() => expect(warning).toHaveBeenCalledOnce())
    } finally {
      stop()
      window.removeEventListener('synapse-browser-checkpoint-failed', warning)
    }
  })

  it('denies draft access at the issued expiry before fetching another workspace', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({
      ...identity, protection: 'ready', protection_epoch: 3, expires_at: new Date(Date.now() + 1000).toISOString(),
    })))
    await loadBrowserSession()
    const authority = browserDraftAuthority(identity.user.id)
    expect(() => authority.assertCurrent()).not.toThrow()
    vi.setSystemTime(Date.now() + 1001)
    await expect(authority.verify()).rejects.toThrow('current browser session')
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('local draft leases survive only an explicit expiry, not clear or reauthentication', async () => {
    expect(browserDraftLease()).toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json(identity)))
    await loadBrowserSession()
    const lease = browserDraftLease()!
    expect(lease.isCurrent()).toBe(true)
    await loadBrowserSession()
    expect(lease.isCurrent()).toBe(true)
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }))
    await browserFetch('/api/v1/notifications')
    expect(lease.isExpired()).toBe(true)
    expect(lease.isCurrent()).toBe(true)
    expect(browserDraftLease()).toBeNull()
    await loadBrowserSession()
    expect(lease.isCurrent()).toBe(false)
    const next = browserDraftLease()!
    clearBrowserSession()
    expect(next.isCurrent()).toBe(false)
    expect(next.isExpired()).toBe(false)
  })
  it('a different revalidated account permanently retires older local leases', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockResolvedValueOnce(Response.json({ ...identity, user: { ...identity.user, id: 'other-user' } }))
      .mockResolvedValueOnce(Response.json(identity)))
    await loadBrowserSession(); const original = browserDraftLease()!
    await loadBrowserSession(); expect(original.isCurrent()).toBe(false)
    await loadBrowserSession(); expect(original.isCurrent()).toBe(false)
  })
  it('another-tab logout revokes an expired account lease', async () => {
    const channels: Array<{ onmessage: ((event: MessageEvent) => void) | null }> = []
    vi.stubGlobal('BroadcastChannel', class { onmessage: ((event: MessageEvent) => void) | null = null; close() {} constructor() { channels.push(this) } })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(new Response(null, { status: 401 })))
    await loadBrowserSession(); const lease = browserDraftLease()!
    const loggedOut = vi.fn(); const stop = watchBrowserLogout(loggedOut)
    await browserFetch('/api/v1/notifications')
    channels[0].onmessage?.(new MessageEvent('message', { data: { type: 'logout', userId: identity.user.id } }))
    expect(lease.isCurrent()).toBe(false)
    expect(loggedOut).toHaveBeenCalledOnce()
    stop()
  })
  it('an initial signed-out 401 does not falsely announce session expiry', async () => {
    const expired = vi.fn()
    window.addEventListener('synapse-session-expired', expired)
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
      expect(await loadBrowserSession()).toBeNull()
      expect(currentBrowserSession()).toBeNull()
      expect(expired).not.toHaveBeenCalled()
    } finally { window.removeEventListener('synapse-session-expired', expired) }
  })

  it('a known active session rejected on revalidation still announces expiry', async () => {
    const expired = vi.fn()
    window.addEventListener('synapse-session-expired', expired)
    try {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(new Response(null, { status: 401 })))
      await loadBrowserSession()
      expect(await loadBrowserSession()).toBeNull()
      expect(currentBrowserSession()).toBeNull()
      expect(expired).toHaveBeenCalledOnce()
    } finally { window.removeEventListener('synapse-session-expired', expired) }
  })

  it('another-tab logout cancels an unidentified session lookup but not a different known account', async () => {
    const channels: Array<{ onmessage: ((event: MessageEvent) => void) | null; close: () => void }> = []
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((event: MessageEvent) => void) | null = null
      close = vi.fn()
      constructor() { channels.push(this) }
    })
    const onLogout = vi.fn()
    const stop = watchBrowserLogout(onLogout)
    const channel = channels[0]
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
      .mockResolvedValueOnce(Response.json(identity)))
    const pending = loadBrowserSession()
    const rejected = expect(pending).rejects.toThrow('session changed')
    channel.onmessage?.(new MessageEvent('message', { data: { type: 'logout', userId: 'qa-user' } }))
    await rejected
    finish(Response.json(identity))
    await Promise.resolve()
    expect(currentBrowserSession()).toBeNull()
    expect(onLogout).toHaveBeenCalledExactlyOnceWith('qa-user')
    await loadBrowserSession()
    channel.onmessage?.(new MessageEvent('message', { data: { type: 'logout', userId: 'other-user' } }))
    expect(currentBrowserSession()).toEqual(identity)
    expect(onLogout).toHaveBeenCalledOnce()
    stop()
    expect(channel.close).toHaveBeenCalledOnce()
  })
  it('releases a stalled session lookup and allows an explicit fresh lookup', async () => {
    vi.useFakeTimers()
    let firstSignal!: AbortSignal
    let finish!: (response: Response) => void
    const fetcher = vi.fn().mockImplementationOnce((_path, options: RequestInit) => {
      firstSignal = options.signal!
      return new Promise<Response>(resolve => { finish = resolve })
    }).mockResolvedValueOnce(Response.json(identity))
    vi.stubGlobal('fetch', fetcher)
    const pending = loadBrowserSession()
    const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(SESSION_TIMEOUT_MS)
    await rejected
    expect(firstSignal.aborted).toBe(true)
    finish(Response.json({ ...identity, user: { ...identity.user, id: 'stale-user' } }))
    await Promise.resolve()
    expect(currentBrowserSession()).toBeNull()
    expect(await loadBrowserSession()).toEqual(identity)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([200, 409])('bounds stalled %s response JSON, not just headers', async status => {
    vi.useFakeTimers()
    const response = new Response('{}', { status })
    const decode = vi.spyOn(response, 'json').mockImplementation(() => new Promise<never>(() => undefined))
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(response)
    vi.stubGlobal('fetch', fetcher)
    await loadBrowserSession()
    const pending = browserRequest('/quests', { method: 'POST', body: '{}' })
    const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS)
    await rejected
    expect(decode).toHaveBeenCalledOnce()
    expect((fetcher.mock.calls[1][1] as RequestInit).signal?.aborted).toBe(true)
    expect(currentBrowserSession()).toEqual(identity)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('bounds apiRequest body decoding and preserves an explicit caller cancellation', async () => {
    vi.useFakeTimers()
    const response = Response.json({})
    vi.spyOn(response, 'json').mockImplementation(() => new Promise<never>(() => undefined))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(response))
    await loadBrowserSession()
    const pending = apiRequest('/vaults', { timeoutMs: 100 })
    const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    const caller = new AbortController()
    caller.abort(new DOMException('User cancelled', 'AbortError'))
    await expect(apiRequest('/vaults', { signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('aborts stalled private work immediately on logout without waiting for the deadline', async () => {
    let captured!: AbortSignal
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockImplementationOnce((_path, options: RequestInit) => {
      captured = options.signal!
      return new Promise<never>(() => undefined)
    }))
    await loadBrowserSession()
    const pending = browserRequest('/vaults')
    const rejected = expect(pending).rejects.toThrow('session changed')
    clearBrowserSession()
    await rejected
    expect(captured.aborted).toBe(true)
    expect(currentBrowserSession()).toBeNull()
  })

  it('a 401 cancels concurrent old-account work while preserving expiry notification', async () => {
    let captured!: AbortSignal
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity))
      .mockImplementationOnce((_path, options: RequestInit) => { captured = options.signal!; return new Promise<never>(() => undefined) })
      .mockResolvedValueOnce(new Response(null, { status: 401 })))
    await loadBrowserSession()
    const pending = browserRequest('/vaults')
    const rejected = expect(pending).rejects.toThrow('session changed')
    expect((await browserFetch('/api/v1/notifications')).status).toBe(401)
    await rejected
    expect(captured.aborted).toBe(true)
    expect(currentBrowserSession()).toBeNull()
  })
  it('exposes an HTTP status without losing the existing error message contract', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(Response.json({ detail: 'The series changed.' }, { status: 409 })))
    await loadBrowserSession()
    await expect(browserRequest('/calendar-events/series/restore-series', { method: 'POST', body: '{}' })).rejects.toMatchObject({ message: 'The series changed.', status: 409, name: 'BrowserRequestError' })
    expect(new BrowserRequestError('Conflict', 409)).toBeInstanceOf(Error)
  })
  it('does not expose an error body decoded after account logout', async () => {
    let finish!: (body: unknown) => void
    const response = Response.json({}, { status: 409 })
    vi.spyOn(response, 'json').mockImplementation(() => new Promise<unknown>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(response))
    await loadBrowserSession()
    const pending = browserRequest('/calendar-events/series/restore-review')
    await vi.waitFor(() => expect(finish).toBeDefined())
    clearBrowserSession()
    finish({ detail: 'Private series title' })
    await expect(pending).rejects.toThrow('session changed')
  })
  it('rejects JSON decoded after logout, not just responses received after logout', async () => {
    let finish!: (body: unknown) => void
    const response = Response.json({})
    vi.spyOn(response, 'json').mockImplementation(() => new Promise<unknown>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(response))
    await loadBrowserSession()
    const pending = apiRequest('/vaults')
    await vi.waitFor(() => expect(finish).toBeDefined())
    clearBrowserSession()
    finish({ private: 'previous account' })
    await expect(pending).rejects.toThrow('session changed')
  })
  it('keeps credentials same-origin and adds CSRF only to writes', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValue(Response.json({}))
    vi.stubGlobal('fetch', fetcher)
    await loadBrowserSession()
    await browserFetch('/api/v1/vaults', { method: 'POST' })
    const options = fetcher.mock.calls[1][1] as RequestInit
    expect(options.credentials).toBe('same-origin')
    expect(new Headers(options.headers).get('X-CSRF-Token')).toBe('test-csrf')
    await browserFetch('/api/v1/vaults')
    expect(new Headers(fetcher.mock.calls[2][1].headers).has('X-CSRF-Token')).toBe(false)
  })

  it('never sends requests or credentials to another origin', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(browserFetch('https://example.test/api/v1/vaults')).rejects.toThrow('workspace origin')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('ignores a session response that arrives after logout', async () => {
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve })))
    const pending = loadBrowserSession()
    clearBrowserSession()
    finish(Response.json(identity))
    await expect(pending).rejects.toThrow('session changed')
    expect(currentBrowserSession()).toBeNull()
  })

  it('does not deliver prior-account data after the session is cleared', async () => {
    let finish!: (response: Response) => void
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(identity)).mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    await loadBrowserSession()
    const pending = browserFetch('/api/v1/vaults')
    clearBrowserSession()
    finish(Response.json({ private: 'old account' }))
    await expect(pending).rejects.toThrow('session changed')
  })

  it('expires the UI on an authenticated API 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(identity)).mockResolvedValueOnce(new Response(null, { status: 401 })))
    const expired = vi.fn()
    window.addEventListener('synapse-session-expired', expired)
    await loadBrowserSession()
    await browserFetch('/api/v1/vaults')
    expect(expired).toHaveBeenCalledOnce()
    expect(currentBrowserSession()).toBeNull()
    window.removeEventListener('synapse-session-expired', expired)
  })
})
