import { createMMKV } from 'react-native-mmkv'

const storage = createMMKV({ id: 'synapse-cache' })

export const mmkvCache = {
  get<T>(key: string): T | null {
    const raw = storage.getString(key)
    if (raw === undefined) return null
    try {
      return JSON.parse(raw) as T
    } catch {
      return null
    }
  },

  set<T>(key: string, data: T): void {
    storage.set(key, JSON.stringify(data))
  },

  delete(key: string): void {
    storage.remove(key)
  },

  clearAll(): void {
    storage.clearAll()
  },
}
