import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/** Follow growing conversation content without taking scroll ownership from the reader. */
export function useConversationScroll(scope: string, enabled: boolean, contentVersion: unknown) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [position, setPosition] = useState({ scope, following: true })
  const previousScope = useRef(scope)

  const publishFollowing = useCallback((value: boolean) => {
    following.current = value
    setPosition(current => current.scope === scope && current.following === value ? current : { scope, following: value })
  }, [scope])
  const followLatest = useCallback(() => {
    publishFollowing(true)
    const viewport = viewportRef.current
    if (viewport) viewport.scrollTop = viewport.scrollHeight
  }, [publishFollowing])
  const onScroll = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    publishFollowing(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 48)
  }, [publishFollowing])

  useLayoutEffect(() => {
    if (previousScope.current !== scope) {
      previousScope.current = scope
      following.current = true
    }
    const viewport = viewportRef.current
    if (enabled && following.current && viewport) viewport.scrollTop = viewport.scrollHeight
  }, [scope, enabled, contentVersion])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const content = contentRef.current
    if (!enabled || !viewport || !content || typeof ResizeObserver === 'undefined') return
    let frame: number | null = null
    const observer = new ResizeObserver(() => {
      if (frame !== null) return
      frame = requestAnimationFrame(() => {
        frame = null
        if (following.current) viewport.scrollTop = viewport.scrollHeight
      })
    })
    observer.observe(viewport)
    observer.observe(content)
    return () => {
      observer.disconnect()
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }, [scope, enabled])

  return { viewportRef, contentRef, isFollowing: position.scope !== scope || position.following, onScroll, followLatest }
}
