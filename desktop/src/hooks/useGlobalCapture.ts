import { useEffect } from 'react'
import { isRegistered, register, unregister } from '@tauri-apps/plugin-global-shortcut'
import { useCaptureStore } from '../store/captureStore'

export function useGlobalCapture(enabled = true) {
  const setOverlayOpen = useCaptureStore((state) => state.setOverlayOpen)

  useEffect(() => {
    const shortcut = 'CommandOrControl+Shift+K'

    const setup = async () => {
      if (!enabled) {
        await unregister(shortcut).catch(() => undefined)
        return
      }

      try {
        const registered = await isRegistered(shortcut)
        if (!registered) {
          await register(shortcut, (event) => {
            if (event.state === 'Pressed') {
              setOverlayOpen(true)
            }
          })
        }
      } catch {
        // shortcut registration failure is non-fatal
      }
    }

    void setup()

    return () => {
      void unregister(shortcut).catch(() => undefined)
    }
  }, [enabled, setOverlayOpen])
}
