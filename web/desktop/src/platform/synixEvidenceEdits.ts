import { createContext, useContext, useState } from 'react'

/** The verified answer owns this memory until its view or request retires. */
export const SynixEvidenceEdits = createContext<Map<string, unknown> | null>(null)

export function useSynixEvidenceEdit<T>(key: string, initial: T): [T, (next: T) => void] {
  const edits = useContext(SynixEvidenceEdits)
  const [value, setValue] = useState<T>(() => edits?.has(key) ? edits.get(key) as T : initial)
  const remember = (next: T) => {
    edits?.set(key, next)
    setValue(next)
  }
  return [value, remember]
}
