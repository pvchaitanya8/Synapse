export const STARTUP_DEADLINE_MS = 30_000

export type MountApplication = (ready: () => void) => () => void

/** The startup owner has no React, API, storage or telemetry dependencies. */
export function startApplication(load: () => Promise<{ mountApplication: MountApplication }>, reload = () => window.location.reload()): () => void {
  const surface = document.getElementById('startup')
  const root = document.getElementById('root')
  const title = document.getElementById('startup-title')
  const detail = document.getElementById('startup-detail')
  const retry = document.getElementById('startup-reload')
  if (!surface || !root || !title || !detail || !retry) throw new Error('Startup surface is missing.')
  let state: 'opening' | 'ready' | 'failed' | 'disposed' = 'opening'
  let unmount: (() => void) | undefined
  const activateReload = (event: MouseEvent) => { event.preventDefault(); reload() }
  retry.addEventListener('click', activateReload)
  const ready = () => {
    if (state !== 'opening') return
    state = 'ready'
    clearTimeout(deadline)
    surface.hidden = true
    root.hidden = false
  }
  const failed = () => {
    if (state !== 'opening') return
    state = 'failed'
    clearTimeout(deadline)
    unmount?.()
    unmount = undefined
    root.hidden = true
    surface.setAttribute('aria-busy', 'false')
    title.textContent = 'Synapse could not open'
    detail.textContent = 'The app did not finish loading. Check your connection and reload Synapse. Saved recovery drafts are not cleared or applied by reload.'
    detail.setAttribute('role', 'alert')
    document.title = 'Could not open - Synapse'
  }
  const deadline = setTimeout(failed, STARTUP_DEADLINE_MS)
  // Failed module graphs cannot safely be retried in place: browsers cache import failures.
  void Promise.resolve().then(load).then(module => {
    if (state === 'opening') unmount = module.mountApplication(ready)
  }).catch(failed)
  return () => {
    state = 'disposed'
    clearTimeout(deadline)
    retry.removeEventListener('click', activateReload)
    unmount?.()
    unmount = undefined
  }
}
