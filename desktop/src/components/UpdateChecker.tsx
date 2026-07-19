import { useEffect } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useToast } from './ui/toastContext'

export default function UpdateChecker() {
  const { toast } = useToast()

  useEffect(() => {
    const unlistenPromise = listen<{ status: string }>('tauri://update-status', (event) => {
      if (event.payload?.status === 'UPTODATE' || event.payload?.status === 'DONE') {
        toast("You're up to date. Synapse is running the latest version.", 'success')
      }
    })

    return () => {
      unlistenPromise.then(unlisten => unlisten())
    }
  }, [toast])

  return null
}
