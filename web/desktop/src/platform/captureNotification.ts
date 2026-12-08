import { isDesktop } from './runtime'

/** Optional post-acknowledgment feedback, never part of the capture transaction. */
export async function notifyCaptureSaved(title: string, guard: () => void): Promise<void> {
  if (!isDesktop()) return
  guard()
  const notifications = await import('@tauri-apps/plugin-notification')
  guard()
  let permitted = await notifications.isPermissionGranted()
  guard()
  if (!permitted) {
    const permission = await notifications.requestPermission()
    guard()
    permitted = permission === 'granted'
  }
  if (permitted) notifications.sendNotification({ title: 'Captured', body: title || 'Untitled capture' })
}
