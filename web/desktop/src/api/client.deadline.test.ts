import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiRequest } from './client'
import { AI_TIMEOUT_MS, API_TIMEOUT_MS } from '../platform/requestDeadline'

vi.mock('../platform/runtime', () => ({ isDesktop: () => true }))
vi.mock('../platform/invoke', () => ({ invoke: async () => 'qa-token' }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('native HTTP adapter deadlines', () => {
  it('bounds response decoding without sending policy fields to fetch', async () => {
    vi.useFakeTimers()
    const response = Response.json({})
    vi.spyOn(response, 'json').mockImplementation(() => new Promise<never>(() => undefined))
    const fetcher = vi.fn().mockResolvedValue(response)
    vi.stubGlobal('fetch', fetcher)
    const pending = apiRequest('/vaults', { timeoutMs: 100 })
    const rejected = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await rejected
    const init = fetcher.mock.calls[0][1] as RequestInit
    expect(init.signal?.aborted).toBe(true)
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer qa-token')
    expect(init).not.toHaveProperty('timeoutMs')
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('lets a reviewed AI request outlast the normal deadline while retaining cancellation', async () => {
    vi.useFakeTimers()
    let finish!: (response: Response) => void
    const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const caller = new AbortController()
    const pending = apiRequest('/conversations/qa/agent', { method: 'POST', body: '{}', signal: caller.signal, timeoutMs: AI_TIMEOUT_MS })
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS + 1)
    finish(Response.json({ answer: 'Review this plan.' }))
    expect(await pending).toEqual({ answer: 'Review this plan.' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns 204 and existing HTTP correction details without a retry', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ detail: 'Choose a valid title.' }, { status: 422 }))
    vi.stubGlobal('fetch', fetcher)
    expect(await apiRequest('/quests/qa', { method: 'DELETE' })).toBeUndefined()
    await expect(apiRequest('/quests/qa', { method: 'PATCH', body: '{}' }, 'Quest save')).rejects.toThrow('Quest save failed with 422: Choose a valid title.')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
