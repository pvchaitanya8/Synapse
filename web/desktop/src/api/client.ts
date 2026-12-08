import { invoke } from '../platform/invoke'
import { isDesktop } from '../platform/runtime'
import { browserFetch, browserRequest, BrowserRequestError } from '../platform/browserSession'
import { withRequestDeadline, type RequestOptions } from '../platform/requestDeadline'

export const DEFAULT_API_BASE_URL = 'https://native-disabled.example.invalid'
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? DEFAULT_API_BASE_URL).replace(/\/$/, '')

export function buildApiUrl(path: string): string {
  if (!isDesktop()) {
    const normalized = path.startsWith('/') ? path : `/${path}`
    return normalized.startsWith('/api/v1/') ? normalized : `/api/v1${normalized}`
  }
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${API_BASE_URL}${normalizedPath.startsWith('/api/v1') ? normalizedPath : `/api/v1${normalizedPath}`}`
}

type AuthenticatedFetchOptions = RequestOptions & {
  skipJsonContentType?: boolean
}

export async function authenticatedApiFetch(path: string, init: AuthenticatedFetchOptions = {}): Promise<Response> {
  if (!isDesktop()) {
    const headers = new Headers(init.headers)
    if (!init.skipJsonContentType && init.body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    return browserFetch(buildApiUrl(path), { ...init, headers })
  }
  const token = await invoke<string | null>('get_access_token')
  if (!token) {
    throw new Error('Not authenticated')
  }

  const headers = new Headers(init.headers)
  if (!init.skipJsonContentType && init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  headers.set('Authorization', `Bearer ${token}`)

  const options = { ...init }
  delete options.timeoutMs
  delete options.skipJsonContentType
  return fetch(buildApiUrl(path), {
    ...options,
    headers,
  })
}

export async function apiRequest<T>(path: string, init?: AuthenticatedFetchOptions, label = 'API request'): Promise<T> {
  if (!isDesktop()) {
    const { skipJsonContentType, ...options } = init ?? {}
    const headers = new Headers(options.headers)
    if (skipJsonContentType && !headers.has('Content-Type')) throw new Error('Non-JSON requests must specify their content type.')
    try {
      return await browserRequest<T>(buildApiUrl(path), { ...options, headers })
    } catch (error) {
      if (error instanceof BrowserRequestError) throw new BrowserRequestError(`${label} failed with ${error.status}: ${error.message}`, error.status)
      if (options.signal?.aborted) throw options.signal.reason
      if (error instanceof DOMException || error instanceof Error && ['Not authenticated', 'The workspace session changed.'].includes(error.message)) throw error
      throw new Error(`${label} could not reach Synapse Cloud. Check your connection and retry.`)
    }
  }
  return withRequestDeadline(async signal => {
    let response: Response
    try {
      response = await authenticatedApiFetch(path, { ...init, signal })
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw error
      if (error instanceof Error && error.message === 'Not authenticated') {
        throw error
      }
      throw new Error(`${label} could not reach Synapse Cloud. Check your connection and retry.`)
    }

    if (!response.ok) {
      let detail = ''
      try {
        const body = await response.json() as { detail?: unknown }
        if (typeof body.detail === 'string') detail = `: ${body.detail}`
      } catch {
        detail = ''
      }
      throw new Error(`${label} failed with ${response.status}${detail}`)
    }

    if (response.status === 204) {
      return undefined as T
    }

    const result = (await response.json()) as T
    return result
  }, init?.timeoutMs, [init?.signal])
}

export type FeedbackPayload = {
  id?: string
  severity: string
  title: string
  body?: string
  screen?: string
  appVersion?: string
  platform?: string
}

export type FeedbackResponse = {
  id: string
  user_id: string
  severity: string
  title: string
  body: string | null
  screen: string | null
  app_version: string | null
  platform: string | null
  resolved: boolean
  created_at: string
}

/** D019: no remote feedback until processor/retention qualification. */
export async function submitFeedback(_payload: FeedbackPayload): Promise<FeedbackResponse> {
  void _payload // Do not inspect or serialize a stale caller's content.
  throw new Error('Remote feedback is unavailable. Review and save a local copy instead.')
}
