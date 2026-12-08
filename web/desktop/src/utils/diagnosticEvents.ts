/** D019: prevent default raw exception/rejection printing without reading payloads. */
export function preventAutomaticErrorReporting(event: Event): void {
  event.preventDefault()
}

export function rendererDiagnostic(version: string | undefined, runtime: 'browser' | 'native-desktop') {
  return Object.freeze({
    schema_version: 1,
    component: 'renderer',
    error_code: 'APP_RENDER_FAILED',
    app_version: version && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : 'unknown',
    runtime,
    occurred_at: new Date().toISOString(),
  })
}
