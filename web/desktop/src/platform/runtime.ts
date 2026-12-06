/** An ordinary browser must never invoke native IPC. */
export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function isResearchDesign(): boolean {
  return !isDesktop() || import.meta.env.VITE_RESEARCH_UI === 'true'
}

export const capabilities = {
  get localVaults() { return isDesktop() },
  get nativeModels() { return isDesktop() },
  get globalShortcuts() { return isDesktop() },
  get nativeLock() { return isDesktop() },
}
