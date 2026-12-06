import { useCallback, useLayoutEffect, useState } from 'react'

export function useElementWidth() {
  const [node, setNode] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState(0)
  const ref = useCallback((element: HTMLElement | null) => setNode(element), [])
  useLayoutEffect(() => {
    if (!node) return
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 0))
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return { ref, width }
}
