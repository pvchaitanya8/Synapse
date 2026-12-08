import { useLayoutEffect, useRef, useState } from 'react'

/** Long preserved values need their own keyboard scrolling without trapping short text in tab order. */
export default function ReadOnlyText({ text, label, className }: { text: string; label: string; className?: string }) {
  const node = useRef<HTMLPreElement>(null)
  const [overflow, setOverflow] = useState(false)
  useLayoutEffect(() => {
    const element = node.current
    if (!element) return
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(element)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [text])
  return <pre ref={node} className={`read-only-text${className ? ` ${className}` : ''}`} tabIndex={overflow ? 0 : undefined}
    role={overflow ? 'region' : undefined} aria-label={overflow ? label : undefined}>{text}</pre>
}
