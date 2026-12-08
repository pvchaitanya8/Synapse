import { afterEach, describe, expect, it, vi } from 'vitest'
import { initSentry, reportError } from './telemetry'

describe('automatic diagnostic reporting stays disabled', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('does not upload raw errors, even when given a configured DSN', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('network must not run')))
    vi.stubGlobal('fetch', fetch)
    initSentry('https://placeholder-1@example.test/1', 'test', 'synthetic')
    await reportError(new Error('synthetic-private-content'), 'synthetic-private-stack', 'private-id')
    await reportError(new Error('another-error'))
    expect(fetch).not.toHaveBeenCalled()
  })
})
