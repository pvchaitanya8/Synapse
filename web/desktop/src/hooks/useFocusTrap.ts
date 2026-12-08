import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

interface UseFocusTrapOptions {
  active: boolean
  onEscape?: () => void
  initialFocusRef?: RefObject<HTMLElement | null>
  restoreFocus?: boolean
  returnFocus?: HTMLElement | null
  resolveReturnFocus?: () => HTMLElement | null
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true',
  )
}

export function useFocusTrap<T extends HTMLElement>(
  containerRef: RefObject<T | null>,
  { active, onEscape, initialFocusRef, restoreFocus = true, returnFocus, resolveReturnFocus }: UseFocusTrapOptions,
) {
  const escapeCallback = useRef(onEscape)
  const focusResolver = useRef(resolveReturnFocus)
  useLayoutEffect(() => { escapeCallback.current = onEscape; focusResolver.current = resolveReturnFocus }, [onEscape, resolveReturnFocus])
  useEffect(() => {
    const container = containerRef.current
    if (!active || !container) return

    const previousFocus = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)

    const focusInitialElement = () => {
      const requested = initialFocusRef?.current
      const target = requested && !requested.hasAttribute('disabled')
        ? requested : getFocusableElements(container)[0] ?? container
      target.focus()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        escapeCallback.current?.()
        return
      }

      if (event.key !== 'Tab') return

      const focusableElements = getFocusableElements(container)
      if (focusableElements.length === 0) {
        event.preventDefault()
        container.focus()
        return
      }

      const firstFocusable = focusableElements[0]
      const lastFocusable = focusableElements[focusableElements.length - 1]

      if (!firstFocusable || !lastFocusable) return

      if (event.shiftKey && document.activeElement === firstFocusable) {
        event.preventDefault()
        lastFocusable.focus()
      } else if (!event.shiftKey && document.activeElement === lastFocusable) {
        event.preventDefault()
        firstFocusable.focus()
      }
    }

    const initialFrame = requestAnimationFrame(focusInitialElement)
    container.addEventListener('keydown', handleKeyDown)

    return () => {
      cancelAnimationFrame(initialFrame)
      container.removeEventListener('keydown', handleKeyDown)
      if (restoreFocus && (previousFocus || focusResolver.current)) {
        // WebKit moves focus to the document when the focused modal node is
        // removed. Restore on the next frame so that browser cleanup cannot
        // overwrite the intended destination.
        requestAnimationFrame(() => {
          const destination = focusResolver.current ? focusResolver.current() : previousFocus
          if (destination && document.contains(destination)) destination.focus()
        })
      }
    }
  }, [active, containerRef, initialFocusRef, restoreFocus, returnFocus])
}
