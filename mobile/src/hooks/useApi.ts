import { useCallback, useEffect, useRef, useState } from 'react'
import { mmkvCache } from '../cache/mmkvCache'

type UseApiResult<T> = {
  data: T | null
  isLoading: boolean
  error: Error | null
  refresh: () => Promise<void>
}

export function useApi<T>(cacheKey: string, fetcher: () => Promise<T>): UseApiResult<T> {
  const [data, setData] = useState<T | null>(() => mmkvCache.get<T>(cacheKey))
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [error, setError] = useState<Error | null>(null)
  const mountedRef = useRef(true)

  const load = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      const result = await fetcher()
      if (mountedRef.current) {
        setData(result)
        mmkvCache.set(cacheKey, result)
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err : new Error(String(err)))
      }
    } finally {
      if (mountedRef.current) {
        setIsLoading(false)
      }
    }
  }, [cacheKey, fetcher])

  useEffect(() => {
    mountedRef.current = true
    void load()
    return () => {
      mountedRef.current = false
    }
  }, [load])

  return { data, isLoading, error, refresh: load }
}
