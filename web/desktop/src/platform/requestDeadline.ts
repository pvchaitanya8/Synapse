export const API_TIMEOUT_MS = 30_000
export const SESSION_TIMEOUT_MS = 15_000
export const AI_TIMEOUT_MS = 180_000

export type RequestOptions = RequestInit & { timeoutMs?: number }

// The deadline owns the whole operation, including body decoding. Aborting fetch
// cannot undo a committed server write; callers retain their operation receipts.
export async function withRequestDeadline<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = API_TIMEOUT_MS,
  signals: readonly (AbortSignal | null | undefined)[] = [],
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Request deadlines must be positive and finite.')
  const controller = new AbortController()
  const removers: (() => void)[] = []
  for (const signal of signals) {
    if (!signal) continue
    const cancel = () => controller.abort(signal.reason)
    if (signal.aborted) cancel()
    else {
      signal.addEventListener('abort', cancel, { once: true })
      removers.push(() => signal.removeEventListener('abort', cancel))
    }
  }
  const timer = setTimeout(() => controller.abort(new DOMException(
    'The request timed out. Its outcome may be unknown. Check the current state before retrying.',
    'TimeoutError',
  )), timeoutMs)
  let removeAbort = () => undefined as void
  try {
    controller.signal.throwIfAborted()
    const aborted = new Promise<never>((_, reject) => {
      const cancel = () => reject(controller.signal.reason)
      controller.signal.addEventListener('abort', cancel, { once: true })
      removeAbort = () => controller.signal.removeEventListener('abort', cancel)
    })
    const result = await Promise.race([operation(controller.signal), aborted])
    controller.signal.throwIfAborted()
    return result
  } finally {
    clearTimeout(timer)
    removeAbort()
    removers.forEach(remove => remove())
  }
}
