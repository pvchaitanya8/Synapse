import { useCallback, useLayoutEffect, useRef } from 'react'

type Isolation = { owners: number; previous: string | null }

const isolated = new WeakMap<Element, Isolation>()

export function isActiveOverlayContent(content: HTMLElement | null): boolean {
  return Boolean(content?.isConnected && !content.closest('[inert]'))
}

// A mounted confirmation owns early Escape before passive Radix layer registration.
function ownOverlayEscape(content: HTMLElement, onEscape: () => void): () => void {
  const window = content.ownerDocument.defaultView
  const keydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !isActiveOverlayContent(content)) return
    event.stopImmediatePropagation()
    if (event.isComposing) return
    event.preventDefault()
    onEscape()
  }
  window?.addEventListener('keydown', keydown, true)
  return () => window?.removeEventListener('keydown', keydown, true)
}

// Radix owns focus and dismissal; inert also prevents interaction with its hidden background.
export function isolateOverlayBackground(content: HTMLElement, backdrop: HTMLElement | null = null): () => void {
  const ownedBackdrop = backdrop?.parentElement === content.parentElement ? backdrop : null
  const siblings: Element[] = []
  let branch: Element = content
  while (branch.parentElement && branch !== content.ownerDocument.body) {
    for (const sibling of branch.parentElement.children) {
      if (sibling === branch || sibling === ownedBackdrop) continue
      const existing = isolated.get(sibling)
      if (existing) existing.owners += 1
      else {
        isolated.set(sibling, { owners: 1, previous: sibling.getAttribute('inert') })
        sibling.setAttribute('inert', '')
      }
      siblings.push(sibling)
    }
    branch = branch.parentElement
  }

  let released = false
  return () => {
    if (released) return
    released = true
    for (const sibling of siblings) {
      const state = isolated.get(sibling)
      if (!state || --state.owners > 0) continue
      if (state.previous === null) sibling.removeAttribute('inert')
      else sibling.setAttribute('inert', state.previous)
      isolated.delete(sibling)
    }
  }
}

export function useOverlayIsolation(onEscape?: () => void) {
  const releaseIsolation = useRef<(() => void) | null>(null)
  const releaseEscape = useRef<(() => void) | null>(null)
  const escape = useRef(onEscape)
  useLayoutEffect(() => { escape.current = onEscape }, [onEscape])
  const currentContent = useRef<HTMLDivElement | null>(null)
  const currentBackdrop = useRef<HTMLDivElement | null>(null)
  const release = useCallback(() => {
    releaseEscape.current?.()
    releaseEscape.current = null
    releaseIsolation.current?.()
    releaseIsolation.current = null
  }, [])
  const reconcile = useCallback(() => {
    release()
    if (currentContent.current?.isConnected) {
      releaseIsolation.current = isolateOverlayBackground(currentContent.current, currentBackdrop.current)
      if (escape.current) releaseEscape.current = ownOverlayEscape(currentContent.current, () => escape.current?.())
    }
  }, [release])
  const attach = useCallback((content: HTMLDivElement | null) => {
    currentContent.current = content
    reconcile()
  }, [reconcile])
  const attachBackdrop = useCallback((backdrop: HTMLDivElement | null) => {
    currentBackdrop.current = backdrop
    reconcile()
  }, [reconcile])
  return { attach, attachBackdrop, release }
}
