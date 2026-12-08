import { isDesktop } from './runtime'

/** Compatibility boundary while feature repositories migrate to explicit adapters. */
export async function invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (isDesktop()) {
    const native = await import('@tauri-apps/api/core')
    return native.invoke<T>(command, args)
  }
  const browser = await import('./browserRepository')
  return await browser.browserInvoke(command, args) as T
}
