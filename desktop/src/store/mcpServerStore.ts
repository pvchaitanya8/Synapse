import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { invoke } from '@tauri-apps/api/core'

function generateUUID(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0
    const v = c === 'x' ? r : (r & 0x3 | 0x8)
    return v.toString(16)
  })
}

type McpServerState = {
  enabled: boolean
  port: number
  apiKey: string
  status: 'running' | 'stopped' | 'error'
  statusNote: string
  connectedAgents: Array<{ name: string; last_seen: string }>

  setEnabled: (v: boolean) => Promise<void>
  setPort: (p: number) => void
  regenerateApiKey: () => void
  loadStatus: () => Promise<void>
}

export const useMcpServerStore = create<McpServerState>()(
  persist(
    (set, get) => ({
      enabled: false,
      port: 4242,
      apiKey: '',
      status: 'stopped',
      statusNote: '',
      connectedAgents: [],

      setEnabled: async (v: boolean) => {
        if (v) {
          try {
            await invoke('start_mcp_server', { port: get().port, apiKey: get().apiKey })
            set({ enabled: true, status: 'running', statusNote: '' })
          } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error)
            set({ enabled: false, status: 'error', statusNote: msg })
          }
        } else {
          set({ enabled: false })
          try {
            await invoke('stop_mcp_server')
            set({ status: 'stopped', statusNote: '' })
          } catch {
            set({ status: 'stopped', statusNote: '' })
          }
        }
      },

      setPort: (p: number) => set({ port: p }),

      regenerateApiKey: () => set({ apiKey: generateUUID() }),

      loadStatus: async () => {
        try {
          const st = await invoke<'running' | 'stopped' | 'error'>('get_mcp_server_status')
          set({ status: st })
        } catch {
          set({ status: 'stopped' })
        }
      }
    }),
    {
      name: 'synapse-mcp-server',
      onRehydrateStorage: () => (state) => {
        if (state && !state.apiKey) {
          state.apiKey = generateUUID()
        }
      }
    }
  )
)
