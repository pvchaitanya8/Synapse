export type GuestState = {
  phase: 'profile' | 'privacy' | 'locked' | 'ready'
  csrf_token: string
  workspace_scope: string
  lock_epoch: number
  expires_at: string
  lock_at: string | null
  cooldown_until: string | null
  display_name: string | null
  avatar: string | null
  pin_enabled: boolean
}

export type GuestCaptureSummary = { id: string; title: string }
export type GuestCapture = GuestCaptureSummary & { body: string }

export class GuestRequestError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function guestRequest<T>(path: string, state?: GuestState, data?: object): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' })
  if (data) headers.set('Content-Type', 'application/json')
  if (data && state) headers.set('X-CSRF-Token', state.csrf_token)
  const response = await fetch('/api/v1/demo/' + path, {
    method: data ? 'POST' : 'GET',
    body: data ? JSON.stringify(data) : undefined,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) {
    const message: unknown = await response.json().catch(() => null)
    const detail = message && typeof message === 'object' && 'detail' in message && typeof message.detail === 'string'
      ? message.detail : 'The demo connection could not complete the request.'
    throw new GuestRequestError(response.status, detail)
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}
