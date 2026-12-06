/** D019 disables automatic remote reporting, including legacy VITE_SENTRY_DSN.
 * Keep call sites compatible without importing a reporting SDK, reading account
 * state, retaining raw errors, or sending them to the backend. Bounded local
 * metadata and deliberate sanitized sharing require their own qualification.
 */
export function initSentry(_dsn: string, _environment: string, _release: string): void {
  // A configured DSN cannot override the approved product policy.
  void _dsn
  void _environment
  void _release
}

export function reportError(
  _error: Error,
  _componentStack?: string,
  _errorId?: string,
): Promise<void> {
  void _error
  void _componentStack
  void _errorId
  return Promise.resolve()
}
