import { invoke } from '@tauri-apps/api/core'

export const DEFAULT_API_BASE_URL = 'https://backend-production-44ae.up.railway.app'
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? DEFAULT_API_BASE_URL).replace(/\/$/, '')

export function buildApiUrl(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${API_BASE_URL}${normalizedPath.startsWith('/api/v1') ? normalizedPath : `/api/v1${normalizedPath}`}`
}

type AuthenticatedFetchOptions = RequestInit & {
  skipJsonContentType?: boolean
}

export async function authenticatedApiFetch(path: string, init: AuthenticatedFetchOptions = {}): Promise<Response> {
  const token = await invoke<string | null>('get_access_token')
  if (!token) {
    throw new Error('Not authenticated')
  }

  const headers = new Headers(init.headers)
  if (!init.skipJsonContentType && init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  headers.set('Authorization', `Bearer ${token}`)

  return fetch(buildApiUrl(path), {
    ...init,
    headers,
  })
}

export async function apiRequest<T>(path: string, init?: AuthenticatedFetchOptions, label = 'API request'): Promise<T> {
  let response: Response
  try {
    response = await authenticatedApiFetch(path, init)
  } catch (error) {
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

  return (await response.json()) as T
}

export type FeedbackPayload = {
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

export async function submitFeedback(payload: FeedbackPayload): Promise<FeedbackResponse> {
  return apiRequest<FeedbackResponse>(
    '/feedback/',
    {
      method: 'POST',
      body: JSON.stringify({
        severity: payload.severity,
        title: payload.title,
        body: payload.body,
        screen: payload.screen,
        app_version: payload.appVersion,
        platform: payload.platform,
      }),
    },
    'Feedback request',
  )
}
