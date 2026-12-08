import { useEffect, type RefObject } from 'react'
import { animate, createScope } from 'animejs'

type Cue = 'dashboard' | 'locked' | 'verifying' | 'panel'

const sequences = {
  dashboard(root: HTMLElement) {
    const sweep = root.querySelector('.sapphire-dashboard-sweep')
    const ring = root.querySelector('.sapphire-orbit-ring')
    const core = root.querySelector('.sapphire-orbit-core')
    const trace = root.querySelectorAll('.sapphire-dashboard-trace')
    if (sweep) animate(sweep, { opacity: [0.14, 0.62], translateX: [-36, 0], duration: 540, ease: 'outQuint' })
    if (ring) animate(ring, { rotate: [-23, 0], duration: 500, ease: 'outQuart' })
    if (core) animate(core, { translateX: [-28, 0], duration: 460, ease: 'outQuint' })
    if (trace.length) animate(trace, { opacity: [0, 1], delay: 115, duration: 320, ease: 'outQuad' })
  },
  locked(root: HTMLElement) {
    const dial = root.querySelector('.sapphire-lock-hands')
    if (dial) animate(dial, { rotate: [-18, 0], duration: 430, ease: 'outQuint' })
  },
  verifying(root: HTMLElement) {
    const waves = root.querySelector('.sapphire-lock-curves-verifying')
    const dial = root.querySelector('.sapphire-lock-hands')
    if (waves) animate(waves, { opacity: [0, 1], scaleY: [0.86, 1], duration: 480, ease: 'outQuint' })
    if (dial) animate(dial, { rotate: [-14, 0], duration: 470, ease: 'outQuart' })
  },
  panel(root: HTMLElement) {
    animate(root, { translateY: [5, 0], duration: 210, ease: 'outCubic' })
  },
} satisfies Record<Cue, (root: HTMLElement) => void>

export function useSapphireMotion(root: RefObject<HTMLElement | null>, cue: Cue, active = true) {
  useEffect(() => {
    const element = root.current
    if (!element || !active) return
    const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!preference || preference.matches) return

    const scene = createScope({ root: element }).add(() => sequences[cue](element))
    let running = true
    const cancel = () => {
      if (!running) return
      running = false
      scene.revert()
    }
    preference.addEventListener('change', cancel, { once: true })
    return () => {
      preference.removeEventListener('change', cancel)
      cancel()
    }
  }, [active, cue, root])
}
